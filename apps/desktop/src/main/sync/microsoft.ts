/**
 * Microsoft's side of OneDrive, for spaces and for your own lists (S5, SYNC-01, D-197, D-190 Q17 and Q27, docs/05 §5, R-S4 in docs/06 §8):
 * the app registration, the hosts, and the sign-in. Personal Microsoft accounts are who it is for;
 * a work or school account can use it only once its administrator has approved Flint (Q17).
 */
import { AuthExpired, browserSignIn, type Fetch, type SignIn, type Tokens } from './oauth.js';

/** Flint's registration in Microsoft Entra, a public client: its ID is no secret, and it has none. */
export const MICROSOFT_CLIENT_ID = '949e80d4-8f1f-4daf-a18b-4acd43bf2880';

const LOGIN = 'https://login.microsoftonline.com';
/** Personal accounts and any organisation's. */
const AUTHORITY = `${LOGIN}/common/oauth2/v2.0`;
export const GRAPH = 'https://graph.microsoft.com/v1.0';

/**
 * What an account lets Flint open. `own`: Flint's own folder only (`Apps/Flint`), all that your own
 * lists need (D-197 Q3). `all`: the account's files and those shared with it: what a personal account
 * needs to share a space, and to open one shared with it (R-S4); asked for when a space is first made
 * or joined. `Files.ReadWrite.All` is never asked for.
 */
export type MicrosoftAccess = 'own' | 'all';

const SCOPES: Readonly<Record<MicrosoftAccess, string>> = {
  own: 'openid email offline_access Files.ReadWrite.AppFolder',
  all: 'openid email offline_access Files.ReadWrite',
};

/**
 * What was granted: Microsoft answers with everything the account ever gave Flint, so an account
 * asked for its folder only may have given all of it before (measured, D-197).
 */
function granted(scope: string | undefined, asked: MicrosoftAccess): MicrosoftAccess {
  if (scope === undefined) return asked;
  return /(?:^|[\s/])Files\.ReadWrite(?:\s|$)/i.test(scope) ? 'all' : 'own';
}

/** The tenant every personal Microsoft account belongs to (Microsoft's documentation). */
const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';

/** Hosts a spaces request may reach, while a Microsoft account is connected or signing in. */
const HOSTS: readonly string[] = ['graph.microsoft.com', 'login.microsoftonline.com'];
/**
 * Where Graph sends a download (a short-lived address on Microsoft's storage): the first two for
 * personal accounts, `contoso-my.sharepoint.com` for an organisation's (its people's own OneDrives;
 * its other SharePoint sites aren't needed).
 */
const DOWNLOAD_HOSTS: readonly string[] = [
  '.files.1drv.com',
  '.microsoftpersonalcontent.com',
  '-my.sharepoint.com',
];

export function isMicrosoftRequest(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      parsed.username === '' &&
      (HOSTS.includes(parsed.hostname) ||
        DOWNLOAD_HOSTS.some((suffix) => parsed.hostname.endsWith(suffix)))
    );
  } catch {
    return false;
  }
}

export interface MicrosoftTokens extends Tokens {
  /** The account's address, as Microsoft reports it. */
  readonly address: string;
  /** A personal account, or one of an organisation (its administrator decides about Flint, Q17). */
  readonly personal: boolean;
  readonly access: MicrosoftAccess;
}

/** The organisation of a work account doesn't let its people approve Flint themselves (Q17). */
export class NeedsAdmin extends Error {
  /** Where an administrator approves Flint for the organisation: a link to copy and send. */
  readonly link: string;

  constructor() {
    super('Your organisation has to approve Flint first');
    this.name = 'NeedsAdmin';
    this.link = adminLink();
  }
}

/** Microsoft's approval page for administrators; it works for whichever organisation opens it. */
export function adminLink(): string {
  const params = new URLSearchParams({ client_id: MICROSOFT_CLIENT_ID });
  return `${LOGIN}/organizations/adminconsent?${params.toString()}`;
}

/**
 * Microsoft's codes for "an administrator has to approve this app": by the organisation's rules
 * (90093, 90094), with its form to ask for it (90095), and because the app counts as risky, as one
 * of an unverified publisher can (900941, 900981).
 */
const ADMIN_NEEDED = /AADSTS(?:90093|90094|90095|900941|900981)\b/;

interface TokenAnswer {
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  readonly expires_in?: number;
  readonly scope?: string;
  readonly error?: string;
  readonly error_description?: string;
}

/** Microsoft's own words, without the trace lines after them. */
const reason = (answer: TokenAnswer, status: number): string =>
  answer.error_description?.split(/\r?\n/)[0] ?? answer.error ?? `Sign-in failed (${status})`;

function ask(
  fetch: Fetch,
  access: MicrosoftAccess,
  fields: Readonly<Record<string, string>>,
): Promise<Response> {
  return fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: MICROSOFT_CLIENT_ID,
      scope: SCOPES[access],
      ...fields,
    }).toString(),
  });
}

/**
 * Who signed in, from the ID token. It came straight from Microsoft over TLS in the exchange, so its
 * signature needs no check here (OpenID Connect Core §3.1.3.7).
 */
function whoIs(idToken: string | undefined): { address: string; personal: boolean } | null {
  try {
    const claims = JSON.parse(
      Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const address = [claims['email'], claims['preferred_username']].find(
      (value): value is string => typeof value === 'string' && value.includes('@'),
    );
    return address === undefined
      ? null
      : { address: address.trim(), personal: claims['tid'] === PERSONAL_TENANT };
  } catch {
    return null;
  }
}

/** Microsoft's sign-in in the default browser; `hint`: the address to sign in with again. */
export function signInMicrosoft(
  open: (url: string) => void,
  fetch: Fetch,
  hint?: string,
  access: MicrosoftAccess = 'all',
): SignIn<MicrosoftTokens> {
  return browserSignIn<MicrosoftTokens>({
    open,
    // As registered: Microsoft ignores the port of a localhost address, never its name.
    redirect: (port) => `http://localhost:${port}`,
    url: ({ redirect, challenge, state }) =>
      `${AUTHORITY}/authorize?${new URLSearchParams({
        client_id: MICROSOFT_CLIENT_ID,
        response_type: 'code',
        response_mode: 'query',
        redirect_uri: redirect,
        scope: SCOPES[access],
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        // Which account is asked, unless it is known: a browser is often signed in to another one.
        ...(hint === undefined ? { prompt: 'select_account' } : { login_hint: hint }),
      }).toString()}`,
    exchange: async (code, verifier, redirect) => {
      const response = await ask(fetch, access, {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
      });
      const answer = (await response.json()) as TokenAnswer;
      if (!response.ok || !answer.access_token || !answer.refresh_token) {
        if (ADMIN_NEEDED.test(answer.error_description ?? '')) throw new NeedsAdmin();
        throw new Error(reason(answer, response.status));
      }
      const who = whoIs(answer.id_token);
      if (!who) throw new Error('Microsoft didn’t say which account signed in');
      return {
        ...who,
        access: granted(answer.scope, access),
        refreshToken: answer.refresh_token,
        accessToken: answer.access_token,
        expires: Date.now() + (answer.expires_in ?? 3600) * 1000,
      };
    },
    failed: "OneDrive wasn't connected.",
    refused: (error, answer) =>
      ADMIN_NEEDED.test(answer.get('error_description') ?? '')
        ? new NeedsAdmin()
        : new Error(error === 'access_denied' ? 'OneDrive access was declined' : 'Sign-in failed'),
  });
}

/**
 * New tokens from the refresh token. Microsoft replaces the refresh token each time: the new one
 * must be kept (R-S4). `AuthExpired` when it is refused (revoked, unused for 90 days). `access`: what
 * the account is known to have given: asked for more than that, Microsoft refuses.
 */
export async function refreshMicrosoft(
  refreshToken: string,
  fetch: Fetch,
  access: MicrosoftAccess = 'all',
): Promise<Tokens & { readonly access: MicrosoftAccess }> {
  const response = await ask(fetch, access, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const answer = (await response.json().catch(() => ({}))) as TokenAnswer;
  if (response.status === 400 || response.status === 401) throw new AuthExpired();
  if (!response.ok || !answer.access_token) throw new Error(reason(answer, response.status));
  return {
    access: granted(answer.scope, access),
    refreshToken: answer.refresh_token ?? refreshToken,
    accessToken: answer.access_token,
    expires: Date.now() + (answer.expires_in ?? 3600) * 1000,
  };
}
