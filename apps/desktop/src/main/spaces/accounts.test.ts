import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account } from '../sync/store.js';
import { AccountStore } from './accounts.js';

/** SPACE-10: several accounts; personal sync's stays where it is and is listed first. */
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flint-accounts-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const cipher = {
  encrypt: (text: string) => Buffer.from(`enc:${text}`, 'utf8'),
  decrypt: (data: Buffer) => data.toString('utf8').replace(/^enc:/, ''),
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

  it('an address can’t make a file name outside the folder', async () => {
    const store = new AccountStore(join(folder, 'accounts'), cipher, () => Promise.resolve(null));
    await store.add({ email: '../../evil@example.com', refreshToken: 'x' });
    expect(await readdir(folder)).toEqual(['accounts']);
    expect((await store.list()).map((account) => account.email)).toEqual([
      '../../evil@example.com',
    ]);
  });
});
