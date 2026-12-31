import { GoogleDrive, md5, RequestPace, type HttpFetch } from '@flint/core/google';
import { DriveError } from '@flint/core/sync';
import Constants from 'expo-constants';
import { fetch } from 'expo/fetch';
import {
  authorizeDrive,
  chooseAccount,
  clearToken,
  pickFiles,
} from '../../modules/flint-google-auth';

/** The hosts sync may reach (APP-09, docs/05 §5): Google's Drive, and nothing else. */
const HOST = 'https://www.googleapis.com/';
/**
 * Drive's stand-in (scripts/test-drive.mjs), only in a development app built with its address
 * (app.config.ts): never in the released one.
 */
const TEST = (Constants.expoConfig?.extra?.['testDrive'] as string | undefined) ?? null;
/** Google Play services keeps the token; it is asked for again this often. */
const TOKEN_FOR_MS = 5 * 60_000;

/** What went wrong with a sign-in, as sync's own words. */
function problem(error: unknown): DriveError {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  // Google Play services: no network, a timeout, an error inside it.
  const passing = ['GOOGLE_7', 'GOOGLE_8', 'GOOGLE_15', 'NO_ACTIVITY', 'BUSY'];
  return new DriveError(passing.includes(String(code)) ? 'offline' : 'auth', message);
}

/** One pace per account, whatever engine asks (D-199): Google counts an account's requests together. */
const paces = new Map<string, RequestPace>();

/** An account's Drive (MOB-13): the desktop's client, with tokens from Google Play services. */
export function googleDrive(email: string, signal: AbortSignal): GoogleDrive {
  let current: { readonly token: string; readonly at: number } | null = null;
  // Requests go side by side: one question for all that wait for a token.
  let asking: Promise<string> | null = null;
  const ask = async (fresh: boolean): Promise<string> => {
    try {
      if (fresh && current) await clearToken(current.token);
      const { accessToken } = await authorizeDrive(email, false);
      if (!accessToken) throw new Error('Google gave no access token');
      current = { token: accessToken, at: Date.now() };
      return accessToken;
    } catch (error) {
      current = null;
      throw problem(error);
    }
  };
  const guarded: HttpFetch = (url, init) => {
    if (!url.startsWith(HOST)) return Promise.reject(new Error(`not Google Drive: ${url}`));
    // Never an answer Android saved earlier: an old one can say that the folder is in the trash.
    // (Not `cache`: React Native would add a parameter to Google's address.)
    const headers = { ...init?.headers, 'Cache-Control': 'no-store' };
    return fetch(TEST === null ? url : url.replace(HOST, TEST), { ...init, headers, signal });
  };
  const pace = paces.get(email) ?? new RequestPace();
  paces.set(email, pace);
  return new GoogleDrive({
    fetch: guarded,
    md5,
    pace,
    token: (fresh) => {
      if (TEST !== null) return Promise.resolve('test');
      if (!fresh && current && Math.abs(Date.now() - current.at) < TOKEN_FOR_MS)
        return Promise.resolve(current.token);
      asking ??= ask(fresh).finally(() => (asking = null));
      return asking;
    },
  });
}

/**
 * Connect Google Drive: which of the phone's Google accounts (Android's own list), then Google's
 * consent, the first time. The account's address, or null when either was closed.
 */
export async function signInToGoogle(current: string | null): Promise<string | null> {
  if (TEST !== null) return 'alex@example.com';
  const email = await chooseAccount(current);
  if (email === null) return null;
  try {
    const { accessToken, scopes } = await authorizeDrive(email, true);
    if (accessToken && scopes.some((scope) => scope.endsWith('/drive.file'))) return email;
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'CANCELLED') return null;
    if (code === 'GOOGLE_7')
      throw new Error('No connection to Google. Try again when you’re online.', { cause: error });
    throw error;
  }
  throw new Error('Google didn’t let Flint use Drive. Connect again and allow it.');
}

/**
 * SPACE-06: Google's page with a space's two files, for an account chosen on this phone: with
 * `drive.file`, only picking them there lets Flint open files that someone shared. The account's
 * address, or null when either was closed. Whether both were picked shows when they are opened.
 */
export async function pickSpaceFiles(files: readonly string[]): Promise<string | null> {
  if (TEST !== null) return 'alex@example.com';
  const email = await chooseAccount(null);
  if (email === null) return null;
  try {
    const { accessToken } = await pickFiles(email, files);
    // (The one from before may not know of the files yet.)
    if (accessToken) await clearToken(accessToken);
    return email;
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'CANCELLED') return null;
    if (code === 'GOOGLE_7')
      throw new Error('No connection to Google. Try again when you’re online.', { cause: error });
    throw error;
  }
}
