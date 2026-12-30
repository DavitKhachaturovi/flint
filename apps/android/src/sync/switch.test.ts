import { DriveError, FakeDrive, type Drive } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFiles } from '../workspace/memory-files';
import { INBOX, Workspace } from '../workspace/workspace';
import { SyncService, type SyncProvider } from './service';
import { PhoneSide } from './side';
import { SyncStore } from './store';

/** Your own lists from Google Drive to OneDrive and back, and going along (D-197, D-223). */

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const GOOGLE = 'alex@example.com';
const MICROSOFT = 'alex@outlook.example';
const head = (id: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const TRIP = `${head('trp1', 'note')}Mountains\nSea\nCity\n`;

interface Cloud {
  readonly google: FakeDrive;
  readonly microsoft: FakeDrive;
}
const cloud = (): Cloud => ({ google: new FakeDrive(), microsoft: FakeDrive.oneDrive() });

/** What outlives the app on one device: its files, what sync wrote, and Microsoft's sign-in. */
interface Kept {
  readonly files: MemoryFiles;
  readonly sync: MemoryFiles;
  readonly safe: { address: string | null };
}

class Device {
  readonly flint: Workspace;
  readonly sync: SyncService;
  readonly kept: Kept;
  /** Who signs in with Microsoft next; null: the page is closed. */
  microsoft: string | null = MICROSOFT;
  signIns = 0;
  /** Asked before every request to OneDrive; may refuse it. */
  before: (call: string) => void = () => undefined;
  /** On mobile data: what may go (D-224 Q3). */
  may = { run: true, carry: true };
  /** Requests it still makes, to either place, before it is cut off for good. */
  left = Number.POSITIVE_INFINITY;

  private constructor(name: string, { google, microsoft }: Cloud, kept: Kept, flint: Workspace) {
    this.kept = kept;
    this.flint = flint;
    const watched = (drive: Drive, there: boolean): Drive =>
      new Proxy(drive, {
        get: (of, key) => {
          const value: unknown = Reflect.get(of, key);
          if (typeof value !== 'function' || key === 'holds') return value;
          return async (...args: unknown[]): Promise<unknown> => {
            await Promise.resolve();
            if (this.left-- <= 0) throw new DriveError('offline');
            if (there && kept.safe.address === null) throw new DriveError('auth');
            if (there) this.before(String(key));
            return Reflect.apply(value, of, args) as Promise<unknown>;
          };
        },
      });
    this.sync = new SyncService({
      store: new SyncStore(kept.sync),
      local: new PhoneSide({ workspace: flint, device: name, typing: () => false }),
      places: {
        google: { drive: () => watched(google.as(), false), signIn: () => Promise.resolve(GOOGLE) },
        microsoft: {
          drive: () => watched(microsoft.as(), true),
          signIn: () => {
            this.signIns++;
            if (this.microsoft !== null) kept.safe.address = this.microsoft;
            return Promise.resolve(this.microsoft);
          },
          has: (email) => Promise.resolve(kept.safe.address === email),
          keepOnly: (emails) => {
            if (!emails.includes(kept.safe.address ?? '')) kept.safe.address = null;
            return Promise.resolve();
          },
        },
      },
      folderName: 'Flint',
      app: { name: 'Flint for Android', version: '1.3.0' },
      mayRun: () => this.may.run,
      mayCarry: () => this.may.carry,
    });
  }

  static async open(
    name: string,
    drives: Cloud,
    texts: Record<string, string> = {},
    provider: SyncProvider = 'google',
  ): Promise<Device> {
    const kept: Kept = {
      files: new MemoryFiles({ 'Inbox.md': head('inbox'), ...texts }),
      sync: new MemoryFiles(),
      safe: { address: null },
    };
    const device = await Device.again(name, drives, kept);
    await device.sync.connect(provider);
    await device.sync.setMode('everything');
    await device.run();
    return device;
  }

  /** Flint opened again on that device. */
  static async again(name: string, drives: Cloud, kept: Kept): Promise<Device> {
    const flint = await Workspace.open(kept.files, NOW);
    const device = new Device(name, drives, kept, flint);
    await device.sync.load();
    return device;
  }

  async run(): Promise<void> {
    for (let round = 0; round < 3; round++) await this.sync.request();
  }

  get text(): string | undefined {
    return this.kept.files.texts.get('Trip.md');
  }

  get accounts(): unknown {
    return JSON.parse(this.kept.sync.texts.get('account.json') ?? 'null') as unknown;
  }
}

const settle = async (...devices: Device[]): Promise<void> => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => vi.useRealTimers());

describe('one place at a time, on the phone (D-223)', () => {
  it('starts with OneDrive when that is chosen', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP }, 'microsoft');
    expect(phone.sync.view).toMatchObject({
      phase: 'synced',
      provider: 'microsoft',
      email: MICROSOFT,
    });
    expect([...drives.microsoft.contents().keys()]).toContain('Trip');
    expect(drives.google.contents().size).toBe(0);
    const later = await Device.again('PHONE', drives, phone.kept);
    expect(later.sync.view).toMatchObject({ provider: 'microsoft', email: MICROSOFT });
  });

  it('moves your lists, and the other device goes along with what it changed meanwhile', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    const other = await Device.open('OTHER', drives);
    await phone.sync.switchTo('microsoft');
    await phone.run();
    expect(phone.sync.view).toMatchObject({
      phase: 'synced',
      provider: 'microsoft',
      moving: null,
      switchError: null,
      leftOther: true,
    });
    expect(phone.accounts).toEqual({ microsoft: MICROSOFT });

    await other.flint.saveNote('trp1', 'Mountains\nSea\nCity\nForest\n', NOW);
    await other.run();
    expect(other.sync.view).toMatchObject({
      phase: 'moved',
      moved: { provider: 'microsoft', account: MICROSOFT, device: 'PHONE' },
    });
    await phone.flint.saveNote('trp1', 'Lakes\nMountains\nSea\nCity\n', NOW);
    await other.sync.follow();
    await settle(phone, other);
    for (const device of [phone, other]) {
      expect(device.sync.view.phase).toBe('synced');
      expect(device.text).toContain('Lakes');
      expect(device.text).toContain('Forest');
    }
  });

  it('says that it moves from the first moment after the sign-in, and can be cancelled then', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    const phases: string[] = [];
    let began: unknown = null;
    phone.sync.subscribe(() => {
      const { phase, moving } = phone.sync.view;
      phases.push(phase);
      if (began !== null || moving === null) return;
      began = moving;
      phone.sync.cancelSwitch();
    });
    await phone.sync.switchTo('microsoft');
    await phone.run();
    expect(began).toMatchObject({ to: 'microsoft', total: 0, settled: false });
    const first = phases.indexOf('moving');
    expect(first).toBeGreaterThan(phases.lastIndexOf('signing-in'));
    expect(phases.slice(phases.lastIndexOf('signing-in'), first)).not.toContain('syncing');
    expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'google', moving: null });
    expect(phone.text).toBe(TRIP);
  });

  it('waits for Wi-Fi with a move, as it copies pictures too (D-224 Q3)', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    phone.may = { run: true, carry: false };
    void phone.sync.switchTo('microsoft');
    await vi.waitFor(() => expect(phone.sync.view.moving?.waits).toContain('Wi-Fi'));
    expect(phone.sync.view.provider).toBe('google');
    expect(drives.microsoft.contents().size).toBe(0);
    // Its sign-in is needed until then, whatever else is tidied up.
    expect(phone.sync.needs('microsoft')).toEqual([MICROSOFT]);

    // Wi-Fi, and gone again in the middle.
    let requests = 0;
    phone.before = () => {
      if (++requests === 8) phone.may = { run: true, carry: false };
    };
    phone.may = { run: true, carry: true };
    void phone.sync.request();
    await vi.waitFor(() => expect(requests).toBeGreaterThanOrEqual(8));
    await vi.waitFor(() => expect(phone.sync.view.moving?.waits ?? null).not.toBeNull());
    expect(phone.sync.view.provider).toBe('google');

    // Closed and opened again, it waits by itself, and goes on once there is Wi-Fi.
    phone.left = 0;
    const again = await Device.again('PHONE', drives, phone.kept);
    again.may = { run: true, carry: false };
    void again.sync.request();
    await vi.waitFor(() => expect(again.sync.view.moving?.waits).toContain('Wi-Fi'));
    again.may = { run: true, carry: true };
    void again.sync.request();
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(again.sync.view.provider).toBe('microsoft');
    });
    expect(drives.microsoft.contents().has('Trip')).toBe(true);
  });

  it('moves on mobile data when that was asked for', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    phone.may = { run: true, carry: false };
    await phone.sync.switchTo('microsoft', true);
    expect(phone.sync.view.provider).toBe('microsoft');
    expect(phone.sync.needs('microsoft')).toEqual([MICROSOFT]);
  });

  it('goes back again, and keeps no sign-in it doesn’t need', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    await phone.sync.switchTo('microsoft');
    await phone.run();
    expect(phone.kept.safe.address).toBe(MICROSOFT);
    await phone.flint.capture('Water the plants', INBOX, NOW);
    await phone.sync.switchTo('google');
    await phone.run();
    expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'google' });
    expect(phone.kept.safe.address).toBeNull();
    const other = await Device.open('OTHER', drives);
    expect(other.kept.files.texts.get('Inbox.md')).toContain('Water the plants');
  });

  it('changes nothing when Microsoft’s page is closed', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    phone.microsoft = null;
    await phone.sync.switchTo('microsoft');
    expect(phone.sync.view).toMatchObject({
      phase: 'synced',
      provider: 'google',
      switchError: null,
    });
    expect(drives.microsoft.contents().size).toBe(0);
  });

  it('stays where it is when OneDrive is full, and says so', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    phone.before = (call) => {
      if (call === 'create') throw new DriveError('quota');
    };
    await phone.sync.switchTo('microsoft');
    expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'google', moving: null });
    expect(phone.sync.view.switchError).toBe(
      'Your OneDrive is full. Nothing changed: your lists still sync with Google Drive.',
    );
    await phone.run();
    expect(phone.kept.safe.address).toBeNull();
    phone.sync.cancelSwitch();
    expect(phone.sync.view.switchError).toBeNull();
  });

  it('waits offline, lets a background sync end, and is given up by Cancel', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    phone.before = () => {
      throw new DriveError('offline');
    };
    const switching = phone.sync.switchTo('microsoft');
    await vi.waitFor(() => expect(phone.sync.view.moving?.waits ?? null).not.toBeNull());
    await phone.sync.request();
    phone.sync.cancelSwitch();
    await switching;
    phone.before = () => undefined;
    await phone.run();
    expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'google', moving: null });
    expect(phone.kept.safe.address).toBeNull();
  });

  it('goes on where it was after Flint was closed at any request', async () => {
    for (let step = 1; step < 200; step++) {
      const drives = cloud();
      const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
      phone.left = step;
      let ended = false;
      void phone.sync.switchTo('microsoft').then(() => (ended = true));
      for (let turn = 0; turn < 2_000 && !ended && phone.sync.view.moving?.waits == null; turn++)
        await Promise.resolve();
      if (ended) {
        phone.left = Number.POSITIVE_INFINITY;
        await phone.run();
        expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'microsoft' });
        expect(step).toBeGreaterThan(10);
        return;
      }
      // Closed here: what it had written is what the next start finds.
      const { files, sync, safe } = phone.kept;
      const later = await Device.again('PHONE', drives, {
        files: new MemoryFiles(Object.fromEntries(files.texts)),
        sync: new MemoryFiles(Object.fromEntries(sync.texts)),
        safe: { ...safe },
      });
      await later.run();
      expect(later.sync.view, `cut off after ${step} requests`).toMatchObject({
        phase: 'synced',
        provider: 'microsoft',
        moving: null,
      });
      expect(later.text).toBe(TRIP);
      const other = await Device.open('OTHER', drives, {}, 'microsoft');
      expect(other.text).toBe(TRIP);
    }
    throw new Error('the move never ended');
  });

  it('asks to sign in when the sign-in is gone in the middle, and finishes after it', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    // Closed once the other devices know, and Microsoft's sign-in lost.
    phone.before = () => {
      const state = phone.kept.sync.texts.get('state.json') ?? '';
      if (/"marked": true/.test(state)) phone.kept.safe.address = null;
      if (phone.kept.safe.address === null) throw new DriveError('auth');
    };
    await phone.sync.switchTo('microsoft');
    if (phone.sync.view.provider === 'microsoft') return;
    expect(phone.sync.view.switchError).toBe('Sign in to OneDrive to finish moving your lists.');
    phone.before = () => undefined;
    phone.microsoft = 'sam@outlook.example';
    await phone.sync.switchTo('microsoft');
    expect(phone.sync.view.switchError).toContain(MICROSOFT);
    phone.microsoft = MICROSOFT;
    await phone.sync.switchTo('microsoft');
    await phone.run();
    expect(phone.sync.view).toMatchObject({ phase: 'synced', provider: 'microsoft' });
  });

  it('says when the lists aren’t in that OneDrive, and goes along with another account', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    const other = await Device.open('OTHER', drives);
    await phone.sync.switchTo('microsoft');
    await other.run();
    // Another OneDrive than the one they are in.
    other.before = (call) => {
      if (call === 'folder') throw new DriveError('folder-gone');
    };
    await other.sync.follow(true);
    expect(other.sync.view).toMatchObject({ phase: 'moved', switchOther: true });
    expect(other.sync.view.switchError).toBe('Your lists aren’t in this OneDrive.');
    other.before = () => undefined;
    await other.sync.follow(true);
    await settle(phone, other);
    expect(other.sync.view).toMatchObject({ phase: 'synced', provider: 'microsoft' });
  });

  it('reads the account of 1.2.0, and forgets both sign-ins on disconnecting', async () => {
    const drives = cloud();
    const phone = await Device.open('PHONE', drives, { 'Trip.md': TRIP });
    await phone.kept.sync.write('account.json', JSON.stringify({ email: GOOGLE }));
    const later = await Device.again('PHONE', drives, phone.kept);
    expect(later.sync.view).toMatchObject({ provider: 'google', email: GOOGLE });
    await later.sync.switchTo('microsoft');
    await later.sync.disconnect();
    expect(later.sync.view).toMatchObject({ phase: 'disconnected', email: null });
    expect(later.kept.safe.address).toBeNull();
    expect(later.kept.sync.texts.has('account.json')).toBe(false);
    expect(later.text).toBe(TRIP);
  });
});
