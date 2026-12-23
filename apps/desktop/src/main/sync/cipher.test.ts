/**
 * SYNC-01, SPACE-10: a stored sign-in through safeStorage's asynchronous calls. The stand-in keeps
 * to what Electron 45.1 does on Windows (its source): both kinds of call use one key and one format,
 * "v10", a nonce and AES-256-GCM.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signInCipher } from './cipher.js';

function storage(options: { readonly key?: Buffer | null; readonly ready?: boolean } = {}) {
  const { key = randomBytes(32), ready = true } = options;
  const seal = (text: string): Buffer => {
    if (!key) throw new Error('Error while encrypting the text');
    const nonce = randomBytes(12);
    const aes = createCipheriv('aes-256-gcm', key, nonce);
    return Buffer.concat([
      Buffer.from('v10'),
      nonce,
      aes.update(text, 'utf8'),
      aes.final(),
      aes.getAuthTag(),
    ]);
  };
  const open = (data: Buffer): string => {
    if (!key || data.toString('latin1', 0, 3) !== 'v10') throw new Error('Error while decrypting');
    const aes = createDecipheriv('aes-256-gcm', key, data.subarray(3, 15));
    aes.setAuthTag(data.subarray(-16));
    return Buffer.concat([aes.update(data.subarray(15, -16)), aes.final()]).toString('utf8');
  };
  return {
    // What 1.9.x called.
    encryptString: seal,
    decryptString: open,
    // True once the app is ready, also without a usable key (Electron 45.1).
    isAsyncEncryptionAvailable: () => Promise.resolve(ready),
    encryptStringAsync: (text: string) =>
      ready ? Promise.resolve().then(() => seal(text)) : Promise.reject(new Error('not ready')),
    decryptStringAsync: async (data: Buffer) => {
      await Promise.resolve();
      if (!ready) throw new Error('not ready');
      return { result: open(data), shouldReEncrypt: false };
    },
  };
}

const SIGN_IN = JSON.stringify({ email: 'you@example.com', refreshToken: 'ო-1' });

describe('what encrypts a stored sign-in', () => {
  it('reads what 1.9.x stored, and 1.9.x reads what it stores (going back)', async () => {
    const os = storage();
    const cipher = signInCipher(os);
    expect(await cipher.decrypt(os.encryptString(SIGN_IN))).toBe(SIGN_IN);
    const stored = await cipher.encrypt(SIGN_IN);
    expect(stored.toString('latin1')).not.toContain('refreshToken');
    expect(os.decryptString(stored)).toBe(SIGN_IN);
  });

  it('without encryption: stored and read as plain text, as in 1.9.x', async () => {
    // Not ready; ready without a usable key, which Electron still calls available; a test run.
    for (const each of [storage({ ready: false }), storage({ key: null }), null]) {
      const cipher = signInCipher(each);
      const stored = await cipher.encrypt(SIGN_IN);
      expect(stored.toString('utf8')).toBe(SIGN_IN);
      expect(await cipher.decrypt(stored)).toBe(SIGN_IN);
    }
  });

  it('what can’t be decrypted is an error, never text', async () => {
    const cipher = signInCipher(storage());
    // Another PC's or user's key, a damaged file, plain text from when there was no encryption.
    for (const data of [
      storage().encryptString(SIGN_IN),
      Buffer.from('v10'),
      Buffer.from(SIGN_IN, 'utf8'),
    ])
      await expect(cipher.decrypt(data)).rejects.toThrow();
  });

  it('a sign-in that can’t be encrypted is an error, never stored as plain text', async () => {
    const os = storage();
    const cipher = signInCipher({
      ...os,
      encryptStringAsync: (text) =>
        text === SIGN_IN ? Promise.reject(new Error('failed')) : os.encryptStringAsync(text),
    });
    await expect(cipher.encrypt(SIGN_IN)).rejects.toThrow('failed');
  });
});
