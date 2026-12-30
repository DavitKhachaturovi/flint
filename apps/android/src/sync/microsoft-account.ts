import {
  AuthExpired,
  exchangeMicrosoft,
  isMicrosoftRequest,
  microsoftRefusal,
  microsoftSignInPage,
  OneDrive,
  oneDriveFiles,
  refreshMicrosoft,
  type MicrosoftAccess,
  type MicrosoftRenewed,
} from '@flint/core/microsoft';
import type { HttpFetch, HttpRequest, HttpResponse } from '@flint/core/google';
import { DriveError, type Drive } from '@flint/core/sync';
import type { Changes, SyncPlace } from './service';

/** What the phone has for it: `microsoft.ts` says with what. */
export interface MicrosoftOptions {
  readonly fetch: (
    url: string,
    init: HttpRequest & { readonly signal?: AbortSignal; readonly redirect?: 'manual' | 'error' },
  ) => Promise<HttpResponse>;
  /** Microsoft's page in the browser: the address it answered with, or null when it was closed. */
  readonly open: (page: string) => Promise<string | null>;
  readonly secrets: () => {
    readonly verifier: string;
    readonly challenge: string;
    readonly state: string;
  };
  /** The address Microsoft answers to, as registered with it. */
  readonly redirect: string;
  /** The sign-in, encrypted on this phone. */
  readonly safe: {
    keep(secret: string): Promise<void>;
    kept(): Promise<string | null>;
    forget(): Promise<void>;
  };
}

interface SignedIn {
  readonly address: string;
  readonly refreshToken: string;
  /** What it lets Flint open: its own folder (your lists), or all its files (spaces, D-224 Q2). */
  readonly access: MicrosoftAccess;
}

const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** Tokens are renewed this long before they end. */
const EARLY_MS = 2 * 60_000;

/** The answer's parameters: `app.flintnotes://auth?code=…&state=…`. */
function answered(address: string): ReadonlyMap<string, string> {
  const query = /\?([^#]*)/.exec(address)?.[1] ?? '';
  return new Map(
    query.split('&').map((pair) => {
      const [name = '', value = ''] = pair.split('=');
      try {
        return [name, decodeURIComponent(value.replace(/\+/g, ' '))];
      } catch {
        return [name, ''];
      }
    }),
  );
}

/**
 * OneDrive on the phone (D-223, D-224): Microsoft's sign-in in the browser, one per account in the
 * phone's safe, with access to Flint's own folder only until its spaces are turned on, and the
 * desktop's OneDrive client.
 */
export class MicrosoftPlace implements SyncPlace {
  private readonly options: MicrosoftOptions;
  /** The access tokens, by address. */
  private readonly current = new Map<
    string,
    { readonly refreshToken: string; readonly token: string; readonly expires: number }
  >();
  /** Requests go side by side: one renewal for all of an account's that wait for a token. */
  private readonly asking = new Map<string, Promise<string>>();
  /** Reading the safe and writing it again, one after another: no sign-in is lost to another's. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(options: MicrosoftOptions) {
    this.options = options;
  }

  private async all(): Promise<readonly SignedIn[]> {
    try {
      const value = JSON.parse((await this.options.safe.kept()) ?? 'null') as {
        accounts?: unknown;
      } | null;
      // (1.3.0 kept one, by itself.)
      const list: unknown[] = Array.isArray(value?.accounts) ? value.accounts : [value];
      return list.flatMap((each) => {
        const { address, refreshToken, access } = (each ?? {}) as Partial<SignedIn>;
        return typeof address === 'string' && typeof refreshToken === 'string'
          ? [{ address, refreshToken, access: access === 'all' ? 'all' : 'own' }]
          : [];
      });
    } catch {
      return [];
    }
  }

  private async signedIn(email: string): Promise<SignedIn | null> {
    return (await this.all()).find(({ address }) => same(address, email)) ?? null;
  }

  /** Changes what is in the safe, by what it holds then; an empty one goes. */
  private change(next: (all: readonly SignedIn[]) => readonly SignedIn[] | null): Promise<void> {
    const done = this.turn.then(async () => {
      const accounts = next(await this.all());
      if (accounts === null) return;
      if (accounts.length === 0) await this.options.safe.forget();
      else await this.options.safe.keep(JSON.stringify({ accounts }));
    });
    this.turn = done.catch(() => undefined);
    return done;
  }

  private async keep(address: string, tokens: MicrosoftRenewed): Promise<void> {
    const { refreshToken, accessToken, expires, access } = tokens;
    await this.change((all) => [
      ...all.filter((each) => !same(each.address, address)),
      { address, refreshToken, access },
    ]);
    this.current.set(address.toLowerCase(), { refreshToken, token: accessToken, expires });
  }

  /** Whether an account's sign-in is on this phone. */
  readonly has = async (email: string): Promise<boolean> => (await this.signedIn(email)) !== null;

  /** What it lets Flint open; null when it isn't signed in here. */
  readonly access = async (email: string): Promise<MicrosoftAccess | null> =>
    (await this.signedIn(email))?.access ?? null;

  /** Forgets every sign-in but these. */
  readonly keepOnly = async (emails: readonly string[]): Promise<void> => {
    const needed = ({ address }: SignedIn): boolean => emails.some((email) => same(email, address));
    for (const address of [...this.current.keys()])
      if (!emails.some((email) => same(email, address))) this.current.delete(address);
    await this.change((all) => (all.every(needed) ? null : all.filter(needed)));
  };

  /** Only Microsoft's own hosts, and never an answer Android saved earlier. */
  private guarded(signal?: AbortSignal, redirect: 'manual' | 'error' = 'error'): HttpFetch {
    return (url, init) => {
      if (!isMicrosoftRequest(url)) return Promise.reject(new Error('not a Microsoft address'));
      const headers = { ...init?.headers, 'Cache-Control': 'no-store' };
      return this.options.fetch(url, { ...init, headers, redirect, ...(signal && { signal }) });
    };
  }

  /** `access`: `all` for spaces; asked again for an account that gave its folder only. */
  readonly signIn = async (
    hint: string | null,
    access: MicrosoftAccess = 'own',
  ): Promise<string | null> => {
    const { open, secrets, redirect } = this.options;
    const { verifier, challenge, state } = secrets();
    const answer = await open(
      microsoftSignInPage({ redirect, challenge, state, access, hint: hint ?? undefined }),
    );
    if (answer === null) return null;
    const said = answered(answer);
    const code = said.get('code');
    const mine = said.get('state') === state;
    if (!mine || code === undefined || said.has('error')) {
      const error = mine ? (said.get('error') ?? null) : null;
      // Cancel on Microsoft's page: as closing it.
      if (error === 'access_denied' && !/AADSTS\d/.test(said.get('error_description') ?? ''))
        return null;
      throw microsoftRefusal(error, said.get('error_description') ?? null);
    }
    let tokens;
    try {
      tokens = await exchangeMicrosoft({ code, verifier, redirect }, this.guarded(), access);
    } catch (error) {
      if (
        error instanceof TypeError ||
        /network|timed? ?out|unable to resolve/i.test(String(error))
      )
        throw new Error('No connection to Microsoft. Try again when you’re online.', {
          cause: error,
        });
      throw error;
    }
    await this.keep(tokens.address, tokens);
    return tokens.address;
  };

  private async renew(email: string): Promise<string> {
    const signedIn = await this.signedIn(email);
    if (!signedIn) throw new DriveError('auth', 'no sign-in is kept');
    let tokens: MicrosoftRenewed;
    try {
      // (Never cut short: Microsoft replaces the sign-in, and the new one has to be kept.)
      tokens = await refreshMicrosoft(signedIn.refreshToken, this.guarded(), signedIn.access);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new DriveError(error instanceof AuthExpired ? 'auth' : 'offline', message);
    }
    // Disconnected, or signed in again, meanwhile: this one isn't brought back.
    let still = false;
    const { refreshToken, access } = tokens;
    await this.change((all) => {
      still = all.some((each) => each.refreshToken === signedIn.refreshToken);
      return still
        ? all.map((each) =>
            same(each.address, email) ? { address: each.address, refreshToken, access } : each,
          )
        : null;
    });
    if (!still) throw new DriveError('auth', 'signed out meanwhile');
    this.current.set(email.toLowerCase(), {
      refreshToken,
      token: tokens.accessToken,
      expires: tokens.expires,
    });
    return tokens.accessToken;
  }

  private readonly token = async (email: string, fresh: boolean): Promise<string> => {
    const key = email.toLowerCase();
    const current = this.current.get(key);
    if (!fresh && current && Date.now() < current.expires - EARLY_MS && (await this.has(email)))
      return current.token;
    const asking = this.asking.get(key) ?? this.renew(email).finally(() => this.asking.delete(key));
    this.asking.set(key, asking);
    return asking;
  };

  /**
   * A file's content: Graph sends it to another address, with a key of its own in it, which refuses
   * the sign-in (or answers with the content itself).
   */
  private async download(
    url: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<HttpResponse> {
    const response = await this.guarded(signal, 'manual')(url, { headers: { ...headers } });
    if (response.status < 300 || response.status > 399) return response;
    const to = response.headers.get('Location');
    if (to === null) throw new Error('OneDrive sent the download nowhere');
    return this.guarded(signal)(to);
  }

  /** An account's OneDrive, for its spaces too. */
  readonly client = (email: string, signal: AbortSignal): OneDrive =>
    new OneDrive({
      fetch: this.guarded(signal),
      token: (fresh) => this.token(email, fresh),
      download: (url, headers) => this.download(url, headers, signal),
    });

  readonly drive = (email: string, signal: AbortSignal): Drive & Changes => {
    const client = this.client(email, signal);
    const files: Changes = {
      // Asked about the app's folder: the whole drive's changes don't show it to an account that
      // gave Flint only that (measured, D-197).
      changesStart: async () => client.startChanges((await client.appFolder(null)).ref),
      changes: async (token) => {
        const { items, next } = await client.changesSince(token);
        // (A folder is named with every change in it.)
        const changed = items.filter((item) => item.deleted || !item.folder);
        const contents = new Map<
          string,
          { readonly name: string; readonly revision: string; readonly folder: null }
        >();
        for (const { id, name, cTag, deleted } of changed) {
          contents.delete(id);
          if (!deleted && cTag !== null) contents.set(id, { name, revision: cTag, folder: null });
        }
        return { fileIds: changed.map(({ id }) => id), token: next, contents };
      },
    };
    return Object.assign(oneDriveFiles(client), files);
  };
}
