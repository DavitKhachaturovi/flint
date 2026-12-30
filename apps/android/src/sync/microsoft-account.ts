import {
  AuthExpired,
  exchangeMicrosoft,
  isMicrosoftRequest,
  microsoftRefusal,
  microsoftSignInPage,
  OneDrive,
  oneDriveFiles,
  refreshMicrosoft,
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
}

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
 * OneDrive as one of the phone's two places (D-223): Microsoft's sign-in in the browser, kept in the
 * phone's safe, with access to Flint's own folder only, and the desktop's OneDrive client.
 */
export class MicrosoftPlace implements SyncPlace {
  private readonly options: MicrosoftOptions;
  /** The access token of the sign-in kept now. */
  private current: {
    readonly refreshToken: string;
    readonly token: string;
    readonly expires: number;
  } | null = null;
  /** Requests go side by side: one renewal for all that wait for a token. */
  private asking: Promise<string> | null = null;

  constructor(options: MicrosoftOptions) {
    this.options = options;
  }

  private async signedIn(): Promise<SignedIn | null> {
    try {
      const value = JSON.parse(
        (await this.options.safe.kept()) ?? 'null',
      ) as Partial<SignedIn> | null;
      const { address, refreshToken } = value ?? {};
      return typeof address === 'string' && typeof refreshToken === 'string'
        ? { address, refreshToken }
        : null;
    } catch {
      return null;
    }
  }

  private async keep(address: string, tokens: MicrosoftRenewed): Promise<void> {
    const { refreshToken, accessToken, expires } = tokens;
    await this.options.safe.keep(JSON.stringify({ address, refreshToken }));
    this.current = { refreshToken, token: accessToken, expires };
  }

  readonly kept = async (): Promise<string | null> => (await this.signedIn())?.address ?? null;

  readonly forget = async (): Promise<void> => {
    this.current = null;
    await this.options.safe.forget();
  };

  /** Only Microsoft's own hosts, and never an answer Android saved earlier. */
  private guarded(signal?: AbortSignal, redirect: 'manual' | 'error' = 'error'): HttpFetch {
    return (url, init) => {
      if (!isMicrosoftRequest(url)) return Promise.reject(new Error('not a Microsoft address'));
      const headers = { ...init?.headers, 'Cache-Control': 'no-store' };
      return this.options.fetch(url, { ...init, headers, redirect, ...(signal && { signal }) });
    };
  }

  readonly signIn = async (hint: string | null): Promise<string | null> => {
    const { open, secrets, redirect } = this.options;
    const { verifier, challenge, state } = secrets();
    const answer = await open(
      microsoftSignInPage({ redirect, challenge, state, access: 'own', hint: hint ?? undefined }),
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
      tokens = await exchangeMicrosoft({ code, verifier, redirect }, this.guarded(), 'own');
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
    const signedIn = await this.signedIn();
    if (signedIn?.address !== email) throw new DriveError('auth', 'no sign-in is kept');
    let tokens: MicrosoftRenewed;
    try {
      // (Never cut short: Microsoft replaces the sign-in, and the new one has to be kept.)
      tokens = await refreshMicrosoft(signedIn.refreshToken, this.guarded(), 'own');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new DriveError(error instanceof AuthExpired ? 'auth' : 'offline', message);
    }
    // Disconnected, or signed in again, meanwhile: this one isn't brought back.
    if ((await this.signedIn())?.refreshToken !== signedIn.refreshToken)
      throw new DriveError('auth', 'signed out meanwhile');
    await this.keep(email, tokens);
    return tokens.accessToken;
  }

  private readonly token = async (email: string, fresh: boolean): Promise<string> => {
    const { current } = this;
    if (
      !fresh &&
      current &&
      Date.now() < current.expires - EARLY_MS &&
      (await this.kept()) === email
    )
      return current.token;
    this.asking ??= this.renew(email).finally(() => (this.asking = null));
    return this.asking;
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

  readonly drive = (email: string, signal: AbortSignal): Drive & Changes => {
    const client = new OneDrive({
      fetch: this.guarded(signal),
      token: (fresh) => this.token(email, fresh),
      download: (url, headers) => this.download(url, headers, signal),
    });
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
