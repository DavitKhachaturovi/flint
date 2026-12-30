/**
 * SYNC-01, SPACE-10 (mockup 19): starting your own lists' sync with a connected account, stopping it
 * and keeping the account, disconnecting, signing in again; on real sync files with the fake Drive.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DriveError, FakeDrive, type LocalSide } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatusView } from '../../shared/sync.js';
import { AccountStore } from '../spaces/accounts.js';
import { testConnection } from './connection.js';
import { NeedsAdmin } from './microsoft.js';
import { signInProblem } from './oauth.js';
import { SyncService, type SyncConnection } from './service.js';
import { SyncStore, type Account, type Cipher } from './store.js';

// Real files, flushed to disk each time: a slow disk may need more than Vitest's 5 s (a ceiling only;
// nothing here waits for a time, D-156).
vi.setConfig({ testTimeout: 30_000 });

const plain: Cipher = {
  encrypt: (text) => Promise.resolve(Buffer.from(text, 'utf8')),
  decrypt: (data) => Promise.resolve(data.toString('utf8')),
};
const LIST = (task: string): string =>
  `---\nflint: 1\nid: groc\nmode: tasks\n---\n- [ ] ${task} [id:: aaaaaa]\n`;

let root: string;
let services: SyncService[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flint-sync-service-'));
});
afterEach(async () => {
  for (const each of services) await each.close();
  services = [];
  // (Windows may still be finishing a file.)
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

/**
 * This PC: its lists in memory, sync's files on disk, a Drive for each account. A second one in the
 * same test is Flint started again. `started`: false leaves starting to the test.
 */
async function pc(cipher: Cipher = plain, started = true) {
  const lists = new Map<string, { name: string; text: string }>([
    ['groc', { name: 'Groceries', text: LIST('Oat milk') }],
  ]);
  const trashed: string[] = [];
  const local = {
    device: 'DESKTOP',
    now: () => Date.UTC(2026, 2, 10, 9, 0),
    items: () =>
      Promise.resolve(
        [...lists].map(([listId, { name }]) => ({ listId, name, group: null, skip: false })),
      ),
    read: (id) => Promise.resolve(lists.get(id)?.text ?? null),
    write: (id, text, name) => {
      lists.set(id, { name: lists.get(id)?.name ?? name, text });
      return Promise.resolve(lists.get(id)?.name ?? name);
    },
    rename: (_id, name) => Promise.resolve(name),
    trashList: (id) => {
      trashed.push(id);
      lists.delete(id);
      return Promise.resolve();
    },
    trashTask: () => Promise.resolve(),
    groups: () => Promise.resolve([]),
    applyGroups: () => Promise.resolve(),
    taskTimes: () => Promise.resolve(new Map()),
    applyTaskTimes: () => Promise.resolve(),
    renamedTasks: () => Promise.resolve(),
    readAttachment: () => Promise.resolve(null),
    attachmentSize: () => Promise.resolve(null),
    writeAttachment: () => Promise.resolve(),
    linkedFileSize: () => Promise.resolve(null),
  } satisfies LocalSide;
  const drives = new Map<string, FakeDrive>();
  const driveOf = (token: string): FakeDrive => {
    const drive = drives.get(token) ?? new FakeDrive();
    drives.set(token, drive);
    return drive;
  };
  /** Who signs in next, and how long Drive takes to answer. */
  const next = {
    account: { email: 'you@example.com', refreshToken: 'you' } as Account | Error,
    /** The browser stays open until this is called (with Cancel too, its answer still comes). */
    answer: null as Promise<void> | null,
    cancelled: 0,
  };
  const gate = {
    wait: null as Promise<void> | null,
    fail: null as Error | null,
    /** A list going up for the first time waits for this, then lands. */
    create: null as Promise<void> | null,
  };
  const signIns: string[] = [];
  const connection: SyncConnection = {
    ...testConnection(new FakeDrive(), () => undefined),
    signIn: () => {
      signIns.push('browser');
      const { account, answer } = next;
      return {
        result: (async () => {
          await answer;
          if (account instanceof Error) throw account;
          return account;
        })(),
        cancel: () => void next.cancelled++,
      };
    },
    drive: ({ refreshToken: token }) => {
      const real = driveOf(token.replace(/-\d+$/, '')).as();
      return {
        ...real,
        create: async (...args) => {
          if (args[2] === 'Groceries') {
            const waits = gate.create;
            gate.create = null;
            await waits;
          }
          return real.create(...args);
        },
        list: async (folder) => {
          await gate.wait;
          if (gate.fail) throw gate.fail;
          return real.list(folder);
        },
      };
    },
  };
  const store = new SyncStore(join(root, 'sync'), cipher);
  const accounts = new AccountStore(join(root, 'accounts'), cipher, () => store.readAccount());
  let status: SyncStatusView | null = null;
  const service = new SyncService({
    store,
    connection,
    local,
    accounts: {
      get: (key) => accounts.get(key),
      keep: (account) => accounts.keep(account),
      remove: (key) => accounts.remove(key),
    },
    folderName: 'Flint',
    app: { name: 'Flint', version: '1.10.0' },
    items: () =>
      Promise.resolve(
        [...lists].map(([id, { name }]) => ({ id, name, mode: 'tasks' as const, group: null })),
      ),
    groups: () => Promise.resolve([]),
    log: () => undefined,
    onStatus: (view) => (status = view),
  });
  services.push(service);
  if (started) await service.start();
  const files = async (folder: string): Promise<string[]> =>
    (await readdir(join(root, folder), { recursive: true }).catch(() => []))
      .filter((name) => /\.(?:bin|json|md)$/.test(name))
      .sort();
  return {
    service,
    accounts,
    store,
    lists,
    trashed,
    next,
    gate,
    signIns,
    files,
    status: (): SyncStatusView | null => status,
    inDrive: (token: string) => Object.fromEntries(driveOf(token).contents()),
    /** Every file's name: two of one name show here. */
    filesInDrive: (token: string) => driveOf(token).names(),
  };
}

describe('syncing your own lists', () => {
  it('with an account already connected: no sign-in, no question when what syncs is known', async () => {
    const here = await pc();
    await here.accounts.add({ email: 'you@example.com', refreshToken: 'you' });
    await here.service.act({ kind: 'connect', account: 'you@example.com', mode: 'everything' });
    expect(here.signIns).toEqual([]);
    expect(here.status()).toMatchObject({ phase: 'synced', email: 'you@example.com' });
    expect(here.inDrive('you')).toEqual({ Groceries: LIST('Oat milk') });
    // One account, stored once.
    expect(await here.accounts.list()).toHaveLength(1);
    expect(await here.files('accounts')).toEqual([]);
  });

  it('through the browser with what syncs already chosen; without it, it is asked', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    expect(here.status()?.phase).toBe('synced');
    await here.service.act({ kind: 'stop-syncing' });
    await here.service.act({ kind: 'connect' });
    expect(here.status()?.phase).toBe('setup');
    expect(here.signIns).toEqual(['browser', 'browser']);
  });

  it('an account disconnected meanwhile: said, nothing started', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', account: 'gone@example.com', mode: 'everything' });
    expect(here.status()).toMatchObject({
      phase: 'disconnected',
      connectError: 'that account is no longer connected here',
    });
  });

  it('Stop syncing keeps the account and every list, here and in Drive; starting again merges', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    await here.service.act({ kind: 'stop-syncing' });
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null, synced: [] });
    expect((await here.accounts.list()).map((each) => each.refreshToken)).toEqual(['you']);
    expect(await here.files('sync')).toEqual([]);
    expect(here.inDrive('you')).toEqual({ Groceries: LIST('Oat milk') });
    here.lists.set('groc', { name: 'Groceries', text: LIST('Oat milk, two') });
    await here.service.act({ kind: 'connect', account: 'you@example.com', mode: 'everything' });
    expect(here.lists.get('groc')?.text).toContain('Oat milk, two');
    expect(here.trashed).toEqual([]);
  });

  it('Disconnect forgets the account here; no list changes', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    expect(await here.service.disconnect('other@example.com')).toBe(false);
    expect(await here.service.disconnect('You@example.com')).toBe(true);
    expect(await here.accounts.list()).toEqual([]);
    expect(await here.files('.')).toEqual([]);
    expect(here.lists.get('groc')?.text).toBe(LIST('Oat milk'));
    expect(here.inDrive('you')).toEqual({ Groceries: LIST('Oat milk') });
  });

  it('stopped while a sync runs: what it still writes is forgotten too, and starting waits for it', async () => {
    const here = await pc();
    let open: () => void = () => undefined;
    here.gate.wait = new Promise((resolve) => (open = resolve));
    const first = here.service.act({ kind: 'connect', mode: 'everything' });
    await expect.poll(() => here.status()?.phase).toBe('syncing');
    const stopped = here.service.act({ kind: 'stop-syncing' });
    // Said at once, whatever is still under way.
    await expect.poll(() => here.status()?.phase).toBe('disconnected');
    here.next.account = { email: 'other@example.com', refreshToken: 'other' };
    const second = here.service.act({ kind: 'connect', mode: 'everything' });
    open();
    here.gate.wait = null;
    await Promise.all([first, stopped, second]);
    await here.service.act({ kind: 'sync-now' });
    expect(here.status()).toMatchObject({ phase: 'synced', email: 'other@example.com' });
    // The other account's Drive has the list: nothing was read as deleted from it.
    expect(here.inDrive('other')).toEqual({ Groceries: LIST('Oat milk') });
    expect(here.trashed).toEqual([]);
    expect((await here.accounts.list()).map((each) => each.email)).toEqual([
      'other@example.com',
      'you@example.com',
    ]);
  });

  it('signed in again from another place in Flint: the new sign-in is used, all else stays', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    await here.service.act({ kind: 'start', id: 'groc' });
    expect(
      await here.service.signedInAgain({ email: 'YOU@example.com', refreshToken: 'you-2' }),
    ).toBe(true);
    expect((await here.store.readAccount())?.refreshToken).toBe('you-2');
    expect(here.status()).toMatchObject({ mode: 'chosen', synced: ['groc'] });
    expect(
      await here.service.signedInAgain({ email: 'other@example.com', refreshToken: 'other' }),
    ).toBe(false);
  });

  it('signed in again before a sync noticed it had to: what syncs, and what was synced, stay', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    await here.service.act({ kind: 'start', id: 'groc' });
    expect(here.status()?.problem).toBeNull();
    here.next.account = { email: 'you@example.com', refreshToken: 'you-3' };
    await here.service.act({ kind: 'connect' });
    expect(here.status()).toMatchObject({ phase: 'synced', mode: 'chosen', synced: ['groc'] });
    expect((await here.store.readAccount())?.refreshToken).toBe('you-3');
    expect(here.trashed).toEqual([]);
  });

  it('signed out, then signed in with another account: nothing of the first Drive is carried over', async () => {
    const here = await pc();
    here.lists.set('priv', { name: 'Private', text: LIST('Mine').replace('groc', 'priv') });
    await here.service.act({ kind: 'connect', mode: 'everything' });
    // Never to the other Drive either.
    await here.service.act({ kind: 'stop', id: 'priv', everywhere: false });
    here.gate.fail = new DriveError('auth');
    await here.service.act({ kind: 'sync-now' });
    expect(here.status()?.problem?.kind).toBe('auth');
    here.gate.fail = null;
    here.next.account = { email: 'other@example.com', refreshToken: 'other' };
    await here.service.act({ kind: 'connect' });
    // What syncs is still what was chosen; the list goes to the other Drive, never to Trash.
    expect(here.status()).toMatchObject({ phase: 'synced', mode: 'everything', problem: null });
    expect(here.inDrive('other')).toEqual({ Groceries: LIST('Oat milk') });
    expect(here.trashed).toEqual([]);
    // The first account is still connected (signed out): a space may live with it.
    expect((await here.accounts.list()).map((each) => each.email)).toEqual([
      'other@example.com',
      'you@example.com',
    ]);
  });

  /** A sync that waits for Drive until `open` is called. */
  const busy = async (here: Awaited<ReturnType<typeof pc>>, mode: 'everything' | 'chosen') => {
    let open: () => void = () => undefined;
    here.gate.wait = new Promise((resolve) => (open = resolve));
    const run = here.service.act({ kind: 'connect', mode });
    await expect.poll(() => here.status()?.phase).toBe('syncing');
    return { open: () => (open(), (here.gate.wait = null)), run };
  };

  it('Disconnect during a sync is done at once: closing Flint before that sync ends changes nothing', async () => {
    const here = await pc();
    const { open, run } = await busy(here, 'everything');
    expect(await here.service.disconnect('you@example.com')).toBe(true);
    // As the next start would find it, with that sync still waiting for Drive.
    expect(await here.files('.')).toEqual([]);
    open();
    await run;
    // And it writes nothing any more once Drive answers.
    expect(await here.files('.')).toEqual([]);
    expect(here.inDrive('you')).toEqual({});
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null });
  });

  it('a request already sent when it was stopped lands before the next start, never after it', async () => {
    const here = await pc();
    let land: () => void = () => undefined;
    here.gate.create = new Promise((resolve) => (land = resolve));
    const run = here.service.act({ kind: 'connect', mode: 'everything' });
    await expect.poll(() => here.gate.create === null).toBe(true);
    await here.service.act({ kind: 'stop-syncing' });
    const edited = `${LIST('Oat milk')}- [ ] Bread [id:: bbbbbb]\n`;
    here.lists.set('groc', { name: 'Groceries', text: edited });
    const again = here.service.act({
      kind: 'connect',
      account: 'you@example.com',
      mode: 'everything',
    });
    // Many times the disk work a run does before its first upload: it would have sent its own by
    // now, if it didn't wait for the one still open.
    await expect.poll(() => here.status()?.phase).toBe('syncing');
    for (let turn = 0; turn < 12; turn++)
      await here.store.writeAccount(here.next.account as Account);
    expect(here.filesInDrive('you')).not.toContain('Groceries');
    land();
    await Promise.all([run, again]);
    await here.service.act({ kind: 'sync-now' });
    await here.service.act({ kind: 'sync-now' });
    // The edit made after Stop stays, here and in Drive, and the list is there once.
    expect(here.lists.get('groc')?.text).toBe(edited);
    expect([...here.lists.keys()]).toEqual(['groc']);
    expect(here.inDrive('you')).toEqual({ Groceries: edited });
    expect(here.filesInDrive('you').filter((name) => name === 'Groceries')).toHaveLength(1);
  });

  it('only the sign-in’s own file decides whether Disconnect worked', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    here.store.forgetBases = () => Promise.reject(new Error('EBUSY'));
    expect(await here.service.disconnect('you@example.com')).toBe(true);
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null });
    expect(await here.store.readAccount()).toBeNull();
  });

  it('stopped, then the same account signed in elsewhere in Flint, or another started: the last one asked holds', async () => {
    const here = await pc();
    const { open, run } = await busy(here, 'everything');
    const done = [
      here.service.act({ kind: 'stop-syncing' }),
      here.service.act({ kind: 'connect', account: 'you@example.com', mode: 'everything' }),
      here.service.disconnect('you@example.com'),
    ];
    open();
    await Promise.all([run, ...done]);
    // Disconnected last: gone, and not syncing.
    expect(await here.accounts.list()).toEqual([]);
    expect(here.status()?.phase).toBe('disconnected');
    // Signed in again after a Disconnect that was still under way: stored, not skipped.
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    const gone = here.service.disconnect('you@example.com');
    const signed = { email: 'you@example.com', refreshToken: 'you-4' };
    const taken = await here.service.signedInAgain(signed);
    await gone;
    if (!taken) await here.accounts.add(signed);
    expect((await here.accounts.list()).map((each) => each.refreshToken)).toEqual(['you-4']);
  });

  it('Stop and Disconnect give up a sign-in open in the browser; its late answer changes nothing', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    let answer: () => void = () => undefined;
    here.next.answer = new Promise((resolve) => (answer = resolve));
    const again = here.service.act({ kind: 'connect' });
    await expect.poll(() => here.status()?.phase).toBe('signing-in');
    // A sync meanwhile doesn't hide that the browser waits.
    await here.service.act({ kind: 'sync-now' });
    expect(here.status()?.phase).toBe('signing-in');
    await here.service.act({ kind: 'stop-syncing' });
    expect(here.next.cancelled).toBe(1);
    expect(here.status()?.phase).toBe('disconnected');
    answer();
    await again;
    expect(here.status()?.phase).toBe('disconnected');
    // Starting works at once.
    here.next.answer = null;
    await here.service.act({ kind: 'connect', account: 'you@example.com', mode: 'everything' });
    expect(here.status()?.phase).toBe('synced');
  });

  it('a sign-in given up before What should sync? was answered: still asked, never "on" with nothing', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect' });
    expect(here.status()?.phase).toBe('setup');
    here.next.account = Object.assign(new Error('cancelled'), { name: 'SignInCancelled' });
    await here.service.act({ kind: 'connect' });
    expect(here.status()).toMatchObject({ phase: 'setup', connectError: null });
  });

  it('a sign-in that can’t be stored: said, and everything goes on as it was', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    const real = here.store.writeAccount.bind(here.store);
    here.store.writeAccount = () => Promise.reject(new Error('ENOSPC'));
    here.next.account = { email: 'you@example.com', refreshToken: 'you-5' };
    await here.service.act({ kind: 'connect' });
    here.store.writeAccount = real;
    expect(here.status()).toMatchObject({
      phase: 'synced',
      email: 'you@example.com',
      mode: 'everything',
      connectError: 'Flint couldn’t save it on this PC',
    });
    // Disconnect goes by what is stored.
    expect(await here.service.disconnect('you@example.com')).toBe(true);
    expect(await here.files('.')).toEqual([]);
  });

  it('a sign-in file Windows won’t delete: Disconnect says so, and it stays connected', async () => {
    const here = await pc();
    await here.service.act({ kind: 'connect', mode: 'everything' });
    const real = here.store.forget.bind(here.store);
    here.store.forget = () => Promise.reject(new Error('EBUSY'));
    await expect(here.service.disconnect('you@example.com')).rejects.toThrow('EBUSY');
    here.store.forget = real;
    expect(here.status()).toMatchObject({ email: 'you@example.com', mode: 'everything' });
    await here.service.act({ kind: 'sync-now' });
    expect(here.status()?.phase).toBe('synced');
    expect(here.trashed).toEqual([]);
  });

  /** A cipher whose next encryption, or decryption, waits until `open` is called. */
  const slow = (which: 'encrypt' | 'decrypt') => {
    let open: () => void = () => undefined;
    let wait: Promise<void> | null = null;
    let begun = false;
    const held = async (): Promise<void> => {
      const mine = wait;
      wait = null;
      if (mine) begun = true;
      await mine;
    };
    return {
      hold: () => void (wait = new Promise((resolve) => (open = resolve))),
      open: () => open(),
      begun: () => begun,
      cipher: {
        encrypt: async (text) => {
          if (which === 'encrypt') await held();
          return plain.encrypt(text);
        },
        decrypt: async (data) => {
          if (which === 'decrypt') await held();
          return plain.decrypt(data);
        },
      } satisfies Cipher,
    };
  };

  /** The stored sign-ins (a run cut off by Disconnect may leave its state, which nothing uses). */
  const signIns = async (here: Awaited<ReturnType<typeof pc>>): Promise<string[]> =>
    (await here.files('.')).filter((name) => name.endsWith('.bin'));

  it('a sign-in still being encrypted when Disconnect is pressed never comes back; quitting waits for both', async () => {
    const { cipher, hold, open, begun } = slow('encrypt');
    const here = await pc(cipher);
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    hold();
    const again = here.service.signedInAgain({ email: 'you@example.com', refreshToken: 'you-2' });
    await expect.poll(begun).toBe(true);
    const gone = here.service.disconnect('you@example.com');
    let settled = false;
    const quit = here.service.accountsSettled().then(() => (settled = true));
    // Many times the disk work a Disconnect does.
    for (let turn = 0; turn < 12; turn++) await here.store.writeState(await here.store.readState());
    expect(settled).toBe(false);
    open();
    await quit;
    expect(await signIns(here)).toEqual([]);
    expect(await Promise.all([again, gone])).toEqual([true, true]);
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null });
  });

  it('a newer sign-in never loses to an older one still being encrypted', async () => {
    const { cipher, hold, open, begun } = slow('encrypt');
    const here = await pc(cipher);
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    hold();
    const older = here.service.signedInAgain({ email: 'you@example.com', refreshToken: 'you-2' });
    await expect.poll(begun).toBe(true);
    const newer = here.service.signedInAgain({ email: 'you@example.com', refreshToken: 'you-3' });
    open();
    await Promise.all([older, newer]);
    expect((await here.store.readAccount())?.refreshToken).toBe('you-3');
  });

  it('disconnected while Flint still reads the stored sign-in at the start: it isn’t used', async () => {
    const before = await pc();
    await before.service.act({ kind: 'connect', mode: 'everything' });
    await before.service.close();
    const { cipher, hold, open, begun } = slow('decrypt');
    const here = await pc(cipher, false);
    hold();
    const start = here.service.start();
    await expect.poll(begun).toBe(true);
    const gone = here.service.disconnect('you@example.com');
    // Without waiting for its turn, Disconnect would be done during this.
    let done = false;
    void gone.then(() => (done = true));
    for (let turn = 0; turn < 300 && !done; turn++) await before.accounts.list();
    open();
    await start;
    expect(await gone).toBe(true);
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null });
    expect(here.service.networkAllowed()).toBe(false);
    expect(await signIns(here)).toEqual([]);
  });

  it('a stored sign-in that can’t be decrypted: not connected, and nothing is deleted', async () => {
    const before = await pc();
    await before.service.act({ kind: 'connect', mode: 'everything' });
    await before.service.close();
    const files = await before.files('.');
    const stored = await readFile(join(root, 'sync', 'account.bin'), 'utf8');
    const here = await pc({ ...plain, decrypt: () => Promise.reject(new Error('locked')) });
    expect(here.status()).toMatchObject({ phase: 'disconnected', email: null, connectError: null });
    expect(await here.service.disconnect('you@example.com')).toBe(false);
    expect(await here.files('.')).toEqual(files);
    expect(await readFile(join(root, 'sync', 'account.bin'), 'utf8')).toBe(stored);
    // Readable again at the next start: connected, with what syncs as it was.
    expect((await pc()).status()).toMatchObject({ email: 'you@example.com', mode: 'everything' });
  });

  it('a sign-in that can’t be encrypted: said, and the stored one stays', async () => {
    let fails = false;
    const here = await pc({
      ...plain,
      encrypt: (text) => (fails ? Promise.reject(new Error('no key')) : plain.encrypt(text)),
    });
    await here.service.act({ kind: 'connect', mode: 'everything' });
    fails = true;
    here.next.account = { email: 'you@example.com', refreshToken: 'you-6' };
    await here.service.act({ kind: 'connect' });
    expect(here.status()).toMatchObject({
      phase: 'synced',
      connectError: 'Flint couldn’t save it on this PC',
    });
    expect((await here.store.readAccount())?.refreshToken).toBe('you');
  });

  it('a failed sign-in says why and leaves everything as it was', async () => {
    const here = await pc();
    here.next.account = new Error('Sign-in timed out');
    await here.service.act({ kind: 'connect' });
    expect(here.status()).toMatchObject({
      phase: 'disconnected',
      connectError: 'the sign-in wasn’t finished within 10 minutes',
    });
    expect(signInProblem(new Error('Google Drive access was declined'))).toBe(
      'access was declined in the browser',
    );
    // Also what Microsoft answers once an administrator was asked to approve Flint (D-222).
    expect(signInProblem(new Error('OneDrive access was declined'))).toBe(
      'access wasn’t given in the browser',
    );
    expect(signInProblem(new NeedsAdmin())).toBe('your organisation has to approve Flint first');
    expect(signInProblem(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(
      'you seem to be offline',
    );
    expect(signInProblem('anything else')).toBe('the sign-in didn’t finish');
  });
});
