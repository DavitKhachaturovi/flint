import { DriveError, FakeDrive, type Drive } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFiles } from '../workspace/memory-files';
import { INBOX, Workspace } from '../workspace/workspace';
import { SyncService, type Changes, type SyncMode } from './service';
import { PhoneSide } from './side';
import { SyncStore } from './store';

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const head = (id: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const TRIP = `${head('trp1', 'note')}Mountains\nSea\nCity\n`;

/** A phone with its files, its workspace and its sync; two of them stand for a phone and a PC. */
class Device {
  readonly files: MemoryFiles;
  readonly kept: MemoryFiles;
  readonly typing = new Set<string>();
  readonly flint: Workspace;
  readonly sync: SyncService;
  /** On mobile data: what may go (D-224 Q3). */
  may = { run: true, carry: true };

  private constructor(
    name: string,
    files: MemoryFiles,
    kept: MemoryFiles,
    flint: Workspace,
    drive: Drive,
  ) {
    this.files = files;
    this.kept = kept;
    this.flint = flint;
    this.sync = new SyncService({
      store: new SyncStore(kept),
      local: new PhoneSide({ workspace: flint, device: name, typing: (id) => this.typing.has(id) }),
      places: {
        google: { drive: () => drive, signIn: () => Promise.resolve('alex@example.com') },
        microsoft: { drive: () => drive, signIn: () => Promise.resolve(null) },
      },
      folderName: 'Flint',
      app: { name: 'Flint for Android', version: '1.0.0' },
      mayRun: () => this.may.run,
      mayCarry: () => this.may.carry,
    });
  }

  static async open(
    name: string,
    drive: FakeDrive,
    texts: Record<string, string> = {},
    {
      mode = 'everything',
      view = drive.as(),
      files,
      kept,
    }: {
      readonly mode?: SyncMode | null;
      readonly view?: Drive;
      readonly files?: MemoryFiles;
      readonly kept?: MemoryFiles;
    } = {},
  ): Promise<Device> {
    const folder = files ?? new MemoryFiles({ 'Inbox.md': head('inbox'), ...texts });
    const flint = await Workspace.open(folder, NOW);
    const device = new Device(name, folder, kept ?? new MemoryFiles(), flint, view);
    await device.sync.load();
    if (!kept) {
      await device.sync.connect();
      if (mode !== null) await device.sync.setMode(mode);
    }
    await device.sync.request();
    return device;
  }

  text(path: string): string | undefined {
    return this.files.texts.get(path);
  }

  async run(): Promise<void> {
    await this.sync.request();
    await this.sync.request();
  }

  titles(id: string): string[] {
    const list = this.flint.list(id, NOW);
    return [
      ...(list?.items ?? []).flatMap((item) => (item.kind === 'task' ? [item.task.title] : [])),
      ...(list?.completed ?? []).map(({ title }) => `x ${title}`),
    ];
  }
}

const settle = async (...devices: Device[]): Promise<void> => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => vi.useRealTimers());

describe('two devices through one Drive (SYNC-01, MOB-13)', () => {
  it('syncs nothing until What should sync? is answered', async () => {
    const drive = new FakeDrive();
    const phone = await Device.open('PHONE', drive, { 'Trip.md': TRIP }, { mode: null });
    expect(phone.sync.view).toMatchObject({ phase: 'setup', email: 'alex@example.com' });
    expect(drive.contents().size).toBe(0);
    await phone.sync.setMode('chosen');
    await phone.run();
    expect(drive.contents().size).toBe(0);
    await phone.sync.startItem('trp1');
    await phone.run();
    expect([...drive.contents().keys()]).toEqual(['Trip']);
    expect(phone.sync.view.synced).toEqual(['trp1']);
  });

  it('brings lists, notes and groups to the other device, and changes both ways', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    await pc.flint.newGroup('Personal', 'trp1');
    await pc.flint.capture('Water the plants', INBOX, NOW);
    await pc.flint.capture('Buy oat milk', INBOX, NOW);
    await pc.run();
    const phone = await Device.open('PHONE', drive);
    expect(phone.text('Trip.md')).toBe(TRIP);
    expect(phone.titles(INBOX)).toEqual(['Buy oat milk', 'Water the plants']);
    expect(phone.flint.syncGroups()).toMatchObject([{ name: 'Personal', lists: ['trp1'] }]);

    const item = phone.flint.list(INBOX, NOW)?.items[1];
    const key = item?.kind === 'task' ? item.task.key : '';
    await phone.flint.setDone(key, true, NOW);
    await pc.flint.capture('Call Alex', INBOX, NOW);
    await settle(phone, pc);
    for (const device of [phone, pc])
      expect(device.titles(INBOX)).toEqual(['Call Alex', 'Buy oat milk', 'x Water the plants']);
    expect(phone.text('Inbox.md')).toBe(pc.text('Inbox.md'));
  });

  it('shows a task captured on one device while the other completes the one below it (D-202)', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive);
    await pc.flint.capture('Water the plants', INBOX, NOW);
    await pc.flint.capture('Buy oat milk', INBOX, NOW);
    await pc.run();
    const phone = await Device.open('PHONE', drive);
    const top = phone.flint.list(INBOX, NOW)?.items[0];
    await phone.flint.setDone(top?.kind === 'task' ? top.task.key : '', true, NOW);
    await pc.flint.capture('Call Alex', INBOX, NOW);
    await settle(phone, pc);
    for (const device of [phone, pc])
      expect(device.titles(INBOX)).toEqual(['Call Alex', 'Water the plants', 'x Buy oat milk']);
  });

  it('leaves the other devices’ groups alone when only some things sync here (D-202)', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    await pc.flint.newGroup('Personal', 'trp1');
    await pc.run();
    const phone = await Device.open('PHONE', drive, {}, { mode: 'chosen' });
    await settle(phone, pc);
    expect(phone.sync.view.remoteGroups).toMatchObject([{ name: 'Personal', lists: ['trp1'] }]);
    await phone.sync.choose(['trp1']);
    await settle(phone, pc);
    await phone.sync.setMode('everything');
    await settle(phone, pc);
    for (const device of [phone, pc])
      expect(device.flint.syncGroups()).toMatchObject([{ name: 'Personal', lists: ['trp1'] }]);
  });

  it('keeps both versions when both changed the same line, and counts the conflict', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    await pc.flint.saveNote('trp1', 'Mountains\nThe sea in May\nCity\n', NOW);
    await phone.flint.saveNote('trp1', 'Mountains\nThe sea in June\nCity\n', NOW);
    await settle(pc, phone);
    for (const device of [phone, pc]) {
      expect(device.text('Trip.md')).toMatch(/The sea in (May|June)[\s\S]*\[!conflict\]/);
      expect(device.text('Trip.md')).toMatch(/May/);
      expect(device.text('Trip.md')).toMatch(/June/);
      expect(device.sync.view.conflicts).toEqual({ trp1: 1 });
    }
  });

  it('puts what the other device deleted into the Trash here, a task and a list', async () => {
    const drive = new FakeDrive();
    const list = `${head('uni1')}- [ ] One [id:: aa1111]\n- [ ] Two [id:: bb1111]\n`;
    const pc = await Device.open('PC', drive, { 'Unicorn.md': list, 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    await pc.flint.deleteTask('aa1111', NOW);
    await pc.flint.deleteList('trp1', NOW);
    await settle(pc, phone);
    expect(phone.titles('uni1')).toEqual(['Two']);
    expect(phone.text('Trip.md')).toBeUndefined();
    const trash = await phone.flint.trash();
    expect(trash.map(({ kind, title }) => `${kind} ${title}`).sort()).toEqual([
      'note Trip',
      'task One',
    ]);
    expect(phone.flint.listsView().trash).toBe(2);
  });

  it('waits for Wi-Fi with pictures, or with everything (D-224 Q3)', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive);
    const phone = await Device.open('PHONE', drive);
    const add = async (device: Device, name: string): Promise<void> => {
      device.files.bytes.set(`attachments/${name}`, new Uint8Array([1, 2, 3]));
      await device.flint.capture(name, INBOX, NOW, [`attachments/${name}`]);
    };
    const has = (device: Device, name: string): boolean =>
      device.files.bytes.has(`attachments/${name}`);
    phone.may = { run: true, carry: false };
    await add(pc, 'tiles.png');
    await add(phone, 'lamp.png');
    await settle(pc, phone);
    expect(phone.titles(INBOX).sort()).toEqual(['lamp.png', 'tiles.png']);
    expect(pc.titles(INBOX).sort()).toEqual(['lamp.png', 'tiles.png']);
    expect([has(phone, 'tiles.png'), has(pc, 'lamp.png')]).toEqual([false, false]);
    expect(phone.sync.view.phase).toBe('synced');

    await phone.sync.getFiles();
    await pc.run();
    expect([has(phone, 'tiles.png'), has(pc, 'lamp.png')]).toEqual([true, true]);

    // Nothing at all: neither its own change nor another's, until it may again.
    phone.may = { run: false, carry: false };
    await add(pc, 'door.png');
    await phone.flint.capture('Rice', INBOX, NOW);
    await settle(pc, phone);
    expect(phone.titles(INBOX)).not.toContain('door.png');
    expect(pc.titles(INBOX)).not.toContain('Rice');
    phone.may = { run: true, carry: true };
    await settle(phone, pc);
    expect(has(phone, 'door.png')).toBe(true);
    expect(pc.titles(INBOX)).toContain('Rice');
  });

  it('leaves a note alone while it is typed in, and takes both changes after', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    phone.typing.add('trp1');
    await pc.flint.saveNote('trp1', 'Mountains\nSea\nCity\nLake\n', NOW);
    await settle(pc, phone);
    expect(phone.text('Trip.md')).toBe(TRIP);
    phone.typing.clear();
    await phone.flint.saveNote('trp1', 'Desert\nMountains\nSea\nCity\n', NOW);
    await settle(phone, pc);
    for (const device of [phone, pc])
      expect(device.text('Trip.md')).toBe(
        `${head('trp1', 'note')}Desert\nMountains\nSea\nCity\nLake\n`,
      );
  });

  it('never writes over a change made here after the sync read the list', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    await pc.flint.saveNote('trp1', 'Mountains\nSea\nCity\nLake\n', NOW);
    await pc.run();
    // Typed in the very moment between the engine's last look and its write.
    const write = phone.flint.syncWrite.bind(phone.flint);
    let once = true;
    phone.flint.syncWrite = async (...args) => {
      if (once) {
        once = false;
        await phone.flint.saveNote('trp1', 'Desert\nMountains\nSea\nCity\n', NOW);
      }
      return write(...args);
    };
    await settle(phone, pc);
    for (const device of [phone, pc])
      expect(device.text('Trip.md')).toBe(
        `${head('trp1', 'note')}Desert\nMountains\nSea\nCity\nLake\n`,
      );
  });

  it('undoes nothing over another device’s change to a note', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    await phone.flint.appendToNote('trp1', 'Shared here', NOW);
    await pc.flint.saveNote('trp1', 'Mountains\nThe sea\nCity\n', NOW);
    await settle(pc, phone);
    await phone.flint.undo(NOW);
    expect(phone.text('Trip.md')).toContain('The sea');
  });

  it('stops one item here or everywhere, and says when another device took it out', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const phone = await Device.open('PHONE', drive);
    await phone.sync.stopItem('trp1', false);
    await pc.flint.saveNote('trp1', 'Lake\n', NOW);
    await settle(pc, phone);
    expect(phone.text('Trip.md')).toBe(TRIP);
    await phone.sync.startItem('trp1');
    await settle(pc, phone);
    expect(phone.text('Trip.md')).toContain('Lake');
    await pc.sync.stopItem('trp1', true);
    await settle(pc, phone);
    expect(phone.text('Trip.md')).toContain('Lake');
    expect(phone.sync.view.notices).toEqual(['trp1']);
    expect(phone.sync.view.synced).not.toContain('trp1');
  });

  it('goes on after a restart, and forgets everything but the notes on disconnecting', async () => {
    const drive = new FakeDrive();
    const pc = await Device.open('PC', drive, { 'Trip.md': TRIP });
    const first = await Device.open('PHONE', drive);
    await pc.flint.saveNote('trp1', 'Lake\n', NOW);
    await pc.run();
    const { files, kept } = first;
    const phone = await Device.open('PHONE', drive, {}, { files, kept });
    expect(phone.text('Trip.md')).toContain('Lake');
    await phone.sync.disconnect();
    expect(phone.sync.view).toMatchObject({ phase: 'disconnected', email: null, synced: [] });
    expect([...kept.texts.keys()]).toEqual([]);
    expect(phone.text('Trip.md')).toContain('Lake');
    expect([...drive.contents().keys()].sort()).toEqual(['Inbox', 'Trip']);
  });

  it('says what is wrong and changes nothing here', async () => {
    const drive = new FakeDrive();
    let fails: DriveError | null = null;
    const real = drive.as();
    const view = new Proxy(real, {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key, of);
        return typeof value === 'function'
          ? (...args: unknown[]) =>
              fails ? Promise.reject(fails) : (Reflect.apply(value, of, args) as unknown)
          : value;
      },
    });
    const phone = await Device.open('PHONE', drive, { 'Trip.md': TRIP }, { view });
    for (const [problem, phase] of [
      ['offline', 'offline'],
      ['auth', 'attention'],
      ['folder-gone', 'attention'],
    ] as const) {
      fails = new DriveError(problem);
      await phone.run();
      expect(phone.sync.view.phase).toBe(phase);
      expect(phone.text('Trip.md')).toBe(TRIP);
    }
    expect(phone.sync.view.problem?.kind).toBe('folder-gone');
    fails = null;
    await phone.sync.newFolder();
    expect(phone.sync.view).toMatchObject({ phase: 'synced', problem: null });
    expect([...drive.contents().keys()].sort()).toEqual(['Inbox', 'Trip']);
  });

  it('asks a Drive that refuses less and less often, and every few seconds again after', async () => {
    const drive = new FakeDrive();
    let refuses = false;
    let asked = 0;
    const answer = <T>(value: T): Promise<T> => {
      asked++;
      return refuses ? Promise.reject(new DriveError('auth')) : Promise.resolve(value);
    };
    const looks: Changes = {
      changesStart: () => answer('1'),
      changes: () => answer({ token: '1', fileIds: [], contents: new Map() }),
    };
    const view = new Proxy(drive.as(), {
      get: (of, key): unknown => {
        const value: unknown = Reflect.get(looks, key) ?? Reflect.get(of, key, of);
        return typeof value === 'function'
          ? (...args: unknown[]) => Reflect.apply(value, of, args) as unknown
          : value;
      },
    });
    const phone = await Device.open('PHONE', drive, {}, { view });
    phone.sync.setFront(false);
    phone.sync.setFront(true);
    await phone.sync.request();
    const during = async (minutes: number): Promise<number> => {
      asked = 0;
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
      return asked;
    };
    expect(await during(1)).toBeGreaterThan(8);
    refuses = true;
    expect(await during(10)).toBeLessThan(12);
    refuses = false;
    await during(4);
    expect(await during(1)).toBeGreaterThan(8);
  });

  it('syncs a second after a change of the user’s, and not after its own', async () => {
    const drive = new FakeDrive();
    const phone = await Device.open('PHONE', drive);
    phone.flint.onOwnChange(() => phone.sync.changed());
    await phone.flint.capture('Buy oat milk', INBOX, NOW);
    expect(drive.contents().get('Inbox')).not.toContain('oat milk');
    await vi.advanceTimersByTimeAsync(1_000);
    await phone.sync.request();
    expect(drive.contents().get('Inbox')).toContain('oat milk');
    const listed = vi.spyOn(drive, 'list');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listed).not.toHaveBeenCalled();
  });

  it('ends alike whatever two devices do at the same time (random)', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      let state = seed * 7919;
      const random = (below: number): number => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * below);
      };
      const drive = new FakeDrive();
      const pc = await Device.open('PC', drive, {
        'Trip.md': TRIP,
        'Unicorn.md': `${head('uni1')}- [ ] One [id:: aa1111]\n- [ ] Two [id:: bb1111]\n- [ ] Three [id:: cc1111]\n`,
      });
      const phone = await Device.open('PHONE', drive);
      const words = new Set<string>();
      for (let step = 0; step < 14; step++) {
        const device = random(2) === 0 ? pc : phone;
        const word = `w${seed}x${step}`;
        const keys = [INBOX, 'uni1'].flatMap((id) =>
          (device.flint.list(id, NOW)?.items ?? []).flatMap((item) =>
            item.kind === 'task' ? [item.task.key] : [],
          ),
        );
        const key = keys[random(keys.length)] ?? '';
        const what = random(6);
        if (what === 0) {
          await device.flint.capture(word, random(2) === 0 ? INBOX : 'uni1', NOW);
        } else if (what === 1 && key) await device.flint.setDone(key, true, NOW);
        else if (what === 2 && key) {
          await device.flint.editTitle(key, word, NOW);
        } else if (what === 3 && key) await device.flint.moveTo(key, INBOX, NOW);
        else if (what === 4) {
          const text = device.flint.list('trp1', NOW)?.noteText ?? '';
          const lines = text.split('\n');
          lines.splice(random(lines.length), 0, word);
          await device.flint.saveNote('trp1', lines.join('\n'), NOW);
          words.add(word);
        } else await device.run();
      }
      await settle(pc, phone);
      const names = [...pc.files.texts.keys()].filter(
        (path) => path.endsWith('.md') && !path.startsWith('.flint'),
      );
      for (const name of names)
        expect(phone.text(name), `seed ${seed}: ${name}`).toBe(pc.text(name));
      // Lines added to the note are never changed again: all of them are there.
      for (const word of words) expect(pc.text('Trip.md'), `seed ${seed}`).toContain(word);
    }
  });
});
