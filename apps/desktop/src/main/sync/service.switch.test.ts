/**
 * SYNC-01 (D-197): your own lists switched between Google Drive and OneDrive by the running app, on
 * real sync files with a fake Drive of each kind; the other PC paused and going along.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DriveError, FakeDrive, type Drive, type LocalSide } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatusView } from '../../shared/sync.js';
import { AccountStore } from '../spaces/accounts.js';
import { testConnection } from './connection.js';
import { SignInCancelled } from './oauth.js';
import { SyncService, type PlaceConnection } from './service.js';
import { SyncStore, type Account, type Cipher } from './store.js';

// Real files, flushed to disk each time (a ceiling only; nothing here waits for a time, D-156).
vi.setConfig({ testTimeout: 30_000 });

const plain: Cipher = {
  encrypt: (text) => Promise.resolve(Buffer.from(text, 'utf8')),
  decrypt: (data) => Promise.resolve(data.toString('utf8')),
};
const NOTE = '---\nflint: 1\nid: n1\nmode: note\n---\none\n\ntwo\n\nthree\n';
const GOOGLE: Account = { email: 'you@example.com', refreshToken: 'g' };
const MICROSOFT: Account = {
  email: 'you@example.com',
  refreshToken: 'm',
  provider: 'microsoft',
  access: 'own',
};

const clock = { now: Date.UTC(2026, 2, 10, 9, 0) };
/** The only sign-in OneDrive takes now; null: any. */
const valid = { token: null as string | null };
let root: string;
let google: FakeDrive;
let onedrive: FakeDrive;
let services: SyncService[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flint-switch-'));
  google = new FakeDrive();
  onedrive = FakeDrive.oneDrive();
  clock.now = Date.UTC(2026, 2, 10, 9, 0);
  valid.token = null;
});
afterEach(async () => {
  for (const each of services) await each.close();
  services = [];
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

/** A PC: its lists in memory, sync's files on disk. The same name again is Flint started again. */
const listsOf = new Map<string, Map<string, { name: string; text: string }>>();
beforeEach(() => listsOf.clear());

async function pc(
  device: string,
  first: Record<string, string> = {},
  /** Before a request to OneDrive; how a list is read here; whether to wait until it has started. */
  how: {
    readonly before?: (what: string) => Promise<void>;
    readonly read?: (real: () => string | null) => Promise<string | null>;
    readonly lookMs?: number;
    readonly started?: boolean;
  } = {},
) {
  const lists =
    listsOf.get(device) ??
    new Map(Object.entries(first).map(([id, text]) => [id, { name: `List ${id}`, text }]));
  listsOf.set(device, lists);
  const local = {
    device,
    now: () => clock.now,
    items: () =>
      Promise.resolve(
        [...lists].map(([listId, { name }]) => ({ listId, name, group: null, skip: false })),
      ),
    read: (id) => {
      const real = (): string | null => lists.get(id)?.text ?? null;
      return how.read?.(real) ?? Promise.resolve(real());
    },
    write: (id, text, name) => {
      lists.set(id, { name: lists.get(id)?.name ?? name, text });
      return Promise.resolve(lists.get(id)?.name ?? name);
    },
    rename: (_id, name) => Promise.resolve(name),
    trashList: (id) => Promise.resolve(void lists.delete(id)),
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
  /** Who signs in with Microsoft, and what stands in the way of a request to OneDrive. */
  const next = {
    account: MICROSOFT as Account | Error,
    before: how.before ?? null,
    /** Lists begun to be copied there (they go side by side, D-199): from the second on it is half-way. */
    lists: 0,
  };
  const watched = (drive: FakeDrive): Drive => {
    const real = drive.as();
    return new Proxy(real, {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key);
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]): Promise<unknown> => {
          if (drive === onedrive) {
            if (key === 'create' && args[1] === 'list') next.lists++;
            await next.before?.(String(key));
          }
          return Reflect.apply(value, of, args) as Promise<unknown>;
        };
      },
    });
  };
  const asked: string[] = [];
  const opened: string[] = [];
  const place = (
    provider: 'google' | 'microsoft',
    who: () => Account | Error,
  ): PlaceConnection => ({
    available: true,
    signIn: (hint) => {
      asked.push(`${provider}${hint === undefined ? '' : ` ${hint}`}`);
      const account = who();
      return {
        result: account instanceof Error ? Promise.reject(account) : Promise.resolve(account),
        cancel: () => undefined,
      };
    },
    drive: (account) => {
      const drive = watched(provider === 'google' ? google : onedrive);
      if (provider === 'google') return drive;
      return new Proxy(drive, {
        get: (of, key) => {
          const value: unknown = Reflect.get(of, key);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]): unknown =>
            valid.token !== null && account.refreshToken !== valid.token
              ? Promise.reject(new DriveError('auth'))
              : (Reflect.apply(value, of, args) as unknown);
        },
      });
    },
    open: (url) => void opened.push(url),
    folderUrl: (id) => `https://${provider}.example/${id}`,
    fileUrl: (id) => `https://${provider}.example/${id}`,
    trashUrl: '',
  });
  const store = new SyncStore(join(root, device, 'sync'), plain);
  const accounts = new AccountStore(join(root, device, 'accounts'), plain, () =>
    store.readAccount(),
  );
  const seen: SyncStatusView[] = [];
  const service = new SyncService({
    store,
    connection: {
      ...testConnection(google, () => undefined),
      ...place('google', () => GOOGLE),
    },
    microsoft: place('microsoft', () => next.account),
    local,
    accounts: {
      get: (key) => accounts.get(key),
      keep: (account) => accounts.keep(account),
      remove: (key) => accounts.remove(key),
    },
    folderName: 'Flint',
    app: { name: 'Flint', version: '1.11.0' },
    ...(how.lookMs !== undefined && { lookMs: how.lookMs }),
    items: () =>
      Promise.resolve(
        [...lists].map(([id, { name }]) => ({ id, name, mode: 'note' as const, group: null })),
      ),
    groups: () => Promise.resolve([]),
    log: () => undefined,
    onStatus: (view) => void seen.push(view),
  });
  services.push(service);
  const started = service.start();
  if (how.started !== false) await started;
  return {
    service,
    started,
    accounts,
    store,
    lists,
    next,
    asked,
    opened,
    seen,
    text: () => lists.get('n1')?.text ?? '',
    edit: (from: string, to: string) => {
      const list = lists.get('n1');
      if (list) list.text = list.text.replace(from, to);
    },
    files: async () =>
      (await readdir(join(root, device), { recursive: true }).catch(() => []))
        .filter((name) => /account|\.bin$/.test(name) && !/tmp|accounts$/.test(name))
        .map((name) => name.replaceAll('\\', '/'))
        .sort(),
  };
}

/** Synced twice: a run already under way may have started before what the test just did. */
const synced = async (...pcs: { service: SyncService }[]): Promise<void> => {
  for (let round = 0; round < 3; round++)
    for (const each of pcs) {
      await each.service.request();
      // One queued behind it may still be under way.
      await vi.waitFor(() => expect(each.service.status().phase).not.toBe('syncing'), 20_000);
    }
};

async function two() {
  const a = await pc('DESKTOP', { n1: NOTE, n2: NOTE.replace('id: n1', 'id: n2') });
  await a.service.act({ kind: 'connect', mode: 'everything' });
  const b = await pc('LAPTOP');
  await b.service.act({ kind: 'connect', mode: 'everything' });
  await synced(a, b);
  expect(b.text()).toBe(NOTE);
  return { a, b };
}

const until = (is: () => boolean): Promise<void> =>
  vi.waitFor(() => expect(is()).toBe(true), 20_000);

describe('switching to the other place', () => {
  it('says that it moves from the first moment after the sign-in (D-222)', async () => {
    const { a } = await two();
    a.seen.length = 0;
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(a);
    const phases = a.seen.map((view) => view.phase);
    const signed = phases.lastIndexOf('signing-in');
    const first = phases.indexOf('moving');
    expect(signed).toBeGreaterThanOrEqual(0);
    expect(first).toBeGreaterThan(signed);
    // Not "Syncing…" while this PC's changes are settled and the new place is looked at.
    expect(phases.slice(signed, first)).not.toContain('syncing');
    expect(a.seen[first]?.moving).toMatchObject({ to: 'microsoft', total: 0, settled: false });
  });

  it('cancelled in that first moment: nothing changes (D-222)', async () => {
    const { a } = await two();
    const switching = a.service.act({ kind: 'switch', to: 'microsoft' });
    await until(() => a.service.status().moving !== null);
    await a.service.act({ kind: 'cancel-switch' });
    await switching;
    await synced(a);
    expect(a.service.status()).toMatchObject({
      phase: 'synced',
      provider: 'google',
      moving: null,
      switchError: null,
    });
    expect(a.text()).toBe(NOTE);
  });

  it('signs in there, moves everything, and keeps Google connected for its spaces', async () => {
    const { a } = await two();
    a.seen.length = 0;
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(a);
    expect(a.asked).toEqual(['google', 'microsoft']);
    expect(a.service.status()).toMatchObject({
      phase: 'synced',
      provider: 'microsoft',
      email: 'you@example.com',
      moving: null,
      switchError: null,
    });
    const steps = a.seen.filter((view) => view.moving).map((view) => view.moving);
    expect(steps.some((step) => (step?.total ?? 0) > 0 && !step?.settled)).toBe(true);
    expect(onedrive.contents()).toEqual(google.contents());
    // Its sign-in is Microsoft's now; Google's stays among the connected accounts.
    expect(await a.files()).toEqual(['accounts/you%40example%2Ecom.bin', 'sync/account.microsoft']);
    expect(await a.store.readAccount()).toEqual(MICROSOFT);
    expect((await a.accounts.list()).map((each) => each.provider ?? 'google')).toEqual([
      'microsoft',
      'google',
    ]);
    // Google is reached only for as long as something here is with it.
    expect(a.service.networkAllowed()).toBe(false);
    await a.service.act({ kind: 'open-drive' });
    expect(a.opened[0]).toContain('https://microsoft.example/');
  });

  it('the other PC pauses, says where, and goes along', async () => {
    const { a, b } = await two();
    b.edit('three', 'three from B');
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(b);
    expect(b.service.status()).toMatchObject({
      phase: 'moved',
      moved: { provider: 'microsoft', account: 'you@example.com', device: 'DESKTOP' },
    });
    await b.service.act({ kind: 'follow' });
    await synced(b, a);
    expect(b.asked).toEqual(['google', 'microsoft you@example.com']);
    expect(b.service.status()).toMatchObject({
      phase: 'synced',
      provider: 'microsoft',
      moved: null,
    });
    expect(a.text()).toBe(NOTE.replace('three', 'three from B'));
    // And back: the place it left is brought up to date, and this one says so.
    await b.service.act({ kind: 'switch', to: 'google', account: 'you@example.com' });
    expect(b.asked).toHaveLength(2);
    await synced(a);
    expect(a.service.status()).toMatchObject({ phase: 'moved', moved: { provider: 'google' } });
    await a.service.act({ kind: 'follow' });
    await synced(a, b);
    expect(a.asked).toEqual(['google', 'microsoft']);
    expect(await a.files()).toEqual([
      'accounts/microsoft=you%40example%2Ecom.account',
      'sync/account.bin',
    ]);
  });

  it('another account than the one they are in: said, and it stays paused', async () => {
    const { a, b } = await two();
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(b);
    const there = onedrive;
    onedrive = FakeDrive.oneDrive();
    b.next.account = { ...MICROSOFT, email: 'other@example.com' };
    await b.service.act({ kind: 'follow', other: true });
    expect(b.service.status()).toMatchObject({
      phase: 'moved',
      switchError: 'Your lists aren’t in this OneDrive.',
    });
    expect(b.text()).toBe(NOTE);
    onedrive = there;
  });

  it('a sign-in that is given up, or fails: nothing changes, the second is said', async () => {
    const { a } = await two();
    a.next.account = new SignInCancelled();
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status()).toMatchObject({ provider: 'google', switchError: null });
    a.next.account = new Error('Sign-in failed');
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status().switchError).not.toBeNull();
    await synced(a);
    expect(a.service.status()).toMatchObject({ phase: 'synced', provider: 'google' });
    expect(onedrive.names()).toEqual([]);
  });

  it('OneDrive is full: said, nothing changed, and what was copied goes', async () => {
    const { a, b } = await two();
    onedrive.quota = 250;
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status()).toMatchObject({
      phase: 'synced',
      provider: 'google',
      switchError:
        'Your OneDrive is full. Nothing changed: your lists still sync with Google Drive.',
    });
    await synced(a, b);
    expect(b.service.status().phase).toBe('synced');
    expect(onedrive.names()).toEqual([]);
    onedrive.quota = Number.POSITIVE_INFINITY;
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status()).toMatchObject({ provider: 'microsoft', switchError: null });
  });

  it('cancelled while it copies: as it was, and it syncs on', async () => {
    const { a, b } = await two();
    a.next.before = async (what) => {
      if (what === 'create' && a.next.lists === 2) await a.service.act({ kind: 'cancel-switch' });
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    a.next.before = null;
    expect(a.service.status()).toMatchObject({
      phase: 'synced',
      provider: 'google',
      switchError: null,
    });
    expect(onedrive.names()).toEqual([]);
    a.edit('one', 'one more');
    await synced(a, b);
    expect(b.text()).toContain('one more');
  });

  it('offline half-way: it waits, says why, and goes on when OneDrive is back', async () => {
    const { a } = await two();
    let down = true;
    a.next.before = (what) =>
      down && what === 'create' && a.next.lists >= 2
        ? Promise.reject(new DriveError('offline'))
        : Promise.resolve();
    const switching = a.service.act({ kind: 'switch', to: 'microsoft' });
    await until(() => a.service.status().moving?.waits === 'OneDrive can’t be reached.');
    // A change here meanwhile isn't synced twice, nor lost.
    a.edit('two', 'two later');
    down = false;
    a.service.wake();
    await switching;
    await synced(a);
    expect(a.service.status()).toMatchObject({ phase: 'synced', provider: 'microsoft' });
    expect([...onedrive.contents().values()].join()).toContain('two later');
  });

  for (const settled of [false, true])
    it(`Flint closed ${settled ? 'after' : 'before'} the other PCs know: it goes on at the next start`, async () => {
      const { a, b } = await two();
      const marked = (): boolean =>
        google.contents('meta').get('compat.json')?.includes('"moved"') === true;
      let stopped = false;
      a.next.before = async () => {
        if (stopped || marked() !== settled || onedrive.contents().size === 0) return;
        stopped = true;
        void a.service.close();
        await Promise.resolve();
      };
      await a.service.act({ kind: 'switch', to: 'microsoft' }).catch(() => undefined);
      expect(stopped).toBe(true);
      expect((await a.store.readState()).provider).toBe('google');
      const again = await pc('DESKTOP');
      await until(() => again.service.status().provider === 'microsoft');
      await synced(again, b);
      expect(b.service.status().phase).toBe('moved');
      await b.service.act({ kind: 'follow' });
      await synced(b, again);
      expect(again.asked).toEqual([]);
      expect(b.text()).toBe(NOTE);
      expect([...onedrive.contents().keys()].sort()).toEqual(['List n1', 'List n2']);
    });

  it('disconnecting the account they are in now ends their sync here, and forgets both files', async () => {
    const { a } = await two();
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(await a.service.disconnect('you@example.com')).toBe(false);
    expect(await a.service.disconnect('microsoft:You@example.com')).toBe(true);
    expect(a.service.status().phase).toBe('disconnected');
    expect(await a.files()).toEqual(['accounts/you%40example%2Ecom.bin']);
    expect(a.text()).toBe(NOTE);
  });

  it('Microsoft’s renewed sign-in is kept where this PC reads it, and never comes back', async () => {
    const { a } = await two();
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(await a.service.renewed({ ...MICROSOFT, refreshToken: 'm2' })).toBe(true);
    expect((await a.store.readAccount())?.refreshToken).toBe('m2');
    expect(await a.service.renewed({ ...MICROSOFT, email: 'other@example.com' })).toBe(false);
    const late = a.service.renewed({ ...MICROSOFT, refreshToken: 'm3' });
    await a.service.disconnect('microsoft:you@example.com');
    await late;
    expect(await a.files()).toEqual(['accounts/you%40example%2Ecom.bin']);
  });

  it('starting with OneDrive from the beginning', async () => {
    const a = await pc('DESKTOP', { n1: NOTE });
    await a.service.act({ kind: 'connect', provider: 'microsoft', mode: 'everything' });
    await synced(a);
    expect(a.asked).toEqual(['microsoft']);
    expect(a.service.status()).toMatchObject({ phase: 'synced', provider: 'microsoft' });
    expect(onedrive.contents().size).toBe(1);
    const again = await pc('DESKTOP');
    await synced(again);
    expect(again.service.status()).toMatchObject({ phase: 'synced', provider: 'microsoft' });
  });
});

const reaches = async (is: () => boolean, ms = 6_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (is()) return true;
    await new Promise((done) => setTimeout(done, 20));
  }
  return is();
};

describe('a switch and what comes in between (its review, D-197)', () => {
  it('cancelled while OneDrive can’t be reached: it syncs on with Google', async () => {
    const { a, b } = await two();
    a.next.before = () => Promise.reject(new DriveError('offline'));
    const switching = a.service.act({ kind: 'switch', to: 'microsoft' });
    await until(() => a.service.status().moving?.waits === 'OneDrive can’t be reached.');
    await a.service.act({ kind: 'cancel-switch' });
    a.edit('one', 'one after Cancel');
    const over = await reaches(() => a.service.status().moving === null);
    await a.service.act({ kind: 'sync-now' });
    await synced(b);
    void switching;
    expect(over).toBe(true);
  });

  /** DESKTOP, closed right after it had written a list, before it could note that. */
  const closedWhileWriting = async (moving: object | null = null) => {
    const { a } = await two();
    await a.accounts.keep(MICROSOFT);
    await a.service.close();
    const [name, before] = ['List n1', NOTE.replace('one', 'older')];
    const landing = {
      listId: 'n1',
      name,
      before,
      text: NOTE,
      theirs: NOTE,
      item: null,
      base: null,
    };
    const state = { ...(await a.store.readState()), landing: [landing] };
    await a.store.writeState(moving ? { ...state, moving: moving as typeof state.moving } : state);
    return a.store;
  };

  it('started with a cancelled move to clear away: it looks at its lists before it asks OneDrive (D-202)', async () => {
    const to = { provider: 'microsoft', account: 'you@example.com' };
    const { id: folderId } = onedrive.folder(null, 'Flint');
    const moving = { id: 'm1', to, folderId, mine: true, copied: {}, marked: false, dropped: true };
    const store = await closedWhileWriting(moving);
    let asked = false;
    const noted: (boolean | undefined)[] = [];
    const before = async (): Promise<void> => {
      if (!asked) noted.push((await store.readState()).landing[0]?.written);
      asked = true;
    };
    const again = await pc('DESKTOP', {}, { before });
    await until(() => asked);
    await synced(again);
    expect(noted).toEqual([true]);
  });

  it('a change elsewhere while it still looks at its lists: no sync until it has (D-202)', async () => {
    const store = await closedWhileWriting();
    let reads = 0;
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const read = async (real: () => string | null): Promise<string | null> => {
      if (++reads === 1) await gate;
      return real();
    };
    const again = await pc('DESKTOP', {}, { read, started: false });
    await until(() => reads === 1);
    // Said already, not "not connected".
    expect(again.service.status().phase).toBe('synced');
    const asked = again.service.request();
    again.service.remoteChanged();
    // (Longer than a whole sync takes here: the other PC does one meanwhile.)
    const other = await pc('TABLET');
    await other.service.act({ kind: 'connect', mode: 'everything' });
    await synced(other);
    expect(reads).toBe(1);
    expect(again.seen.map(({ phase }) => phase)).not.toContain('syncing');
    release();
    await Promise.all([again.started, asked]);
    await synced(again);
    expect(again.seen.map(({ phase }) => phase)).toContain('syncing');
    expect((await store.readState()).landing).toEqual([]);
    expect(again.text()).toBe(NOTE);
  });

  it('a list that can’t be read for a long time holds up neither the start nor disconnecting (D-202)', async () => {
    const store = await closedWhileWriting();
    let reads = 0;
    let late: (text: string | null) => void = () => undefined;
    const read = (real: () => string | null): Promise<string | null> =>
      ++reads === 1 ? new Promise((done) => (late = done)) : Promise.resolve(real());
    const again = await pc('DESKTOP', {}, { read, lookMs: 20 });
    await synced(again);
    expect((await store.readState()).landing).toEqual([]);
    // Its answer comes after all: what it says is of no use any more.
    late(NOTE);
    await synced(again);
    expect((await store.readState()).landing).toEqual([]);
    expect(again.text()).toBe(NOTE);
    await again.service.act({ kind: 'stop-syncing' });
    expect(again.service.status().phase).toBe('disconnected');
  });

  it('the account signed in again (Add account) while a move waits: sync goes on', async () => {
    const { a, b } = await two();
    let down = true;
    a.next.before = () => (down ? Promise.reject(new DriveError('offline')) : Promise.resolve());
    const switching = a.service.act({ kind: 'switch', to: 'microsoft' });
    await until(() => a.service.status().moving?.waits === 'OneDrive can’t be reached.');
    expect(await a.service.signedInAgain({ ...GOOGLE, refreshToken: 'g2' })).toBe(true);
    down = false;
    a.service.wake();
    await switching;
    a.edit('one', 'one later');
    await a.service.request();
    await reaches(
      () => a.service.status().phase === 'synced' && a.service.status().provider === 'microsoft',
    );
    await synced(b);
    expect(a.service.status().phase).toBe('synced');
  });

  it('state.json can’t be written as this PC arrives: sync goes on', async () => {
    const { a } = await two();
    const real = a.store.writeState.bind(a.store);
    a.store.writeState = (state) =>
      state.provider === 'microsoft' ? Promise.reject(new Error('ENOSPC')) : real(state);
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    a.store.writeState = real;
    await a.service.request();
    await reaches(() => a.service.status().phase === 'synced', 3_000);
    expect(a.service.status().phase).toBe('synced');
  });

  it('the account disconnected while the lists are copied to it: it doesn’t come back', async () => {
    const { a } = await two();
    a.next.before = async (what) => {
      if (what !== 'create' || a.next.lists !== 2) return;
      a.next.before = null;
      // `mainRemoveAccount`: not the one your own lists sync with, so its file goes.
      if (!(await a.service.disconnect('microsoft:you@example.com')))
        await a.accounts.remove('microsoft:you@example.com');
      expect(await a.accounts.get('microsoft:you@example.com')).toBeNull();
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(await a.accounts.get('microsoft:you@example.com')).toBeNull();
  });

  it('Microsoft renews the sign-in during the move: the new one is kept', async () => {
    const { a } = await two();
    a.next.before = async (what) => {
      if (what !== 'create' || a.next.lists !== 2) return;
      a.next.before = null;
      const renewed = { ...MICROSOFT, refreshToken: 'm2' };
      expect((await a.service.renewed(renewed)) || (await a.accounts.renew(renewed))).toBe(true);
      expect((await a.accounts.get('microsoft:you@example.com'))?.refreshToken).toBe('m2');
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect((await a.store.readAccount())?.refreshToken).toBe('m2');
  });

  it('Google Drive is full: switching to OneDrive is the way out', async () => {
    const { a } = await two();
    google.quota = 1200;
    a.edit('one', 'one and much more');
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status().provider).toBe('microsoft');
  }, 60_000);

  it('Flint closed between any two files written on arriving: it goes on, and nothing is lost', async () => {
    const bad: string[] = [];
    for (let at = 1; at <= 6; at++) {
      listsOf.clear();
      google = new FakeDrive();
      onedrive = FakeDrive.oneDrive();
      await rm(root, { recursive: true, force: true, maxRetries: 10 });
      const { a, b } = await two();
      b.edit('three', 'three from B');
      await a.service.act({ kind: 'switch', to: 'microsoft' });
      await synced(b);
      // B arrives; from its `at`th write on (the state's with the new place, the accounts) nothing lands.
      let writes = 0;
      let armed = false;
      const guard = (of: object, names: readonly string[]): void => {
        for (const name of names) {
          const real = (Reflect.get(of, name) as (...args: unknown[]) => Promise<unknown>).bind(of);
          Reflect.set(of, name, (...args: unknown[]) => {
            if (name === 'writeAccount' || name === 'keep')
              armed ||= b.service.status().phase === 'moving';
            return armed && ++writes >= at ? Promise.reject(new Error('closed')) : real(...args);
          });
        }
      };
      guard(b.store, ['writeAccount', 'writeState', 'dropAccount']);
      guard(b.accounts, ['keep', 'remove']);
      await b.service.act({ kind: 'follow' }).catch(() => undefined);
      await b.service.close();
      const again = await pc('LAPTOP');
      await synced(again);
      if (again.service.status().phase === 'moved') await again.service.act({ kind: 'follow' });
      await synced(again, a);
      const { phase, provider } = again.service.status();
      if (
        phase !== 'synced' ||
        provider !== 'microsoft' ||
        a.text() !== NOTE.replace('three', 'three from B')
      )
        bad.push(`${at}: ${phase} ${provider} ${(await again.files()).join(' ')}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);
});

const marked = (): boolean =>
  google.contents('meta').get('compat.json')?.includes('"moved"') === true;

describe('a switch another PC, or this one, was stopped in', () => {
  it('the PC that moved them is gone after the mark: the other one gets on, days later', async () => {
    const { a, b } = await two();
    let stopped = false;
    a.next.before = async () => {
      if (stopped || !marked()) return;
      stopped = true;
      void a.service.close();
      await Promise.resolve();
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' }).catch(() => undefined);
    expect(stopped).toBe(true);
    clock.now += 3 * 86_400_000;
    google.clock = onedrive.clock = clock.now;
    await synced(b);
    // All the window offers in this phase: Switch this PC too…, or Stop syncing….
    expect(b.service.status()).toMatchObject({ phase: 'moved' });
    await b.service.act({ kind: 'follow' });
    const follow = b.service.status();
    await b.service.act({ kind: 'stop-syncing' });
    await b.service.act({ kind: 'connect', provider: 'microsoft', mode: 'everything' });
    await synced(b);
    const start = b.service.status();
    await b.service.act({ kind: 'stop-syncing' });
    await b.service.act({ kind: 'connect', provider: 'google', mode: 'everything' });
    await synced(b);
    const back = b.service.status();
    expect([follow.phase, start.phase, back.phase]).toContain('synced');
  }, 60_000);

  it('Google disconnected in the middle of a switch, then started with OneDrive', async () => {
    const { a } = await two();
    a.next.before = async (what) => {
      if (what !== 'create' || a.next.lists !== 2) return;
      a.next.before = null;
      await a.service.disconnect('you@example.com');
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    expect(a.service.status().phase).toBe('disconnected');
    clock.now += 3 * 86_400_000;
    google.clock = onedrive.clock = clock.now;
    await a.service.act({ kind: 'connect', provider: 'microsoft', mode: 'everything' });
    await synced(a);
    const { phase } = a.service.status();
    expect(phase).toBe('synced');
  }, 60_000);

  it('OneDrive asks to sign in again after the mark: doing so is enough', async () => {
    const { a } = await two();
    a.next.before = (what) => {
      if (marked() && what === 'list') valid.token = 'm2';
      return Promise.resolve();
    };
    void a.service.act({ kind: 'switch', to: 'microsoft' });
    try {
      expect(
        await reaches(() => a.service.status().moving?.waits?.includes('sign in') === true),
      ).toBe(true);
      // Sign in again, in its account's row (`connectMicrosoft`).
      const again = { ...MICROSOFT, refreshToken: 'm2' };
      if (!(await a.service.signedInAgain(again))) await a.accounts.add(again);
      for (let time = 0; time < 5 && a.service.status().provider === 'google'; time++) {
        a.service.wake();
        await reaches(() => a.service.status().provider === 'microsoft', 600);
      }
      expect(a.service.status().provider).toBe('microsoft');
    } finally {
      valid.token = null;
    }
  }, 60_000);

  it('the old folder deleted after the switch, a PC still to go along', async () => {
    const { a, b } = await two();
    const old = a.service.status().folderId ?? '';
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(b);
    expect(b.service.status().phase).toBe('moved');
    google.trashFolder(old);
    await synced(b);
    expect(b.service.status().phase).toBe('moved');
    await b.service.act({ kind: 'follow' });
    await synced(b);
    expect(b.service.status().provider).toBe('microsoft');
  }, 60_000);

  it('the PC that moved them is gone: Switch brings it to an end too', async () => {
    const { a, b } = await two();
    let stopped = false;
    a.next.before = async () => {
      if (stopped || !marked()) return;
      stopped = true;
      void a.service.close();
      await Promise.resolve();
    };
    await a.service.act({ kind: 'switch', to: 'microsoft' }).catch(() => undefined);
    clock.now += 3 * 86_400_000;
    google.clock = onedrive.clock = clock.now;
    await synced(b);
    await b.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(b);
    expect(b.service.status()).toMatchObject({ phase: 'synced', provider: 'microsoft' });
  }, 60_000);

  it('the old folder deleted: no new one is made, and what was deleted since stays deleted', async () => {
    const { a, b } = await two();
    const old = a.service.status().folderId ?? '';
    await a.service.act({ kind: 'switch', to: 'microsoft' });
    await synced(b);
    a.lists.delete('n2');
    a.edit('two', 'two, from A');
    await synced(a);
    expect(onedrive.contents().size).toBe(1);
    google.trashFolder(old);
    await synced(b);
    await b.service.act({ kind: 'new-folder' });
    await synced(b);
    expect(b.service.status().phase).toBe('moved');
    await b.service.act({ kind: 'follow' });
    await synced(b, a, b, a);
    expect([...a.lists.keys()]).toEqual(['n1']);
  }, 60_000);
});
