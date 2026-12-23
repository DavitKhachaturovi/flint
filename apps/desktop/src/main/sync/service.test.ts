/**
 * SYNC-01, SPACE-10 (mockup 19): starting your own lists' sync with a connected account, stopping it
 * and keeping the account, disconnecting, signing in again; on real sync files with the fake Drive.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DriveError, FakeDrive, type LocalSide } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SyncStatusView } from '../../shared/sync.js';
import { AccountStore } from '../spaces/accounts.js';
import { testConnection } from './connection.js';
import { signInProblem } from './oauth.js';
import { SyncService, type SyncConnection } from './service.js';
import { SyncStore, type Account } from './store.js';

const cipher = {
  encrypt: (text: string) => Buffer.from(text, 'utf8'),
  decrypt: (data: Buffer) => data.toString('utf8'),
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
  await rm(root, { recursive: true, force: true });
});

/** This PC: its lists in memory, sync's files on disk, a Drive for each account. */
async function pc() {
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
  const next = { account: { email: 'you@example.com', refreshToken: 'you' } as Account | Error };
  const gate = { wait: null as Promise<void> | null, fail: null as Error | null };
  const signIns: string[] = [];
  const connection: SyncConnection = {
    ...testConnection(new FakeDrive(), () => undefined),
    signIn: () => {
      signIns.push('browser');
      const { account } = next;
      return {
        result: account instanceof Error ? Promise.reject(account) : Promise.resolve(account),
        cancel: () => undefined,
      };
    },
    drive: (token) => {
      const real = driveOf(token.replace(/-\d+$/, '')).as();
      return {
        ...real,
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
  await service.start();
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
    expect(here.service.syncsWith('You@example.com')).toBe(true);
    await here.service.disconnect();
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
    await here.service.act({ kind: 'connect', mode: 'chosen' });
    await here.service.act({ kind: 'start', id: 'groc' });
    here.gate.fail = new DriveError('auth');
    await here.service.act({ kind: 'sync-now' });
    expect(here.status()?.problem?.kind).toBe('auth');
    here.gate.fail = null;
    here.next.account = { email: 'other@example.com', refreshToken: 'other' };
    await here.service.act({ kind: 'connect' });
    // What syncs is still what was chosen; the list goes to the other Drive, never to Trash.
    expect(here.status()).toMatchObject({ phase: 'synced', mode: 'chosen', problem: null });
    expect(here.inDrive('other')).toEqual({ Groceries: LIST('Oat milk') });
    expect(here.trashed).toEqual([]);
    // The first account is still connected (signed out): a space may live with it.
    expect((await here.accounts.list()).map((each) => each.email)).toEqual([
      'other@example.com',
      'you@example.com',
    ]);
  });

  it('a failed sign-in says why and leaves everything as it was', async () => {
    const here = await pc();
    here.next.account = new Error('Sign-in timed out');
    await here.service.act({ kind: 'connect' });
    expect(here.status()).toMatchObject({
      phase: 'disconnected',
      connectError: 'the sign-in wasn’t finished within 2 minutes',
    });
    expect(signInProblem(new Error('OneDrive access was declined'))).toBe(
      'access was declined in the browser',
    );
    expect(signInProblem(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(
      'you seem to be offline',
    );
    expect(signInProblem('anything else')).toBe('the sign-in didn’t finish');
  });
});
