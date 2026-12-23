import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SyncStore, type Account, type Cipher } from '../sync/store.js';
import { AccountStore, accountKey, readAccountKey } from './accounts.js';

/** SPACE-10: several accounts; personal sync's stays where it is and is listed first. */
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flint-accounts-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const cipher: Cipher = {
  encrypt: (text) => Promise.resolve(Buffer.from(`enc:${text}`, 'utf8')),
  decrypt: (data) => Promise.resolve(data.toString('utf8').replace(/^enc:/, '')),
};

describe('the accounts spaces live with (SPACE-10)', () => {
  it('personal sync’s account first, then the others; never two of one address', async () => {
    let personal: Account | null = { email: 'you@example.com', refreshToken: 'p' };
    const store = new AccountStore(join(folder, 'accounts'), cipher, () =>
      Promise.resolve(personal),
    );
    await store.add({ email: 'work@example.com', refreshToken: 'w' });
    await store.add({ email: 'YOU@example.com', refreshToken: 'again' });
    expect((await store.list()).map((account) => account.email)).toEqual([
      'you@example.com',
      'work@example.com',
    ]);
    // Encrypted on disk, one file per address, none for personal sync's.
    const files = await readdir(join(folder, 'accounts'));
    expect(files.filter((name) => name.endsWith('.bin'))).toHaveLength(1);
    const [file] = files.filter((name) => name.endsWith('.bin'));
    expect(await readFile(join(folder, 'accounts', file ?? ''), 'utf8')).toMatch(/^enc:/);
    expect((await store.get('WORK@example.com'))?.refreshToken).toBe('w');
    await store.remove('work@example.com');
    personal = null;
    expect(await store.list()).toEqual([]);
  });

  it('one address with Google and with Microsoft is two accounts (S5)', async () => {
    const both = 'You@example.com';
    const store = new AccountStore(join(folder, 'accounts'), cipher, () =>
      Promise.resolve({ email: both, refreshToken: 'google' }),
    );
    await store.add({ email: both, refreshToken: 'microsoft-1', provider: 'microsoft' });
    expect(await store.list()).toHaveLength(2);
    const key = accountKey('microsoft', both);
    expect(readAccountKey(key)).toEqual({ provider: 'microsoft', address: 'you@example.com' });
    // A Google account's key is its address, as before there were others.
    expect(accountKey('google', both)).toBe('you@example.com');
    expect(accountKey(undefined, both)).toBe('you@example.com');
    // Microsoft replaces the refresh token at each renewal: the same account, its new token.
    await store.add({ email: both, refreshToken: 'microsoft-2', provider: 'microsoft' });
    expect((await store.get(key))?.refreshToken).toBe('microsoft-2');
    expect((await store.get(both))?.refreshToken).toBe('google');
    await store.remove(key);
    expect((await store.list()).map((account) => account.refreshToken)).toEqual(['google']);
  });

  it('a Microsoft account is out of sight of a Flint that knows only Google (going back to 1.9)', async () => {
    const store = new AccountStore(join(folder, 'accounts'), cipher, () => Promise.resolve(null));
    await store.add({ email: 'you@example.com', refreshToken: 'm-1', provider: 'microsoft' });
    // 1.9 takes every .bin for a Google account.
    const names = (await readdir(join(folder, 'accounts'))).filter((name) => name !== 'tmp');
    expect(names).toHaveLength(1);
    expect(names.filter((name) => name.endsWith('.bin'))).toEqual([]);
    // One stored under its first name (test versions of S5) is still read, and moves on renewal.
    const old = join(folder, 'accounts', 'microsoft=old%40example%2Ecom.bin');
    await writeFile(
      old,
      await cipher.encrypt(
        JSON.stringify({ email: 'old@example.com', refreshToken: 'o-1', provider: 'microsoft' }),
      ),
    );
    expect((await store.list()).map((account) => account.refreshToken)).toEqual(['o-1', 'm-1']);
    await store.add({ email: 'old@example.com', refreshToken: 'o-2', provider: 'microsoft' });
    expect((await store.list()).map((account) => account.refreshToken)).toEqual(['o-2', 'm-1']);
    await store.remove(accountKey('microsoft', 'old@example.com'));
    expect((await store.list()).map((account) => account.refreshToken)).toEqual(['m-1']);
  });

  it('a renewed sign-in being stored never lands after its Disconnect', async () => {
    const store = new AccountStore(join(folder, 'accounts'), cipher, () => Promise.resolve(null));
    const renewed = store.keep({
      email: 'you@example.com',
      refreshToken: 'm-2',
      provider: 'microsoft',
    });
    await Promise.all([renewed, store.remove(accountKey('microsoft', 'you@example.com'))]);
    expect(await store.list()).toEqual([]);
    // Renewed after it: not stored.
    const late = { email: 'you@example.com', refreshToken: 'm-3', provider: 'microsoft' } as const;
    expect(await store.renew(late)).toBe(false);
    expect(await store.list()).toEqual([]);
    await store.add({ ...late, refreshToken: 'm-4' });
    expect(await store.renew(late)).toBe(true);
    expect((await store.list())[0]?.refreshToken).toBe('m-3');
  });

  it('slow encryption and decryption keep the order asked; quitting waits for it', async () => {
    const opens: (() => void)[] = [];
    let held = false;
    const wait = (): Promise<void> =>
      held ? new Promise((resolve) => opens.push(resolve)) : Promise.resolve();
    const slow: Cipher = {
      encrypt: async (text) => (await wait(), cipher.encrypt(text)),
      decrypt: async (data) => (await wait(), cipher.decrypt(data)),
    };
    const personal = new SyncStore(join(folder, 'sync'), slow);
    await personal.writeAccount({ email: 'you@example.com', refreshToken: 'p' });
    const store = new AccountStore(join(folder, 'accounts'), slow, () => personal.readAccount());
    const account = { email: 'work@example.com', refreshToken: 'w-1' };
    /** Lets each one through as it comes, until all is done. */
    const finish = async (work: Promise<unknown>): Promise<void> => {
      held = false;
      for (const open of opens.splice(0)) open();
      await work;
    };
    // Added, then disconnected while Flint still reads whose personal sync's is.
    held = true;
    const added = store.add(account);
    await expect.poll(() => opens.length).toBe(1);
    const removed = store.remove('work@example.com');
    let settled = false;
    const quit = store.settled().then(() => (settled = true));
    // Many times the disk work a Disconnect does.
    for (let turn = 0; turn < 12; turn++) await readdir(folder);
    expect(settled).toBe(false);
    await finish(Promise.all([added, removed, quit]));
    expect((await store.list()).map((each) => each.refreshToken)).toEqual(['p']);
    // Two sign-ins of one account: the later one stays, however long the first took to encrypt.
    held = true;
    const first = store.keep(account);
    await expect.poll(() => opens.length).toBe(1);
    const second = store.keep({ ...account, refreshToken: 'w-2' });
    await finish(Promise.all([first, second]));
    expect((await store.get('work@example.com'))?.refreshToken).toBe('w-2');
  });

  it('one that can’t be decrypted is left out, its file and the others stay', async () => {
    const accounts = join(folder, 'accounts');
    const store = new AccountStore(accounts, cipher, () => Promise.resolve(null));
    await store.add({ email: 'a@example.com', refreshToken: 'a' });
    await store.add({ email: 'b@example.com', refreshToken: 'b' });
    const names = await readdir(accounts);
    const failing: Cipher = {
      ...cipher,
      decrypt: async (data) => {
        const text = await cipher.decrypt(data);
        if (text.includes('a@example.com')) throw new Error('locked');
        return text;
      },
    };
    const locked = new AccountStore(accounts, failing, () => Promise.resolve(null));
    expect((await locked.list()).map((each) => each.email)).toEqual(['b@example.com']);
    expect(await readdir(accounts)).toEqual(names);
    expect(await store.list()).toHaveLength(2);
  });

  it('an address can’t make a file name outside the folder', async () => {
    const store = new AccountStore(join(folder, 'accounts'), cipher, () => Promise.resolve(null));
    await store.add({ email: '../../evil@example.com', refreshToken: 'x' });
    expect(await readdir(folder)).toEqual(['accounts']);
    expect((await store.list()).map((account) => account.email)).toEqual([
      '../../evil@example.com',
    ]);
  });
});
