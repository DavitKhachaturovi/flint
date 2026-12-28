/**
 * How sync reaches Google (SYNC-01, D-161 Q7, docs/05 §5): the installed and development builds
 * sign in with Google and talk to the Drive API through sync's own session; test runs get an
 * in-process fake Drive and sign-in instead, so the network test still allows no endpoint at all.
 */
import { FakeDrive } from '@flint/core/sync';
import {
  DRIVE_TRASH_URL,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  fileUrl,
  folderUrl,
} from './google.js';
import { GoogleDrive } from './google-drive.js';
import { RequestPace } from './request-pace.js';
import { AuthExpired, refresh, signIn, type Client, type Fetch, type Tokens } from './oauth.js';

const CLIENT: Client = { id: GOOGLE_CLIENT_ID, secret: GOOGLE_CLIENT_SECRET };
import type { SyncConnection } from './service.js';

/** The Desktop client (spaces sign in and pick with the same one, SPACE-06). */
export const GOOGLE_CLIENT: Client = CLIENT;

/** One pace per sign-in: own lists, spaces and the change feed ask the same account (D-199). */
const paces = new Map<string, RequestPace>();

/** Whether this build can talk to Google at all (both halves of the client). */
export const googleAvailable = (): boolean => CLIENT.id !== '' && CLIENT.secret !== '';

/**
 * The Drive client for one account: `tokens` from a sign-in (used until they expire), refreshed
 * with its refresh token afterwards. Spaces use it for the account that holds or joins a space.
 */
export function googleDriveFor(fetch: Fetch, refreshToken: string, tokens?: Tokens): GoogleDrive {
  const pace = paces.get(refreshToken) ?? new RequestPace();
  paces.set(refreshToken, pace);
  let current: Tokens | null = tokens ?? null;
  // Requests go side by side (D-199): one renewal for all that ask for it.
  let renewing: Promise<Tokens> | null = null;
  return new GoogleDrive({
    fetch,
    pace,
    token: async (fresh) => {
      if (!current || fresh || current.expires - Date.now() < 60_000) {
        renewing ??= refresh(CLIENT, refreshToken, fetch).finally(() => (renewing = null));
        try {
          current = await renewing;
        } catch (error) {
          if (error instanceof AuthExpired) {
            const { DriveError } = await import('@flint/core/sync');
            throw new DriveError('auth');
          }
          throw error;
        }
      }
      return current.accessToken;
    },
  });
}

/** The real one: Google's sign-in in the browser, the Drive API over `fetch` (sync's session). */
export function googleConnection(fetch: Fetch, open: (url: string) => void): SyncConnection {
  return {
    // Both halves, or the build says "Not set up in this build".
    available: CLIENT.id !== '' && CLIENT.secret !== '',
    signIn(hint) {
      const pending = signIn(CLIENT, open, fetch, undefined, hint);
      const result = pending.result.then(async (tokens) => {
        const drive = new GoogleDrive({ fetch, token: () => Promise.resolve(tokens.accessToken) });
        return { email: await drive.email(), refreshToken: tokens.refreshToken };
      });
      return { result, cancel: () => pending.cancel() };
    },
    pickSpace(fileIds) {
      const pending = signIn(CLIENT, open, fetch, {
        fileIds: [...fileIds],
        allowMultiple: true,
        chooseAccount: true,
      });
      const result = pending.result.then(async (tokens) => {
        const drive = new GoogleDrive({ fetch, token: () => Promise.resolve(tokens.accessToken) });
        return {
          email: await drive.email(),
          refreshToken: tokens.refreshToken,
          picked: tokens.picked ?? [],
        };
      });
      return { result, cancel: () => pending.cancel() };
    },
    drive: ({ refreshToken }, signal) =>
      googleDriveFor(signal ? (url, init) => fetch(url, { ...init, signal }) : fetch, refreshToken),
    open,
    folderUrl,
    fileUrl,
    trashUrl: DRIVE_TRASH_URL,
  };
}

/** Test runs: one fake Drive in this process, a sign-in that answers at once (FLINT_E2E). */
export function testConnection(
  fake: FakeDrive,
  open: (url: string) => void,
  /** Whether the network guard would let Google's sign-in through now. */
  allowed: () => boolean = () => true,
): SyncConnection {
  /** An answer as the real sign-in gives it: only when its request isn't blocked. */
  const answered = async <T>(value: T): Promise<T> => {
    await Promise.resolve();
    if (!allowed()) throw new Error('net::ERR_BLOCKED_BY_CLIENT');
    return value;
  };
  return {
    available: true,
    signIn(hint) {
      if (hint !== undefined) open(`sign in again: ${hint}`);
      return {
        result: answered({ email: 'you@gmail.com', refreshToken: 'test-token' }),
        cancel: () => undefined,
      };
    },
    // Test runs: the picker answers at once, both files picked.
    pickSpace(fileIds) {
      return {
        result: answered({
          email: 'you@gmail.com',
          refreshToken: 'test-token',
          picked: [...fileIds],
        }),
        cancel: () => undefined,
      };
    },
    drive: () => fake.as(),
    open,
    folderUrl,
    fileUrl,
    trashUrl: DRIVE_TRASH_URL,
  };
}
