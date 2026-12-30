/**
 * Microsoft's side of OneDrive, for spaces and for your own lists (S5, SYNC-01, D-197, D-223,
 * docs/05 §5, R-S4 in docs/06 §8): the app registration, the hosts, and what a sign-in asks and
 * answers. How its page is opened and answers back is each app's own: `microsoft.ts` on the desktop
 * (a listener on this PC) and on the phone (an address only Flint has). Personal accounts are who it
 * is for; a work or school account needs what its organisation allows (Q17).
 */
import type { HttpFetch, HttpResponse } from '../google/http.js';
import { fromBase64url } from './base64url.js';

/** `a=1&b=x%20y`, for an address or a form. */
const form = (fields: Readonly<Record<string, string>>): string =>
  Object.entries(fields)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');

/** The sign-in doesn't count any more: revoked, or unused for too long. */
export class AuthExpired extends Error {
  constructor() {
    super('Sign in again');
    this.name = 'AuthExpired';
  }
}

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

/** Whether Flint may ask this address while a Microsoft account is connected or signing in. */
export function isMicrosoftRequest(url: string): boolean {
  // (No name before the host and no port after it.)
  const host = /^https:\/\/([a-z0-9.-]+)(?:[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();
  return (
    host !== undefined &&
    (HOSTS.includes(host) || DOWNLOAD_HOSTS.some((suffix) => host.endsWith(suffix)))
  );
}

/** What a sign-in, and each renewal of it, gives. */
export interface MicrosoftRenewed {
  readonly refreshToken: string;
  readonly accessToken: string;
  /** When the access token stops working (ms). */
  readonly expires: number;
  readonly access: MicrosoftAccess;
}

export interface MicrosoftTokens extends MicrosoftRenewed {
  /** The account's address, as Microsoft reports it. */
  readonly address: string;
  /** A personal account, or one of an organisation (its administrator decides about Flint, Q17). */
  readonly personal: boolean;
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
  return `${LOGIN}/organizations/adminconsent?${form({ client_id: MICROSOFT_CLIENT_ID })}`;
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
  fetch: HttpFetch,
  access: MicrosoftAccess,
  fields: Readonly<Record<string, string>>,
): Promise<HttpResponse> {
  return fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({
      client_id: MICROSOFT_CLIENT_ID,
      scope: SCOPES[access],
      ...fields,
    }),
  });
}

/**
 * Who signed in, from the ID token. It came straight from Microsoft over TLS in the exchange, so its
 * signature needs no check here (OpenID Connect Core §3.1.3.7).
 */
function whoIs(idToken: string | undefined): { address: string; personal: boolean } | null {
  try {
    const claims = JSON.parse(fromBase64url(idToken?.split('.')[1] ?? '') ?? '') as Record<
      string,
      unknown
    >;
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

/** One sign-in's address in the browser. `hint`: the account to sign in with again. */
export function microsoftSignInPage(request: {
  readonly redirect: string;
  readonly challenge: string;
  readonly state: string;
  readonly access: MicrosoftAccess;
  readonly hint?: string | undefined;
}): string {
  const { redirect, challenge, state, access, hint } = request;
  return `${AUTHORITY}/authorize?${form({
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
  })}`;
}

/** The tokens for the code Microsoft answered with (its `state` already checked). */
export async function exchangeMicrosoft(
  answered: { readonly code: string; readonly verifier: string; readonly redirect: string },
  fetch: HttpFetch,
  access: MicrosoftAccess,
): Promise<MicrosoftTokens> {
  const response = await ask(fetch, access, {
    grant_type: 'authorization_code',
    code: answered.code,
    code_verifier: answered.verifier,
    redirect_uri: answered.redirect,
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
}

/** Why Microsoft answered without a code: `error` and its description, null when it isn't ours. */
export function microsoftRefusal(error: string | null, description: string | null): Error {
  if (ADMIN_NEEDED.test(description ?? '')) return new NeedsAdmin();
  return new Error(error === 'access_denied' ? 'OneDrive access was declined' : 'Sign-in failed');
}

/**
 * New tokens from the refresh token. Microsoft replaces the refresh token each time: the new one
 * must be kept (R-S4). `AuthExpired` when it is refused (revoked, unused for 90 days). `access`: what
 * the account is known to have given: asked for more than that, Microsoft refuses.
 */
export async function refreshMicrosoft(
  refreshToken: string,
  fetch: HttpFetch,
  access: MicrosoftAccess = 'all',
): Promise<MicrosoftRenewed> {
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
