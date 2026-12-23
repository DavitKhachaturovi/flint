/**
 * What encrypts a stored sign-in (SYNC-01, SPACE-10, D-194): Electron's safeStorage, through its
 * asynchronous calls. On Windows they use the key (DPAPI, in app data's `Local State`) and the
 * format of the synchronous ones Flint 1.9.x has, so each reads what the other stored.
 */
import type { SafeStorage } from 'electron';
import type { Cipher } from './store.js';

type Storage = Pick<
  SafeStorage,
  'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'
>;

/**
 * Whether anything can be encrypted here. Electron 45.1 answers `isAsyncEncryptionAvailable` with
 * true once the app is ready, also without a usable key: only encrypting something tells.
 */
async function available(storage: Storage): Promise<boolean> {
  if (!(await storage.isAsyncEncryptionAvailable())) return false;
  return storage.encryptStringAsync('?').then(
    () => true,
    () => false,
  );
}

/** `null` (test runs), or no encryption on this PC: plain text, as it always was. */
export function signInCipher(storage: Storage | null): Cipher {
  return {
    encrypt: async (text) =>
      storage && (await available(storage))
        ? storage.encryptStringAsync(text)
        : Buffer.from(text, 'utf8'),
    // `shouldReEncrypt` (a newer key; never on Windows, which has one) needs nothing: the sign-in
    // was read, and its next save uses that key.
    decrypt: async (data) =>
      storage && (await available(storage))
        ? (await storage.decryptStringAsync(data)).result
        : data.toString('utf8'),
  };
}
