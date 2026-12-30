import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Drive, LocalItem, LocalSide } from './drive.js';
import { DriveError } from './drive.js';
import { SyncEngine } from './engine.js';
import { FakeDrive } from './fake-drive.js';
import { emptyState, MOVED_AFTER_MS, readState } from './state.js';

/**
 * D-224 Q5: a list moved into a space on one device leaves your own lists on the others too, once the
 * space has brought it there; a copy that was changed stays.
 */

const PLANS = '---\nflint: 1\nid: plan\nmode: tasks\n---\n- [ ] Boat [id:: bo01]\n';
const HOME = 's-home1';

/** A device with your own lists, and one space that a test fills by hand. */
class Device implements LocalSide {
  readonly device: string;
  readonly lists = new Map<string, { name: string; text: string }>();
  readonly home = new Map<string, string>();
  /** The space is on this device. */
  joined = true;
  readonly trash = new Map<string, string>();
  readonly bases = new Map<string, string>();
  readonly time: { now: number };
  engine: SyncEngine;
  private readonly drive: FakeDrive;
  private saved = JSON.stringify(emptyState());
  left = Number.POSITIVE_INFINITY;

  constructor(device: string, drive: FakeDrive, time: { now: number }) {
    this.device = device;
    this.drive = drive;
    this.time = time;
    this.engine = this.open();
    this.engine.state.mode = 'everything';
  }

  private open(): SyncEngine {
    const state = readState(this.saved);
    const view: Drive = this.drive.as();
    const cut = new Proxy(view, {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key);
        if (typeof value !== 'function' || key === 'holds') return value;
        return (...args: unknown[]): unknown =>
          this.left-- <= 0
            ? Promise.reject(new DriveError('offline'))
            : Reflect.apply(value, of, args);
      },
    });
    return new SyncEngine({
      drive: cut,
      local: this,
      bases: {
        get: (id) => Promise.resolve(this.bases.get(id) ?? null),
        set: (id, text) => Promise.resolve(void this.bases.set(id, text)),
        delete: (id) => Promise.resolve(void this.bases.delete(id)),
      },
      state,
      folderName: 'Flint',
      save: () => Promise.resolve(void (this.saved = JSON.stringify(state))),
    });
  }

  /** Closed and opened again, with what was on its disk. */
  again(): void {
    this.engine = this.open();
  }

  async sync(): Promise<void> {
    await this.engine.run();
    this.saved = JSON.stringify(this.engine.state);
  }

  /** As both apps do it: told, stopped, saved, and then the file goes. */
  async move(id: string): Promise<void> {
    await this.engine.leaves(id, HOME, this.time.now + MOVED_AFTER_MS);
    this.engine.stop([id], false, () => []);
    delete this.engine.state.items[id];
    this.saved = JSON.stringify(this.engine.state);
    const list = this.lists.get(id);
    if (list) this.home.set(id, list.text);
    this.lists.delete(id);
  }

  now = (): number => this.time.now;
  items = (): Promise<LocalItem[]> =>
    Promise.resolve(
      [...this.lists].map(([listId, { name }]) => ({ listId, name, group: null, skip: false })),
    );
  elsewhere = (id: string): boolean => !this.lists.has(id) && this.home.has(id);
  arrived = (space: string, id: string): boolean =>
    this.joined && space === HOME && this.home.has(id);
  read = (id: string): Promise<string | null> => Promise.resolve(this.lists.get(id)?.text ?? null);
  write = (id: string, text: string, name: string): Promise<string> => {
    this.lists.set(id, { name, text });
    return Promise.resolve(name);
  };
  rename = (id: string, name: string): Promise<string> => {
    const list = this.lists.get(id);
    if (list) list.name = name;
    return Promise.resolve(name);
  };
  trashList = (id: string): Promise<void> => {
    this.trash.set(id, this.lists.get(id)?.text ?? '');
    this.lists.delete(id);
    return Promise.resolve();
  };
  trashTask = (): Promise<void> => Promise.resolve();
  groups = (): Promise<[]> => Promise.resolve([]);
  applyGroups = (): Promise<void> => Promise.resolve();
  taskTimes = (): Promise<Map<string, never>> => Promise.resolve(new Map<string, never>());
  renamedTasks = (): Promise<void> => Promise.resolve();
  applyTaskTimes = (): Promise<void> => Promise.resolve();
  attachmentSize = (): Promise<null> => Promise.resolve(null);
  readAttachment = (): Promise<null> => Promise.resolve(null);
  writeAttachment = (): Promise<void> => Promise.resolve();
  linkedFileSize = (): Promise<null> => Promise.resolve(null);

  edit(id: string, line: string): void {
    const list = this.lists.get(id);
    if (list) list.text += `${line}\n`;
  }
}

async function two() {
  const drive = new FakeDrive();
  const time = { now: Date.UTC(2026, 2, 10, 9, 0) };
  const phone = new Device('PHONE', drive, time);
  const pc = new Device('PC', drive, time);
  phone.lists.set('plan', { name: 'Plans', text: PLANS });
  await phone.sync();
  await pc.sync();
  expect(pc.lists.get('plan')?.text).toBe(PLANS);
  return { drive, time, phone, pc };
}

describe('a list moved into a space, on your other devices (D-224 Q5)', () => {
  it('goes to their Trash once the space has it there, and out of the drive', async () => {
    const { drive, time, phone, pc } = await two();
    await phone.move('plan');
    await phone.sync();
    // Undo may still bring it back: nothing says anything yet.
    expect(drive.contents().has('Plans')).toBe(true);
    time.now += MOVED_AFTER_MS;
    await phone.sync();
    expect(drive.contents().has('Plans')).toBe(false);
    await pc.sync();
    // The space hasn't brought it: the copy stays until then.
    expect(pc.lists.has('plan')).toBe(true);
    expect(pc.trash.size).toBe(0);
    pc.again();
    pc.home.set('plan', PLANS);
    await pc.sync();
    expect(pc.lists.has('plan')).toBe(false);
    expect(pc.trash.get('plan')).toBe(PLANS);
    expect(pc.engine.state).toMatchObject({ stopped: [], notices: [], movedAway: {} });
    expect(phone.trash.size).toBe(0);
  });

  it('stays where the space isn’t, and says that it no longer syncs', async () => {
    const { time, phone, pc } = await two();
    pc.joined = false;
    await phone.move('plan');
    time.now += MOVED_AFTER_MS;
    await phone.sync();
    for (let run = 0; run < 3; run++) await pc.sync();
    expect(pc.lists.get('plan')?.text).toBe(PLANS);
    expect(pc.engine.state.notices).toEqual(['plan']);
    pc.joined = true;
    pc.home.set('plan', PLANS);
    await pc.sync();
    expect(pc.lists.has('plan')).toBe(false);
  });

  it('is as it was when it is undone in time', async () => {
    const { drive, time, phone, pc } = await two();
    await phone.move('plan');
    await phone.sync();
    phone.lists.set('plan', { name: 'Plans', text: PLANS });
    phone.home.clear();
    phone.engine.start(['plan']);
    time.now += MOVED_AFTER_MS;
    await phone.sync();
    await pc.sync();
    expect(drive.contents().get('Plans')).toBe(PLANS);
    expect([phone.lists.has('plan'), pc.lists.has('plan')]).toEqual([true, true]);
    expect(phone.engine.state.movedOut).toEqual({});
  });

  it('stays everywhere when another device changed it, before or after', async () => {
    const before = await two();
    before.pc.edit('plan', '- [ ] Sails [id:: sa01]');
    await before.pc.sync();
    await before.phone.move('plan');
    before.time.now += MOVED_AFTER_MS;
    await before.phone.sync();
    before.pc.home.set('plan', PLANS);
    await before.pc.sync();
    expect(before.drive.contents().get('Plans')).toContain('Sails');
    expect(before.pc.lists.get('plan')?.text).toContain('Sails');

    const after = await two();
    await after.phone.move('plan');
    after.time.now += MOVED_AFTER_MS;
    await after.phone.sync();
    after.pc.edit('plan', '- [ ] Sails [id:: sa01]');
    after.pc.home.set('plan', PLANS);
    await after.pc.sync();
    await after.pc.sync();
    expect(after.pc.lists.get('plan')?.text).toContain('Sails');
    expect(after.pc.trash.size).toBe(0);

    // Changed while it waits for the space.
    const waiting = await two();
    await waiting.phone.move('plan');
    waiting.time.now += MOVED_AFTER_MS;
    await waiting.phone.sync();
    await waiting.pc.sync();
    waiting.pc.edit('plan', '- [ ] Sails [id:: sa01]');
    waiting.pc.home.set('plan', PLANS);
    await waiting.pc.sync();
    expect(waiting.pc.lists.get('plan')?.text).toContain('Sails');
    expect(waiting.pc.trash.size).toBe(0);
  });

  it('means nothing for one that only the space says it has', async () => {
    const { pc } = await two();
    // Someone in the space makes a list with the ID of one of yours.
    pc.home.set('plan', '---\nflint: 1\nid: plan\nmode: tasks\n---\n- [ ] Other [id:: ot01]\n');
    for (let run = 0; run < 3; run++) await pc.sync();
    expect(pc.lists.get('plan')?.text).toBe(PLANS);
    expect(pc.trash.size).toBe(0);
  });

  it('keeps the copy of a device whose Flint doesn’t know this yet', async () => {
    const { time, phone, pc } = await two();
    // (It reads `unsynced` and nothing else of the record.)
    pc.arrived = () => false;
    pc.home.set('plan', PLANS);
    await phone.move('plan');
    time.now += MOVED_AFTER_MS;
    await phone.sync();
    await pc.sync();
    expect(pc.lists.get('plan')?.text).toBe(PLANS);
  });

  it('loses nothing and settles, wherever it is cut off', async () => {
    for (let requests = 0; requests < 40; requests++) {
      const { time, phone, pc, drive } = await two();
      await phone.move('plan');
      time.now += MOVED_AFTER_MS;
      phone.left = requests;
      await phone.sync().catch(() => undefined);
      phone.left = Number.POSITIVE_INFINITY;
      phone.again();
      pc.left = Math.floor(requests / 2);
      await pc.sync().catch(() => undefined);
      pc.left = Number.POSITIVE_INFINITY;
      pc.again();
      pc.home.set('plan', PLANS);
      for (let run = 0; run < 4; run++) {
        await phone.sync();
        await pc.sync();
        time.now += 90_000;
      }
      expect(pc.lists.has('plan'), `after ${requests} requests`).toBe(false);
      expect(pc.trash.get('plan')).toBe(PLANS);
      expect(drive.contents().has('Plans')).toBe(false);
      expect(phone.lists.has('plan')).toBe(false);
    }
  });

  it('never sends to the Trash what the space doesn’t have (random)', async () => {
    const step = fc.record({
      who: fc.nat(2),
      kind: fc.constantFrom('edit', 'move', 'back', 'wait', 'sync', 'cut', 'again', 'space'),
      n: fc.nat(12),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 20 }), async (steps) => {
        const { drive, time, phone, pc } = await two();
        const third = new Device('LAPTOP', drive, time);
        await third.sync();
        const devices = [phone, pc, third];
        /** What the space has, as its own sync brings it: every line anyone moved into it. */
        const shared = new Set<string>();
        const lines = (text: string): string[] =>
          text.split('\n').filter((line) => line.startsWith('- '));
        let count = 0;
        for (const { who, kind, n } of steps) {
          const device = devices[who] ?? phone;
          if (kind === 'edit') device.edit('plan', `- [ ] Line${++count} [id:: li${count}x]`);
          else if (kind === 'wait') time.now += MOVED_AFTER_MS;
          else if (kind === 'sync') await device.sync();
          else if (kind === 'again') device.again();
          else if (kind === 'cut') {
            device.left = n;
            await device.sync().catch(() => undefined);
            device.left = Number.POSITIVE_INFINITY;
          } else if (kind === 'move') {
            const text = device.lists.get('plan')?.text;
            if (text === undefined || device.home.has('plan')) continue;
            for (const line of lines(text)) shared.add(line);
            await device.move('plan');
          } else if (kind === 'back') {
            // Undo, on the device that moved it.
            const text = device.home.get('plan');
            if (text === undefined || device.lists.has('plan')) continue;
            if (device.engine.state.movedOut['plan'] === undefined) continue;
            device.home.delete('plan');
            device.lists.set('plan', { name: 'Plans', text });
            device.engine.start(['plan']);
          } else if ([...devices].some(({ home }) => home.has('plan')))
            device.home.set('plan', PLANS);
        }
        for (let run = 0; run < 5; run++) {
          for (const device of devices) await device.sync();
          time.now += 90_000;
        }
        for (const device of devices)
          for (const text of device.trash.values())
            for (const line of lines(text)) expect([...shared]).toContain(line);
      }),
      { numRuns: Math.max(100, Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 2000) / 10)) },
    );
  }, 120_000);
});
