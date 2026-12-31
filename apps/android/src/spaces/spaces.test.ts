import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  FakeSpaceStore,
  FILES_MIME_TYPE,
  readSpaceArchive,
  sha256,
  SPACE_MIME_TYPE,
  SpaceStoreError,
  writeFilesArchive,
  writeSpaceArchive,
  type ZipCodec,
} from '@flint/core/spaces';
import type { SpaceTimers } from '@flint/core/space-sync';
import { FakeDrive } from '@flint/core/sync';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryFiles } from '../workspace/memory-files';
import { Workspace } from '../workspace/workspace';
import { PhoneSpace } from './phone-space';
import { PhoneSpaceData } from './space-data';
import { SyncService } from '../sync/service';
import { PhoneSide } from '../sync/side';
import { SyncStore } from '../sync/store';
import { MOVE_UNDO_MS, SpaceMoves } from './moves';
import { PhoneSpaces } from './spaces';

/** Spaces on the phone, with several devices and people (SPACE-02, SPACE-11, D-224). */

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const ALEX = 'alex@example.com';
const SAM = 'sam@example.com';
const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) =>
    new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(1, size) })),
};
const list = (id: string, lines = '', mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n${lines}`;
const GROCERIES = list('gro1', '- [ ] Milk [id:: mi01]\n- [ ] Eggs [id:: eg01]\n');
/** Rounds run only when a test asks for one. */
const still: SpaceTimers = {
  setTimeout: () => null,
  clearTimeout: () => undefined,
  setInterval: () => null,
  clearInterval: () => undefined,
};

interface Kept {
  readonly flint: MemoryFiles;
  readonly sync: MemoryFiles;
}
const nothing = (): Kept => ({
  flint: new MemoryFiles({ 'Inbox.md': list('inbox') }),
  sync: new MemoryFiles(),
});

/** How long after `NOW` it is: Undo's time passes when a test says so. */
const clock = { ahead: 0 };
beforeEach(() => void (clock.ahead = 0));

/** One device: its files outlive the app. */
class Device {
  readonly flint: Workspace;
  readonly spaces: PhoneSpaces;
  readonly kept: Kept;
  /** Requests it still makes before the connection is gone for good. */
  left = Number.POSITIVE_INFINITY;
  readonly typing = new Set<string>();
  /** On mobile data: what may go (D-224 Q3). */
  may = { run: true, carry: true };
  readonly moves: SpaceMoves;
  /** What its own lists' sync was told about moves. */
  readonly told: string[] = [];
  ownRun: () => Promise<void> = () => Promise.resolve();
  private readonly who: string;
  accounts: readonly string[];
  /** What its own drive has and would bring. */
  readonly offers = new Set<string>();
  /** The files it read at the provider. */
  readonly reads: string[] = [];

  private constructor(
    name: string,
    cloud: FakeSpaceStore,
    who: string,
    kept: Kept,
    flint: Workspace,
  ) {
    this.kept = kept;
    this.who = who;
    this.accounts = [who];
    this.flint = flint;
    const store = new Proxy(cloud.as(who), {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          if (key === 'read') this.reads.push(String(args[0]));
          return this.left-- <= 0
            ? Promise.reject(new SpaceStoreError('offline'))
            : Reflect.apply(value, of, args);
        };
      },
    });
    this.spaces = new PhoneSpaces({
      workspace: flint,
      files: kept.sync,
      accounts: () => this.accounts,
      storeFor: (account) => (account === who ? store : null),
      device: { device: name, app: 'Flint for Android', version: '1.4.0' },
      typing: (id) => this.typing.has(id),
      codec,
      hash: sha256,
      mayRun: () => this.may.run,
      mayCarry: () => this.may.carry,
      offered: (id) => this.offers.has(id),
      timers: still,
      now: () => NOW.getTime() + clock.ahead,
    });
    this.moves = new SpaceMoves({
      workspace: flint,
      files: kept.sync,
      spaces: this.spaces,
      sync: {
        busyMoving: false,
        request: () => Promise.resolve(),
        stopBeforeMove: async (id) => {
          this.told.push(`stop ${id}, in ${flint.spaceOf(id)}`);
          // A run of your own lists that is under way finishes first.
          await this.ownRun();
          return true;
        },
        afterMove: (id, was, here) =>
          void this.told.push(`after ${id}: ${was && here ? 'syncs again' : 'left'}`),
      },
      now: () => NOW.getTime() + clock.ahead,
    });
  }

  static async open(
    name: string,
    cloud: FakeSpaceStore,
    who = ALEX,
    kept = nothing(),
  ): Promise<Device> {
    const device = new Device(name, cloud, who, kept, await Workspace.open(kept.flint, NOW));
    await device.spaces.start();
    await device.spaces.sync.idle();
    return device;
  }

  async run(): Promise<void> {
    // (As when the provider says that something changed: pins and pictures too.)
    this.spaces.sync.accountGap(this.who);
    await this.spaces.sync.idle();
    await this.spaces.shown();
  }

  text(name = 'Groceries'): string | undefined {
    return this.kept.flint.texts.get(`Spaces/Home/${name}.md`);
  }

  names(): string[] {
    return this.flint
      .listsView('manual', 's-home1')
      .items.map((item) => (item.kind === 'list' ? item.list.name : `[${item.name}]`));
  }
}

/** "Home" in a cloud, as a PC made it, with that PC still syncing it. */
async function home(people: readonly string[] = []) {
  const cloud = new FakeSpaceStore();
  cloud.person(ALEX, 'Alex');
  cloud.person(SAM, 'Sam');
  const mine = cloud.as(ALEX);
  const files = await mine.create(
    'Home.flintfiles',
    FILES_MIME_TYPE,
    writeFilesArchive({ index: new Map(), data: new Map() }, codec),
  );
  const space = await mine.create(
    'Home.flintspace',
    SPACE_MIME_TYPE,
    writeSpaceArchive(
      {
        lists: new Map([['Groceries', GROCERIES]]),
        meta: new Map([
          [
            'space.json',
            JSON.stringify({ flint: 1, id: 's-home1', name: 'Home', files: files.id }),
          ],
        ]),
      },
      codec,
    ),
  );
  for (const person of people) await mine.share([space.id, files.id], person);
  const linked = async (name: string, who: string): Promise<Device> => {
    const kept = nothing();
    kept.flint.set(
      'Spaces/Home/.flint/space.json',
      JSON.stringify({ flint: 1, id: 's-home1', name: 'Home' }),
    );
    await new PhoneSpaceData(kept.sync, 's-home1').writeLink({
      space: 's-home1',
      provider: 'google',
      account: who,
      fileId: space.id,
      filesId: files.id,
    });
    return Device.open(name, cloud, who, kept);
  };
  const pc = await linked('PC', ALEX);
  return { cloud, pc, space: space.id, files: files.id, linked };
}

const settle = async (...devices: readonly Device[]): Promise<void> => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
};

describe('spaces on the phone (SPACE-11, D-224)', () => {
  it('brings a space of yours alone by itself, with its lists', async () => {
    const { cloud, pc } = await home();
    expect(pc.names()).toEqual(['Groceries']);
    const phone = await Device.open('PHONE', cloud);
    await phone.run();
    expect(phone.flint.spaces().map(({ name }) => name)).toEqual(['', 'Home']);
    expect(phone.text()).toBe(GROCERIES);
    expect(phone.spaces.view).toMatchObject([
      { id: 's-home1', name: 'Home', account: ALEX, people: [], status: { phase: 'synced' } },
    ]);
    expect(phone.spaces.offers).toEqual([]);
    // There after a restart, and not added twice.
    const later = await Device.open('PHONE', cloud, ALEX, phone.kept);
    expect(later.spaces.view).toHaveLength(1);
    expect(later.text()).toBe(GROCERIES);
  });

  it('only offers one that is shared with people, until it is added', async () => {
    const { cloud } = await home([SAM]);
    const phone = await Device.open('PHONE', cloud);
    expect(phone.flint.spaces()).toHaveLength(1);
    expect(phone.spaces.offers).toMatchObject([{ space: 's-home1', name: 'Home', own: false }]);
    const [offer] = phone.spaces.offers;
    if (offer) await phone.spaces.add(offer);
    expect(phone.text()).toBe(GROCERIES);
    expect(phone.spaces.offers).toEqual([]);
    await phone.run();
    expect(phone.spaces.view).toMatchObject([{ people: ['Sam'], status: { phase: 'synced' } }]);
  });

  it('takes changes both ways, and never sends your pins and reminders to others', async () => {
    const { cloud, pc, linked, space } = await home([SAM]);
    const sam = await linked('SAM-PC', SAM);
    const phone = await Device.open('PHONE', cloud);
    const [offer] = phone.spaces.offers;
    if (offer) await phone.spaces.add(offer);
    await phone.flint.setPinned('mi01', true, NOW);
    await phone.flint.capture('Bread', 'gro1', NOW);
    await sam.flint.setDone('eg01', true, NOW);
    await settle(phone, sam, pc);
    for (const device of [phone, sam, pc]) {
      expect(device.text()).toContain('Bread');
      expect(device.text()).toMatch(/- \[x\] Eggs/);
    }
    expect(phone.flint.task('mi01', NOW)?.pinned).toBe(true);
    // Your other device has the pin, Sam doesn't, and the shared file never did.
    expect(pc.flint.task('mi01', NOW)?.pinned).toBe(true);
    expect(sam.flint.task('mi01', NOW)?.pinned).toBe(false);
    const shared = readSpaceArchive(cloud.content(space) ?? new Uint8Array(), codec);
    expect([...shared.lists.values()].join('')).not.toContain('pinned');
  });

  it('takes lists made, renamed, grouped and deleted elsewhere, into the space’s Trash', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    const { listId } = await pc.flint.newList('Chores', 'tasks', NOW, 's-home1');
    await pc.flint.renameList('gro1', 'Food');
    await pc.flint.newGroup('Flat', listId);
    await settle(pc, phone);
    // (Which groups there are and what is in them; their order is each device's own.)
    expect(phone.names().sort()).toEqual(pc.names().sort());
    expect(phone.names()).toContain('[Flat]');
    await phone.flint.deleteList('gro1', NOW);
    await phone.flint.deleteTask('none', NOW);
    await settle(phone, pc);
    expect(pc.names()).not.toContain('Food');
    expect((await pc.flint.trash()).map(({ title, space }) => [title, space])).toEqual([
      ['Food', 'Home'],
    ]);
  });

  it('gives a space a new name for everyone, from any device (D-229)', async () => {
    const { cloud, pc, linked } = await home([SAM]);
    const phone = await linked('PHONE', ALEX);
    const sam = await linked('SAM', SAM);
    await settle(pc, phone, sam);
    expect(phone.spaces.nameProblem('Home', 's-home1')).toBeNull();
    expect(phone.spaces.nameProblem('personal', 's-home1')).not.toBeNull();
    await expect(phone.spaces.rename('s-home1', '  ')).rejects.toThrow();
    await phone.spaces.rename('s-home1', 'Flat');
    await settle(phone, pc, sam);
    const names = (): (string | undefined)[] =>
      [phone, pc, sam].map((device) => device.spaces.view[0]?.name);
    expect(names()).toEqual(['Flat', 'Flat', 'Flat']);
    // Somebody else renames it back, and a new device sees that name.
    await sam.spaces.rename('s-home1', 'House');
    await settle(sam, phone, pc);
    expect(names()).toEqual(['House', 'House', 'House']);
    expect(phone.names()).toEqual(['Groceries']);
    const tablet = await Device.open('TABLET', cloud);
    expect(tablet.spaces.offers.map(({ name }) => name)).toEqual(['House']);
  });

  it('counts the conflicts in a space (D-229)', async () => {
    const { pc } = await home();
    expect(pc.spaces.view[0]?.conflicts).toBe(0);
    pc.kept.flint.set(
      'Spaces/Home/Plan.md',
      list(
        'pln1',
        'Walls\n\n> [!conflict] Also changed on ALEX-PC, 10 Mar 12:00 (the line above is PHONE’s)\n> White\n',
        'note',
      ),
    );
    const again = await Device.open('PC', (await home()).cloud, ALEX, pc.kept);
    expect(again.spaces.view[0]?.conflicts).toBe(1);
    expect([...again.spaces.conflicts]).toEqual(['pln1']);
  });

  it('leaves a list alone while it is typed in, and takes both changes after', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    phone.typing.add('gro1');
    await pc.flint.capture('Bread', 'gro1', NOW);
    await settle(pc, phone);
    expect(phone.text()).not.toContain('Bread');
    await phone.flint.capture('Tea', 'gro1', NOW);
    phone.typing.clear();
    await settle(phone, pc);
    for (const device of [phone, pc])
      for (const word of ['Bread', 'Tea']) expect(device.text()).toContain(word);
  });

  it('brings pictures, and never writes over one of that name', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    pc.kept.flint.bytes.set('Spaces/Home/attachments/tiles.png', new Uint8Array([1, 2, 3]));
    await pc.flint.capture('Look ![](attachments/tiles.png)', 'gro1', NOW);
    await settle(pc, phone);
    expect(phone.kept.flint.bytes.get('Spaces/Home/attachments/tiles.png')).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it('holds pictures back on mobile data, both ways, until Wi-Fi or Get now (D-224 Q3)', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    const at = (device: Device, name: string): Uint8Array | undefined =>
      device.kept.flint.bytes.get(`Spaces/Home/attachments/${name}`);
    const add = async (device: Device, name: string): Promise<void> => {
      device.kept.flint.bytes.set(`Spaces/Home/attachments/${name}`, new Uint8Array([1, 2, 3]));
      await device.flint.capture(`${name} ![](attachments/${name})`, 'gro1', NOW);
    };
    phone.may = { run: true, carry: false };
    await add(pc, 'tiles.png');
    await add(phone, 'lamp.png');
    await settle(pc, phone);
    // The text is there on both, the pictures are not.
    for (const device of [pc, phone]) {
      expect(device.text()).toContain('tiles.png');
      expect(device.text()).toContain('lamp.png');
    }
    expect([at(phone, 'tiles.png'), at(pc, 'lamp.png')]).toEqual([undefined, undefined]);
    expect(await phone.spaces.sync.filesSize('s-home1')).toBeGreaterThan(0);

    await phone.spaces.sync.getFiles('s-home1');
    expect(at(phone, 'tiles.png')).toBeDefined();
    await add(pc, 'door.png');
    await settle(pc, phone);
    expect([at(pc, 'lamp.png') === undefined, at(phone, 'door.png')]).toEqual([false, undefined]);

    // Wi-Fi: the next round has them, though nothing else changed.
    phone.may = { run: true, carry: true };
    await phone.spaces.sync.request('s-home1');
    expect(at(phone, 'door.png')).toBeDefined();
  });

  it('has them once with Get now, whatever comes of it, and never by itself after', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    const add = async (name: string): Promise<void> => {
      pc.kept.flint.bytes.set(`Spaces/Home/attachments/${name}`, new Uint8Array([1, 2, 3]));
      await pc.flint.capture(`${name} ![](attachments/${name})`, 'gro1', NOW);
      await settle(pc, phone);
    };
    const has = (name: string): boolean =>
      phone.kept.flint.bytes.has(`Spaces/Home/attachments/${name}`);
    phone.may = { run: true, carry: false };
    await add('one.png');
    // No round can begin: it isn't kept for a later one.
    phone.may = { run: false, carry: false };
    expect(await phone.spaces.sync.getFiles('s-home1')).toBe(false);
    phone.may = { run: true, carry: false };
    await settle(phone);
    expect(has('one.png')).toBe(false);
    // One that is cut off neither.
    phone.left = 3;
    expect(await phone.spaces.sync.getFiles('s-home1')).toBe(false);
    phone.left = Number.POSITIVE_INFINITY;
    await settle(phone);
    expect(has('one.png')).toBe(false);
    expect(await phone.spaces.sync.getFiles('s-home1')).toBe(true);
    expect(has('one.png')).toBe(true);
    await add('two.png');
    expect(has('two.png')).toBe(false);
  });

  it('loads a pictures file that can’t be read only once', async () => {
    const { cloud, pc, files } = await home();
    const phone = await Device.open('PHONE', cloud);
    await pc.flint.capture('Look ![](attachments/a.png)', 'gro1', NOW);
    await settle(pc, phone);
    const store = cloud.as(ALEX);
    const { revision } = await store.info(files);
    await store.write(files, new Uint8Array([1, 2, 3]), revision);
    phone.reads.length = 0;
    for (let round = 0; round < 4; round++) await phone.run();
    expect(phone.reads.filter((id) => id === files)).toHaveLength(1);
  });

  it('says of an account whose spaces are off that they don’t sync, not that it is broken', async () => {
    const { cloud } = await home();
    const phone = await Device.open('PHONE', cloud);
    phone.accounts = [];
    await phone.spaces.sync.reload();
    await phone.spaces.shown();
    expect(phone.spaces.view).toMatchObject([{ name: 'Home', account: ALEX, status: null }]);
    phone.accounts = [ALEX];
    await phone.spaces.sync.reload();
    await phone.run();
    expect(phone.spaces.view[0]?.status?.phase).toBe('synced');
  });

  it('syncs nothing while nothing may go, and all of it after', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    phone.may = { run: false, carry: false };
    await pc.flint.capture('Tea', 'gro1', NOW);
    await phone.flint.capture('Rice', 'gro1', NOW);
    await settle(pc, phone);
    expect(phone.text()).not.toContain('Tea');
    expect(pc.text()).not.toContain('Rice');
    expect(await phone.spaces.findMore()).toEqual([]);
    phone.may = { run: true, carry: true };
    await settle(pc, phone);
    for (const device of [pc, phone]) {
      expect(device.text()).toContain('Tea');
      expect(device.text()).toContain('Rice');
    }
  });

  it('keeps what is here when you are taken out of the space, and stops syncing it', async () => {
    const { cloud, linked, space } = await home([SAM]);
    const sam = await linked('SAM-PHONE', SAM);
    await cloud.as(ALEX).unshare([space], SAM);
    await sam.run();
    expect(sam.text()).toBe(GROCERIES);
    const link = await new PhoneSpaceData(sam.kept.sync, 's-home1').readLink();
    expect(link?.extra?.['ended']).toBeDefined();
    await sam.flint.capture('Only here', 'gro1', NOW);
    await sam.run();
    expect(sam.text()).toContain('Only here');
  });

  it('says that it is offline or signed out, and changes nothing', async () => {
    const { cloud } = await home();
    const phone = await Device.open('PHONE', cloud);
    phone.left = 0;
    await phone.run();
    expect(phone.spaces.view[0]?.status).toMatchObject({ phase: 'offline' });
    expect(phone.text()).toBe(GROCERIES);
  });

  it('arrives whole however often the connection is cut off, and loses nothing typed', async () => {
    for (let step = 0; step < 60; step++) {
      const { cloud, pc } = await home();
      const kept = nothing();
      const flint = await Workspace.open(kept.flint, NOW);
      void flint;
      const first = await Device.open('PHONE', cloud, ALEX, kept);
      await first.flint.capture('Typed here', 'gro1', NOW).catch(() => null);
      await pc.flint.capture('From the PC', 'gro1', NOW);
      await pc.run();
      first.left = step;
      await first.run();
      const done = first.left > 0;
      // Closed there: what it had written is what the next start finds.
      const later = await Device.open('PHONE', cloud, ALEX, kept);
      await settle(later, pc);
      for (const device of [later, pc])
        for (const word of ['Typed here', 'From the PC', 'Milk', 'Eggs'])
          expect(device.text()?.split(word), `${word}, cut off after ${step}`).toHaveLength(2);
      if (done) {
        expect(step).toBeGreaterThan(3);
        return;
      }
    }
    throw new Error('the round never ended');
  });

  it('ends alike whatever three devices of two people do (random)', async () => {
    const step = fc.record({
      who: fc.nat(2),
      kind: fc.constantFrom(
        'add',
        'done',
        'pin',
        'delete',
        'list',
        'rename',
        'group',
        'round',
        'cut',
      ),
      n: fc.nat(6),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 16 }), async (steps) => {
        const { cloud, pc, linked } = await home([SAM]);
        const sam = await linked('SAM-PC', SAM);
        const phone = await Device.open('PHONE', cloud);
        const [offer] = phone.spaces.offers;
        if (offer) await phone.spaces.add(offer);
        const devices = [phone, pc, sam];
        const added: string[] = [];
        let count = 0;
        for (const { who, kind, n } of steps) {
          const device = devices[who] ?? phone;
          const { flint } = device;
          const lists = flint.listInfos().filter(({ id }) => flint.spaceOf(id) === 's-home1');
          const some = lists[n % Math.max(1, lists.length)];
          const tasks = some ? (flint.list(some.id, NOW)?.items ?? []) : [];
          const task = tasks.flatMap((item) => (item.kind === 'task' ? [item.task.key] : []))[
            n % 3
          ];
          if (kind === 'round') await device.run();
          else if (kind === 'cut') {
            device.left = n;
            await device.run();
            device.left = Number.POSITIVE_INFINITY;
          } else if (kind === 'list')
            await flint.newList(`List ${++count}`, 'tasks', NOW, 's-home1');
          else if (kind === 'group') await flint.newGroup(`Group ${++count}`, some?.id, 's-home1');
          else if (!some) continue;
          else if (kind === 'add') {
            added.push(`Task${++count}x`);
            await flint.capture(added.at(-1) ?? '', some.id, NOW);
          } else if (kind === 'rename') await flint.renameList(some.id, `Named ${++count}`);
          else if (!task) continue;
          else if (kind === 'done') await flint.setDone(task, true, NOW);
          else if (kind === 'pin') await flint.setPinned(task, n % 2 === 0, NOW);
          else await flint.deleteTask(task, NOW);
        }
        await settle(...devices);
        // (Blank lines aside: a merge takes them for no change, so each keeps its own.)
        const plain = (text: string): string =>
          `${text
            .replace(/ \[pinned:: true\]/g, '')
            .replace(/\n\s*\n/g, '\n')
            .trimEnd()}\n`;
        const shown = (device: Device): string =>
          [...device.kept.flint.texts]
            .filter(([path]) => /^Spaces\/Home\/[^/]+\.md$/.test(path))
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([path, text]) => `${path}\n${plain(text)}`)
            .join('\n');
        expect(shown(pc)).toBe(shown(phone));
        expect(shown(sam)).toBe(shown(phone));
        // Everything added is in the lists or in someone's Trash.
        const everywhere = devices
          .flatMap((device) => [...device.kept.flint.texts.values()])
          .join('\n');
        for (const word of added) expect(everywhere).toContain(word);
        // Nothing of the space ever reached anyone's own lists.
        for (const device of devices)
          expect(device.flint.syncEntries().map(({ listId }) => listId)).toEqual(['inbox']);
      }),
      { numRuns: Math.max(60, Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 2000) / 20)) },
    );
  }, 120_000);
});

describe('a space that couldn’t be read, or is added again (SPACE-11)', () => {
  it('starts afresh when it is added again: nothing reads as deleted', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    await settle(phone, pc);
    // Its folder is gone, what was synced of it is still known.
    const kept = nothing();
    for (const [path, text] of phone.kept.sync.texts) kept.sync.set(path, text);
    for (const [path, bytes] of phone.kept.sync.bytes) kept.sync.bytes.set(path, bytes);
    const again = await Device.open('PHONE', cloud, ALEX, kept);
    await settle(again, pc);
    expect(again.names()).toEqual(['Groceries']);
    expect(pc.names()).toEqual(['Groceries']);
  });

  it('is left alone while its file can’t be read, and never made a second time', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    await settle(phone, pc);
    const { flint } = phone.kept;
    const read = flint.read.bind(flint);
    flint.read = (path) =>
      path.endsWith('space.json') ? Promise.resolve({ kind: 'unreadable' }) : read(path);
    const again = await Device.open('PHONE', cloud, ALEX, phone.kept);
    await settle(again, pc);
    expect(again.flint.spaces()).toHaveLength(1);
    expect([...flint.texts.keys()].filter((path) => path.startsWith('Spaces/Home 2'))).toEqual([]);
    flint.read = read;
    const later = await Device.open('PHONE', cloud, ALEX, phone.kept);
    await settle(later, pc);
    expect(later.names()).toEqual(['Groceries']);
    expect(pc.names()).toEqual(['Groceries']);
  });

  it('syncs nothing while its folder can’t be listed, or lists less than there is', async () => {
    const { cloud, pc } = await home();
    const phone = await Device.open('PHONE', cloud);
    await settle(phone, pc);
    const { flint } = phone.kept;
    const listing = flint.list.bind(flint);
    flint.list = (path) =>
      path === 'Spaces/Home' ? Promise.reject(new Error('I/O error')) : listing(path);
    await settle(phone, pc);
    const again = await Device.open('PHONE', cloud, ALEX, phone.kept);
    await settle(again, pc);
    expect(pc.names()).toEqual(['Groceries']);
    // Empty at the start, whole after it.
    flint.list = (path) => (path === 'Spaces/Home' ? Promise.resolve([]) : listing(path));
    const empty = await Device.open('PHONE', cloud, ALEX, phone.kept);
    flint.list = listing;
    await settle(empty, pc);
    expect(pc.names()).toEqual(['Groceries']);
  });

  it('knows a list by its own ID when your own lists have one with the same', async () => {
    const { pc, sam, phone } = await (async () => {
      const { cloud, pc: first, linked } = await home([SAM]);
      const other = await linked('SAM-PC', SAM);
      const kept = nothing();
      // What the PC moved into the space stays here in your own lists too.
      kept.flint.set('Groceries.md', GROCERIES);
      const device = await Device.open('PHONE', cloud, ALEX, kept);
      const [offer] = device.spaces.offers;
      if (offer) await device.spaces.add(offer);
      return { pc: first, sam: other, phone: device };
    })();
    await pc.flint.newGroup('Food', 'gro1', 's-home1');
    await settle(pc, phone, sam);
    await phone.flint.newGroup('Other', undefined, 's-home1');
    await settle(phone, pc, sam);
    const food = (device: Device) =>
      device.flint.syncGroups('s-home1').find(({ name }) => name === 'Food')?.lists;
    expect([food(phone), food(pc), food(sam)]).toEqual([['gro1'], ['gro1'], ['gro1']]);

    // What your own sync asks before a copy that moved there on another device goes (D-224 Q5).
    const side = new PhoneSide({ workspace: phone.flint, device: 'x', typing: () => false });
    expect(side.arrived('s-home1', 'gro1')).toBe(true);
    expect(side.arrived('s-home1', 'inbox')).toBe(false);
    expect(side.arrived('s-nowhere', 'gro1')).toBe(false);
    expect(side.elsewhere('gro1')).toBe(false);

    const milk = phone.flint.search('milk', NOW).tasks.map(({ id }) => id);
    expect(new Set(milk).size).toBe(2);
    const shared = milk.find((key) => key.includes('Home')) ?? '';
    // One task, one alarm; and one known by a list that is gone is still found.
    const at = { year: 2026, month: 3, day: 11, hour: 9, minute: 0, second: 0 };
    for (const key of milk) await phone.flint.setReminder(key, at, NOW);
    expect(phone.flint.reminders(NOW)).toHaveLength(1);
    // Done in your old copy only, it still rings for the space's.
    await phone.flint.setDone('mi01', true, NOW);
    expect(phone.flint.reminders(NOW)).toMatchObject([{ listName: 'Groceries' }]);
    await phone.flint.undo(NOW);
    for (const key of milk) await phone.flint.setReminder(key, null, NOW);
    await phone.flint.setDone(shared, true, NOW);
    expect(phone.text()).toContain('[x] Milk');
    expect(phone.kept.flint.texts.get('Groceries.md')).toContain('[ ] Milk');
    expect(phone.flint.task(shared, NOW)).toMatchObject({ done: true, space: 'Home' });
    await phone.flint.undo(NOW);
    expect(phone.text()).toContain('[ ] Milk');
  });
});

describe('moving a list between spaces (SPACE-07, D-224 Q4)', () => {
  const PLANS = list(
    'pla1',
    '- [ ] Boat [pinned:: true] [id:: bo01]\n    ![](attachments/boat.png)\n',
  );
  /** Alex's phone and PC, and Sam's PC, with "Home"; "Plans" is in the phone's own lists. */
  const three = async () => {
    const { cloud, pc, linked } = await home([SAM]);
    const sam = await linked('SAM-PC', SAM);
    const kept = nothing();
    kept.flint.set('Plans.md', PLANS);
    kept.flint.bytes.set('attachments/boat.png', new Uint8Array([1, 2, 3]));
    const phone = await Device.open('PHONE', cloud, ALEX, kept);
    const [offer] = phone.spaces.offers;
    if (offer) await phone.spaces.add(offer);
    return { cloud, pc, sam, phone, kept };
  };
  const inTrash = (device: Device): string[] =>
    [...device.kept.flint.texts.keys()].filter((path) => path.includes('/trash/'));
  const personal = (device: Device): string[] =>
    device.flint.listsView().items.map((item) => (item.kind === 'list' ? item.list.name : ''));

  it('shares it once Undo is gone, with its pictures and without your pins', async () => {
    const { pc, sam, phone } = await three();
    const done = await phone.moves.move('pla1', 's-home1', NOW);
    expect(done).toMatchObject({ listId: 'pla1', label: 'Shared with Sam · in Home' });
    expect(phone.told).toEqual(['stop pla1, in personal', 'after pla1: left']);
    expect(phone.names()).toEqual(['Groceries', 'Plans']);
    await settle(phone, sam);
    expect(sam.names()).toEqual(['Groceries']);
    clock.ahead = MOVE_UNDO_MS;
    await settle(phone, sam, pc);
    expect(sam.names()).toEqual(['Groceries', 'Plans']);
    expect(sam.text('Plans')).toContain('Boat');
    expect(sam.text('Plans')).not.toContain('pinned');
    expect(sam.kept.flint.bytes.has('Spaces/Home/attachments/boat.png')).toBe(true);
    expect(pc.text('Plans')).toContain('pinned');
    expect(personal(phone)).toEqual([]);
  });

  it('reaches nobody when it is undone, and syncs with your own lists again', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('pla1', 's-home1', NOW);
    // (A round that was asked for meanwhile, too.)
    await phone.run();
    expect(await phone.flint.undo(NOW)).toBe(true);
    expect(phone.told.at(-1)).toBe('after pla1: syncs again');
    expect(phone.kept.flint.texts.get('Plans.md')).toBe(PLANS);
    clock.ahead = 10 * MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(sam.names()).toEqual(['Groceries']);
    expect(phone.names()).toEqual(['Groceries']);
    // As if it had never been there: moved in again, it is the same list.
    expect((await phone.moves.move('pla1', 's-home1', NOW))?.listId).toBe('pla1');
  });

  it('is finished at the next start when Android closed Flint while it waited', async () => {
    const { cloud, sam, phone, kept } = await three();
    await phone.moves.move('pla1', 's-home1', NOW);
    clock.ahead = MOVE_UNDO_MS;
    const again = await Device.open('PHONE', cloud, ALEX, kept);
    await settle(again, sam);
    expect(sam.names()).toEqual(['Groceries', 'Plans']);
    await again.moves.move('gro1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    const third = await Device.open('PHONE', cloud, ALEX, kept);
    await settle(third, sam);
    // Taken out: Sam keeps a copy, and nothing went to anyone's Trash.
    expect(sam.text()).toContain('Milk');
    expect([...inTrash(sam), ...inTrash(third)]).toEqual([]);
  });

  it('stays unshared while Undo shows, however long your own sync took before', async () => {
    const { sam, phone } = await three();
    phone.ownRun = () => Promise.resolve(void (clock.ahead += 20_000));
    await phone.moves.move('pla1', 's-home1', NOW);
    clock.ahead += 5_000;
    await settle(phone, sam);
    expect(sam.names()).toEqual(['Groceries']);
    await phone.flint.undo(NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(sam.names()).toEqual(['Groceries']);
    // Its picture went back with it: nothing of it is left in the space's folder.
    expect(phone.kept.flint.bytes.has('Spaces/Home/attachments/boat.png')).toBe(false);
    expect(phone.kept.flint.bytes.has('attachments/boat.png')).toBe(true);
  });

  it('undoes taking it out in time, however long your own sync takes then', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    clock.ahead += 5_000;
    phone.ownRun = async () => {
      clock.ahead += 60_000;
      await phone.run();
    };
    await phone.flint.undo(NOW);
    clock.ahead += MOVE_UNDO_MS;
    await phone.flint.capture('Tea', 'gro1', NOW);
    await settle(phone, sam);
    expect(phone.names()).toEqual(['Groceries']);
    expect(sam.text()).toContain('Tea');
    expect(inTrash(sam)).toEqual([]);
  });

  it('deletes it for everyone when it is deleted right after such an Undo', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    await phone.flint.undo(NOW);
    await phone.flint.deleteList('gro1', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(sam.names()).toEqual([]);
    expect(inTrash(sam)).toHaveLength(1);
  });

  it('is never taken for deleted when a round is under way as it leaves', async () => {
    for (let steps = 0; steps < 60; steps += 2) {
      clock.ahead = 0;
      const { sam, phone } = await three();
      await phone.flint.capture('Tea', 'gro1', NOW);
      phone.spaces.sync.accountGap(ALEX);
      for (let step = 0; step < steps; step++) await Promise.resolve();
      await phone.moves.move('gro1', 'personal', NOW);
      await phone.spaces.sync.idle();
      clock.ahead += MOVE_UNDO_MS;
      await settle(phone, sam);
      expect(inTrash(sam), `after ${steps} steps`).toEqual([]);
      expect(sam.text()).toContain('Milk');
    }
  });

  it('records two lists taken out one right after the other', async () => {
    const { sam, phone } = await three();
    await phone.flint.newList('Chores', 'tasks', NOW, 's-home1');
    const chores = phone.flint.listInfos().find(({ name }) => name === 'Chores')?.id ?? '';
    await phone.flint.capture('Lamp', chores, NOW);
    await settle(phone, sam);
    await phone.moves.move('gro1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    const round = phone.run();
    await phone.moves.move(chores, 'personal', NOW);
    await round;
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(inTrash(sam)).toEqual([]);
    expect(sam.names().sort()).toEqual(['Chores', 'Groceries']);
  });

  it('waits for pictures that aren’t here yet, and brings them once they are', async () => {
    const { pc, sam, phone } = await three();
    pc.kept.flint.bytes.set('Spaces/Home/attachments/tiles.png', new Uint8Array([4, 5]));
    await pc.flint.capture('Look ![](attachments/tiles.png)', 'gro1', NOW);
    phone.may = { run: true, carry: false };
    await settle(pc, phone);
    phone.flint.filesLate = () => (phone.may.carry ? null : 'It waits for Wi-Fi');
    const look = phone.flint.list('gro1', NOW)?.items[0];
    const task = look?.kind === 'task' ? look.task.key : '';
    await expect(phone.moves.move('gro1', 'personal', NOW)).rejects.toThrow('waits for Wi-Fi');
    await expect(phone.flint.moveTo(task, 'inbox', NOW)).rejects.toThrow('waits for Wi-Fi');
    expect(phone.names()).toEqual(['Groceries']);
    expect(await sam.flint.missingFiles('gro1')).toEqual([]);
    phone.may = { run: true, carry: true };
    await phone.moves.move('gro1', 'personal', NOW);
    expect(phone.kept.flint.bytes.has('attachments/tiles.png')).toBe(true);
  });

  it('keeps both pictures of one name', async () => {
    const { phone } = await three();
    phone.kept.flint.bytes.set('Spaces/Home/attachments/boat.png', new Uint8Array([9, 9, 9]));
    await phone.moves.move('pla1', 's-home1', NOW);
    const [name] = /boat-[a-z0-9]+\.png/.exec(phone.text('Plans') ?? '') ?? [];
    const { bytes } = phone.kept.flint;
    expect(bytes.get(`Spaces/Home/attachments/${name ?? ''}`)).toEqual(new Uint8Array([1, 2, 3]));
    expect(bytes.get('Spaces/Home/attachments/boat.png')).toEqual(new Uint8Array([9, 9, 9]));
    await phone.flint.undo(NOW);
    expect(phone.kept.flint.texts.get('Plans.md')).toContain('Boat');
    expect(await phone.flint.missingFiles('pla1')).toEqual([]);
  });

  it('brings a list back that another took out and in again, beside your own old copy', async () => {
    const { cloud, pc, linked } = await home([SAM]);
    const sam = await linked('SAM-PC', SAM);
    const kept = nothing();
    kept.flint.set('Groceries.md', GROCERIES);
    const phone = await Device.open('PHONE', cloud, ALEX, kept);
    const [offer] = phone.spaces.offers;
    if (offer) await phone.spaces.add(offer);
    await settle(phone, sam);
    await sam.moves.move('gro1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(sam, phone, pc);
    await sam.moves.move('gro1', 's-home1', NOW);
    await sam.flint.capture(
      'Bananas',
      sam.flint.listInfos().find((each) => each.space)?.id ?? '',
      NOW,
    );
    clock.ahead += MOVE_UNDO_MS;
    await settle(sam, phone, pc);
    expect(phone.text()).toContain('Bananas');
    expect(phone.names()).toContain('Groceries (not shared)');
    expect(phone.kept.flint.texts.get('Groceries.md')).toBe(GROCERIES);
  });

  it('keeps the others’ copies when it goes out, back by hand, and out again at once', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    await phone.moves.move('gro1', 's-home1', NOW);
    // It was never away for them: nothing has to wait, and nothing is recorded.
    await sam.flint.capture('Tea', 'gro1', NOW);
    clock.ahead += 1_000;
    await phone.run();
    await phone.moves.move('gro1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(inTrash(sam)).toEqual([]);
    expect(sam.text()).toContain('Milk');
  });

  it('is new in each space it only passed through', async () => {
    const { phone } = await three();
    phone.kept.flint.set(
      'Spaces/Work/.flint/space.json',
      JSON.stringify({ flint: 1, id: 's-work1', name: 'Work' }),
    );
    const again = await Device.open('PHONE', new FakeSpaceStore(), ALEX, phone.kept);
    await again.moves.move('pla1', 's-home1', NOW);
    await again.moves.move('pla1', 's-work1', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await again.run();
    const data = new PhoneSpaceData(again.kept.sync, 's-home1');
    expect(await data.readMeta('removed.json')).toBeNull();
    expect((await data.readUnsharing()).size).toBe(0);
  });

  it('is not seen by a round that reads the lists the moment before it goes back', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('pla1', 's-home1', NOW);
    const { flint } = phone.kept;
    const rename = flint.rename.bind(flint);
    let seen: unknown = null;
    flint.rename = async (from, to) => {
      // Right before its file leaves.
      if (to === 'Plans.md')
        seen = await new PhoneSpace({
          workspace: phone.flint,
          space: 's-home1',
          data: new PhoneSpaceData(phone.kept.sync, 's-home1'),
          typing: () => false,
          now: () => NOW.getTime() + clock.ahead,
        })
          .lists()
          .then(
            (lists) => [...lists.keys()],
            (error: unknown) => (error as { problem?: string }).problem,
          );
      return rename(from, to);
    };
    await phone.flint.undo(NOW);
    expect(seen).toBe('waiting');
    await settle(phone, sam);
    expect(sam.names()).toEqual(['Groceries']);
  });

  it('says that it moved when only the second note of it can’t be written', async () => {
    const { sam, phone } = await three();
    const { sync } = phone.kept;
    const write = sync.write.bind(sync);
    let writes = 0;
    sync.write = (path, text) =>
      path.endsWith('unsharing.json') && ++writes > 1
        ? Promise.reject(new Error('full'))
        : write(path, text);
    clock.ahead += 1;
    phone.ownRun = () => Promise.resolve(void (clock.ahead += 1));
    expect(await phone.moves.move('gro1', 'personal', NOW)).toMatchObject({ listId: 'gro1' });
    sync.write = write;
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(sam.text()).toContain('Milk');
    expect(inTrash(sam)).toEqual([]);
  });

  it('gets its own IDs back when a move that gave it new ones is undone', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('pla1', 's-home1', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    await phone.moves.move('pla1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    const before = phone.kept.flint.texts.get('Plans.md');
    const back = await phone.moves.move('pla1', 's-home1', NOW);
    expect(back?.listId).not.toBe('pla1');
    await phone.flint.undo(NOW);
    expect(phone.kept.flint.texts.get('Plans.md')).toBe(before);
    expect(phone.told.at(-1)).toBe('after pla1: syncs again');
  });

  it('refuses a second file of a list the space has already', async () => {
    const { phone } = await three();
    phone.kept.flint.set('Old food.md', GROCERIES);
    const again = await Device.open('PHONE', new FakeSpaceStore(), ALEX, phone.kept);
    expect(again.moves.problem('gro1', 's-home1')).toBe('Home has this list already');
  });

  it('makes no list for a task whose picture is still to come', async () => {
    const { phone } = await three();
    await phone.flint.capture('Look ![](attachments/none.png)', 'gro1', NOW);
    phone.flint.filesLate = () => 'It waits for Wi-Fi';
    const look = phone.flint.list('gro1', NOW)?.items[0];
    const key = look?.kind === 'task' ? look.task.key : '';
    await expect(phone.flint.moveTo(key, { newList: 'Later' }, NOW)).rejects.toThrow('Wi-Fi');
    expect(personal(phone)).not.toContain('Later');
  });

  it('changes nothing when the phone is full', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    const before = phone.kept.flint.texts.get('Groceries.md');
    const { flint } = phone.kept;
    const write = flint.write.bind(flint);
    flint.write = (path, text) =>
      path.startsWith('Spaces/Home/Gro') ? Promise.reject(new Error('full')) : write(path, text);
    await expect(phone.moves.move('gro1', 's-home1', NOW)).rejects.toThrow('full');
    flint.write = write;
    expect(flint.texts.get('Groceries.md')).toBe(before);
    expect(phone.names()).toEqual([]);
    expect(phone.told.at(-1)).toBe('after gro1: syncs again');
  });

  it('leaves the others their copies when it is taken out, once Undo is gone', async () => {
    const { pc, sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    expect(phone.kept.flint.texts.get('Groceries.md')).toContain('Milk');
    await settle(phone, sam);
    await sam.flint.capture('Tea', 'gro1', NOW);
    clock.ahead = MOVE_UNDO_MS;
    await settle(phone, sam, pc);
    for (const device of [sam, pc]) {
      expect(device.text()).toContain('Milk');
      expect(inTrash(device)).toEqual([]);
    }
    // It no longer syncs: what one of them adds stays with them.
    await sam.flint.capture('Rice', 'gro1', NOW);
    await settle(sam, phone, pc);
    expect(phone.kept.flint.texts.get('Groceries.md')).not.toContain('Rice');
    // Back in the space it is a fresh list beside their copies.
    const back = await phone.moves.move('gro1', 's-home1', NOW);
    expect(back?.listId).not.toBe('gro1');
    clock.ahead += MOVE_UNDO_MS;
    await settle(phone, sam);
    expect(sam.flint.listInfos().map(({ id }) => id)).toEqual(
      expect.arrayContaining(['gro1', back?.listId]),
    );
  });

  it('takes nothing out for the others when that is undone', async () => {
    const { sam, phone } = await three();
    await phone.moves.move('gro1', 'personal', NOW);
    await phone.run();
    await phone.flint.undo(NOW);
    clock.ahead = MOVE_UNDO_MS;
    await sam.flint.capture('Tea', 'gro1', NOW);
    await settle(phone, sam);
    expect(phone.text()).toContain('Tea');
    expect(phone.names()).toEqual(['Groceries']);
  });

  it('refuses what can’t move, and changes nothing', async () => {
    const { phone } = await three();
    await phone.flint.newList('Groceries', 'tasks', NOW);
    const own = phone.flint.listInfos().find((each) => each.name === 'Groceries' && !each.space);
    const before = JSON.stringify([...phone.kept.flint.texts]);
    const problems = [
      phone.moves.problem('inbox', 's-home1'),
      phone.moves.problem(own?.id ?? '', 's-home1'),
    ];
    expect(problems).toEqual(['Inbox stays in Personal', 'Home has one named Groceries']);
    await expect(phone.moves.move(own?.id ?? '', 's-home1', NOW)).rejects.toThrow('Home has one');
    expect(JSON.stringify([...phone.kept.flint.texts])).toBe(before);
    expect(phone.told).toEqual([]);
  });

  it('takes a lock off on the way into a space, and Undo puts it back', async () => {
    const { phone } = await three();
    const { listId } = await phone.flint.newList('Diary', 'note', NOW);
    await phone.flint.lockNote(listId, true, NOW);
    await phone.moves.move(listId, 's-home1', NOW);
    expect(phone.flint.isLocked(listId)).toBe(false);
    await phone.flint.undo(NOW);
    expect(phone.flint.isLocked(listId)).toBe(true);
  });

  it('never reads as deleted in your own sync, on the phone or on your PC', async () => {
    const { phone } = await three();
    const drive = new FakeDrive();
    const own = async (device: Device): Promise<SyncService> => {
      const service = new SyncService({
        store: new SyncStore(device.kept.sync),
        local: new PhoneSide({ workspace: device.flint, device: 'x', typing: () => false }),
        places: {
          google: { drive: () => drive.as(), signIn: () => Promise.resolve(ALEX) },
          microsoft: { drive: () => drive.as(), signIn: () => Promise.resolve(null) },
        },
        folderName: 'Flint',
        app: { name: 'Flint for Android', version: '1.4.0' },
      });
      await service.load();
      await service.connect();
      await service.setMode('everything');
      await service.request();
      return service;
    };
    const sync = await own(phone);
    const pc = await Device.open('PC2', new FakeSpaceStore(), ALEX);
    const pcSync = await own(pc);
    expect(personal(pc)).toContain('Plans');
    const moves = new SpaceMoves({
      workspace: phone.flint,
      files: phone.kept.sync,
      spaces: phone.spaces,
      sync,
    });
    // A run is under way while it moves.
    const running = sync.request();
    await moves.move('pla1', 's-home1', NOW);
    await running;
    for (let round = 0; round < 3; round++) await Promise.all([sync.request(), pcSync.request()]);
    expect(personal(pc)).toContain('Plans');
    expect([...inTrash(pc), ...inTrash(phone)]).toEqual([]);
    expect(drive.contents().has('Plans')).toBe(true);
    expect(personal(phone)).not.toContain('Plans');
    // Undone, it syncs as before.
    await phone.flint.undo(NOW);
    await phone.flint.capture('Sails', 'pla1', NOW);
    for (let round = 0; round < 3; round++) await Promise.all([sync.request(), pcSync.request()]);
    expect(pc.kept.flint.texts.get('Plans.md')).toContain('Sails');
    sync.setFront(false);
  });

  it('loses nothing anyone saw, and shares nothing undone, whatever happens (random)', async () => {
    const step = fc.record({
      who: fc.nat(2),
      kind: fc.constantFrom(
        'in',
        'out',
        'undo',
        'add',
        'wait',
        'round',
        'under way',
        'cut',
        'closed',
      ),
      n: fc.nat(6),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 18 }), async (steps) => {
        clock.ahead = 0;
        const { cloud, pc, linked } = await home([SAM]);
        const sam = await linked('SAM-PC', SAM);
        const phone = await Device.open('PHONE', cloud);
        const [offer] = phone.spaces.offers;
        if (offer) await phone.spaces.add(offer);
        const devices = [phone, pc, sam];
        const people = [ALEX, ALEX, SAM];
        const names = ['PHONE', 'PC', 'SAM-PC'];
        const visible = (device: Device): string =>
          [...device.kept.flint.texts]
            .filter(([path]) => /^(Spaces\/Home\/)?[^/.]+(\.md| \(.*\)\.md)$/.test(path))
            .map(([, text]) => text)
            .join('\n');
        const words: string[] = [];
        const seen = devices.map(() => new Set<string>());
        const look = (): void =>
          devices.forEach((device, index) => {
            const text = visible(device);
            for (const word of words) if (text.includes(word)) seen[index]?.add(word);
          });
        let count = 0;
        /** Moved in and undone before it could go up: nobody else may ever see it. */
        const secret = new Map<string, number>();
        const last = new Map<number, { readonly word: string | null; readonly due: number }>();
        for (const { who, kind, n } of steps) {
          const device = devices[who];
          if (!device) continue;
          const { flint } = device;
          const inHome = flint.listInfos().filter(({ id }) => flint.spaceOf(id) === 's-home1');
          const some = inHome[n % Math.max(1, inHome.length)];
          if (kind === 'wait') clock.ahead += MOVE_UNDO_MS;
          else if (kind === 'round') await device.run();
          else if (kind === 'under way') {
            // Not waited for: what comes next happens in the middle of it.
            device.spaces.sync.accountGap(people[who] ?? ALEX);
            for (let step = 0; step < n * 9; step++) await Promise.resolve();
          } else if (kind === 'cut') {
            device.left = n;
            await device.run();
            device.left = Number.POSITIVE_INFINITY;
          } else if (kind === 'closed') {
            await device.spaces.sync.stop();
            devices[who] = await Device.open(names[who] ?? '', cloud, people[who], device.kept);
            last.delete(who);
          } else if (kind === 'in') {
            const word = `Word${++count}x`;
            words.push(word);
            const { listId } = await flint.newList(`Own ${count}`, 'tasks', NOW);
            await flint.capture(word, listId, NOW);
            device.ownRun = () => Promise.resolve(void (clock.ahead += n * 2_000));
            await device.moves.move(listId, 's-home1', NOW);
            last.set(who, { word, due: clock.ahead + MOVE_UNDO_MS });
          } else if (kind === 'undo') {
            const move = last.get(who);
            // (The bar is gone by then.)
            if (!move || move.due <= clock.ahead) continue;
            last.delete(who);
            const done = await flint.undo(NOW).catch(() => false);
            if (done && move.word !== null) secret.set(move.word, who);
          } else if (!some) continue;
          else if (kind === 'add') {
            words.push(`Word${++count}x`);
            await flint.capture(words.at(-1) ?? '', some.id, NOW);
            last.delete(who);
          } else if (device.moves.problem(some.id, 'personal') === null) {
            await device.moves.move(some.id, 'personal', NOW);
            last.set(who, { word: null, due: clock.ahead + MOVE_UNDO_MS });
          }
          look();
        }
        clock.ahead += MOVE_UNDO_MS;
        await settle(...devices);
        look();
        devices.forEach((device, index) => {
          const text = visible(device);
          for (const word of seen[index] ?? []) expect(text).toContain(word);
          expect(inTrash(device)).toEqual([]);
          for (const [word, who] of secret) if (who !== index) expect(text).not.toContain(word);
        });
      }),
      { numRuns: Math.max(60, Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 2000) / 20)) },
    );
  }, 120_000);
});

describe('a list moved between spaces, on your other devices (D-224 Q5)', () => {
  /** Alex's phone and PC with "Home" (Sam is in it) and "Work" (only Alex); "Plans" is in Home. */
  const both = async () => {
    const { cloud, pc, linked, space } = await home([SAM]);
    const sam = await linked('SAM-PC', SAM);
    const mine = cloud.as(ALEX);
    const files = await mine.create(
      'Work.flintfiles',
      FILES_MIME_TYPE,
      writeFilesArchive({ index: new Map(), data: new Map() }, codec),
    );
    const meta = JSON.stringify({ flint: 1, id: 's-work1', name: 'Work', files: files.id });
    const work = await mine.create(
      'Work.flintspace',
      SPACE_MIME_TYPE,
      writeSpaceArchive({ lists: new Map(), meta: new Map([['space.json', meta]]) }, codec),
    );
    const again = async (device: Device, name: string): Promise<Device> => {
      device.kept.flint.set('Spaces/Work/.flint/space.json', meta);
      await new PhoneSpaceData(device.kept.sync, 's-work1').writeLink({
        space: 's-work1',
        provider: 'google',
        account: ALEX,
        fileId: work.id,
        filesId: files.id,
      });
      return Device.open(name, cloud, ALEX, device.kept);
    };
    const phoneFirst = await Device.open('PHONE', cloud);
    const [offer] = phoneFirst.spaces.offers;
    if (offer) await phoneFirst.spaces.add(offer);
    const phone = await again(phoneFirst, 'PHONE');
    const desk = await again(pc, 'PC');
    await settle(phone, desk, sam);
    return { cloud, sam, phone, pc: desk, space };
  };
  const at = (device: Device, space: string, name = 'Groceries'): string | undefined =>
    device.kept.flint.texts.get(`Spaces/${space}/${name}.md`);
  const trash = (device: Device): string[] =>
    [...device.kept.flint.texts.keys()].filter((path) => path.includes('/trash/'));
  const later = async (...devices: readonly Device[]): Promise<void> => {
    clock.ahead += MOVE_UNDO_MS;
    await settle(...devices);
  };

  it('leaves the space it was in there too, and stays with the others in it', async () => {
    const { phone, pc, sam } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone, pc, sam);
    expect([at(pc, 'Work') !== undefined, at(pc, 'Home')]).toEqual([true, undefined]);
    expect(trash(pc)).toHaveLength(1);
    expect(at(sam, 'Home')).toContain('Milk');
    expect(trash(sam)).toEqual([]);
    // Back again, with new IDs, and on: never a second one of it.
    const back = await phone.moves.move('gro1', 's-home1', NOW);
    expect(back?.listId).not.toBe('gro1');
    await later(phone, pc, sam);
    expect([at(pc, 'Work'), at(pc, 'Home') !== undefined]).toEqual([undefined, true]);
    expect(trash(pc)).toHaveLength(2);
  });

  it('stays until the list is there, and goes then', async () => {
    const { phone, pc } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    clock.ahead += MOVE_UNDO_MS;
    await phone.spaces.sync.request('s-home1');
    // The PC hears of Home first.
    pc.spaces.sync.accountGap('nobody');
    await pc.spaces.sync.request('s-home1');
    await pc.spaces.sync.request('s-home1');
    expect(at(pc, 'Home')).toContain('Milk');
    await settle(phone, pc);
    expect([at(pc, 'Home'), at(pc, 'Work') !== undefined]).toEqual([undefined, true]);
  });

  it('stays when it says something the moved list doesn’t', async () => {
    const { phone, pc } = await both();
    // Up from the PC, and not seen by the phone yet.
    await pc.flint.capture('Tea', 'gro1', NOW);
    await pc.run();
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone, pc);
    await later(phone, pc);
    expect(at(phone, 'Work')).not.toContain('Tea');
    expect(at(pc, 'Home')).toContain('Tea');
    expect(trash(pc)).toEqual([]);
  });

  it('goes when it was changed where it went, or was tidied by hand there', async () => {
    const { phone, pc } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await phone.flint.setDone('mi01', true, NOW);
    await phone.flint.deleteTask('eg01', NOW);
    await later(phone, pc);
    expect([at(pc, 'Home'), at(pc, 'Work')?.includes('[x] Milk')]).toEqual([undefined, true]);
  });

  it('cleans up one from before this, when nothing in it would be missing', async () => {
    const { phone, pc, sam } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    // (A phone that doesn't write where it went.)
    phone.kept.sync.texts.delete('spaces/s-home1/moved.json');
    await later(phone, pc, sam);
    expect([at(pc, 'Home'), at(pc, 'Work') !== undefined]).toEqual([undefined, true]);
    expect(at(sam, 'Home')).toContain('Milk');
  });

  it('is nobody’s business but yours: what another takes out stays with you', async () => {
    const { phone, pc, sam } = await both();
    await sam.moves.move('gro1', 'personal', NOW);
    await later(sam, phone, pc);
    for (const device of [phone, pc]) {
      expect(at(device, 'Home')).toContain('Milk');
      expect(trash(device)).toEqual([]);
    }
    // And where you moved a list is in no file the others can read.
    const mine = await both();
    await mine.phone.moves.move('gro1', 's-work1', NOW);
    await later(mine.phone);
    const { content } = await mine.cloud.as(SAM).read(mine.space);
    const { meta } = readSpaceArchive(content, codec);
    expect(meta.get('removed.json')).toContain('gro1');
    expect([...meta.values()].join('\n')).not.toContain('s-work1');
  });

  it('goes to your own lists: once your own drive brings it, and not before', async () => {
    const { phone, pc } = await both();
    await phone.moves.move('gro1', 'personal', NOW);
    await later(phone, pc);
    expect(at(pc, 'Home')).toContain('Milk');
    pc.offers.add('gro1');
    await settle(pc);
    expect(at(pc, 'Home')).toBeUndefined();
    expect(trash(pc)).toHaveLength(1);
  });

  it('stays when you restore it from the Trash', async () => {
    const { phone, pc } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone, pc);
    const [item] = await pc.flint.trash();
    expect(item?.title).toBe('Groceries');
    await pc.flint.restore(item?.file ?? '', NOW);
    await later(phone, pc);
    await later(phone, pc);
    expect(at(pc, 'Home')).toContain('Milk');
  });

  it('stays with a reminder set on it that the phone hadn’t seen', async () => {
    const { phone, pc } = await both();
    const tomorrow = { year: 2026, month: 3, day: 11, hour: 9, minute: 0, second: 0 };
    await pc.flint.setReminder('mi01', tomorrow, NOW);
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone, pc);
    await later(phone, pc);
    expect(at(pc, 'Home')).toContain('reminder');
    expect(pc.flint.reminders(NOW)).toHaveLength(1);
  });

  it('is found where the list went on to, though the PC was off all the while', async () => {
    const { phone, pc } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone);
    const back = await phone.moves.move('gro1', 's-home1', NOW);
    await later(phone);
    await later(phone, pc);
    // One list in Home, the new one, and no old copy beside it.
    expect(pc.flint.listInfos().filter(({ name }) => name.startsWith('Groceries'))).toMatchObject([
      { id: back?.listId },
    ]);
  });

  it('doesn’t keep two devices writing when one has an older Flint', async () => {
    const { cloud, phone } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await later(phone);
    const mine = cloud.as(ALEX);
    const { mineId } = (await new PhoneSpaceData(phone.kept.sync, 's-home1').readLink()) ?? {};
    const read = async () => {
      const { ref, content } = await mine.read(mineId ?? '');
      return { ref, text: new TextDecoder().decode(content) };
    };
    const { ref, text } = await read();
    expect(text).toContain('s-work1');
    // The older one writes it without what it doesn't know.
    const { moved: _moved, ...rest } = JSON.parse(text) as Record<string, unknown>;
    void _moved;
    await mine.write(
      mineId ?? '',
      new TextEncoder().encode(`${JSON.stringify(rest, null, 2)}\n`),
      ref.revision,
    );
    const before = (await read()).ref.revision;
    for (let round = 0; round < 4; round++) await phone.run();
    expect((await read()).ref.revision).toBe(before);
    // The phone itself still knows.
    const own = await new PhoneSpaceData(phone.kept.sync, 's-home1').readMovedAll();
    expect(own.get('gro1')?.to).toBe('s-work1');
  });

  it('is undone without a trace, and later by hand too', async () => {
    const { phone, pc, sam } = await both();
    await phone.moves.move('gro1', 's-work1', NOW);
    await phone.flint.undo(NOW);
    await later(phone, pc, sam);
    for (const device of [phone, pc, sam]) {
      expect(at(device, 'Home')).toContain('Milk');
      expect(at(device, 'Work')).toBeUndefined();
      expect(trash(device)).toEqual([]);
    }
    await sam.flint.capture('Tea', 'gro1', NOW);
    await settle(sam, phone, pc);
    expect(at(pc, 'Home')).toContain('Tea');
  });
});

describe('leaving a space (SPACE-08, D-227)', () => {
  const PICTURE = new Uint8Array([1, 2, 3, 4]);
  /** Home with Sam in it, on Alex's PC and phone and on Sam's phone; a picture in a list. */
  const shared = async () => {
    const world = await home([SAM]);
    const phone = await world.linked('PHONE', ALEX);
    const sam = await world.linked('SAM', SAM);
    await phone.flint.writeAttachment('unused.png', PICTURE);
    phone.kept.flint.bytes.set('Spaces/Home/attachments/tiles.png', PICTURE);
    const all = async (...devices: Device[]): Promise<void> => {
      for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
    };
    await all(world.pc, phone, sam);
    clouds.set(sam, world.cloud);
    return { ...world, phone, sam, all };
  };
  const clouds = new WeakMap<Device, FakeSpaceStore>();
  const cloudOf = (device: Device): FakeSpaceStore => clouds.get(device) ?? new FakeSpaceStore();
  const mine = (device: Device): string[] =>
    [...device.kept.flint.texts.keys()].filter((path) => /^[^/]+\.md$/.test(path)).sort();
  const inTrash = async (device: Device): Promise<string[]> =>
    (await device.flint.trash()).map(({ title }) => title);

  it('takes it off this phone, into its Trash, and nobody else loses a thing', async () => {
    const { pc, phone, sam, all } = await shared();
    await sam.spaces.leave('s-home1', 'remove');
    expect(sam.spaces.view).toEqual([]);
    expect(sam.text()).toBeUndefined();
    expect([...sam.kept.flint.texts.keys()].filter((path) => path.startsWith('Spaces/'))).toEqual(
      [],
    );
    expect(await inTrash(sam)).toEqual(['Groceries']);
    await all(pc, phone, sam);
    for (const device of [pc, phone]) expect(device.text()).toContain('Milk');
    // It doesn't come back by itself, and can be restored into your own lists.
    expect(sam.spaces.view).toEqual([]);
    const [item] = await sam.flint.trash();
    await sam.flint.restore(item?.file ?? '', NOW);
    expect(mine(sam)).toEqual(['Groceries.md', 'Inbox.md']);
  });

  it('or keeps its lists as your own, beside one of the same name, with their pictures', async () => {
    const { phone, sam, pc, all } = await shared();
    await sam.flint.newList('Groceries', 'tasks', NOW);
    sam.kept.flint.bytes.set('Spaces/Home/attachments/tiles.png', PICTURE);
    const list_ = sam.flint.listInfos().find((each) => each.space);
    sam.kept.flint.set(
      'Spaces/Home/Tiles.md',
      list('til1', 'The ones we liked: ![](attachments/tiles.png)\n', 'note'),
    );
    const again = await Device.open('SAM', (await home()).cloud, SAM, sam.kept);
    expect(list_).toBeDefined();
    await again.spaces.leave('s-home1', 'personal', true);
    expect(mine(again)).toEqual(['Groceries 2.md', 'Groceries.md', 'Inbox.md', 'Tiles.md']);
    expect(again.kept.flint.bytes.get('attachments/tiles.png')).toEqual(PICTURE);
    await all(pc, phone);
    for (const device of [pc, phone]) expect(device.text()).toContain('Milk');
  });

  it('ends for everyone when its creator leaves, who keep their copies', async () => {
    const { phone, sam, pc, all, space } = await shared();
    await phone.spaces.leave('s-home1', 'remove');
    await all(pc, sam);
    for (const device of [pc, sam]) {
      expect(device.text()).toContain('Milk');
      expect(device.spaces.view).toMatchObject([{ id: 's-home1', status: null }]);
      expect(device.spaces.view[0]?.ended).not.toBeNull();
    }
    expect(sam.spaces.view[0]?.ended?.by).toBe('Alex');
    expect(space).toBeDefined();
    // One that ended goes without asking anyone.
    sam.left = 0;
    await sam.spaces.leave('s-home1', 'personal');
    expect(mine(sam)).toEqual(['Groceries.md', 'Inbox.md']);
  });

  it('one of yours alone goes from this phone only, and is offered again', async () => {
    const { pc, linked } = await home();
    const phone = await linked('PHONE', ALEX);
    await phone.run();
    await pc.run();
    await phone.spaces.leave('s-home1', 'here');
    await phone.spaces.findMore();
    expect(phone.spaces.view).toEqual([]);
    expect(phone.spaces.offers).toMatchObject([{ space: 's-home1', removed: true, own: true }]);
    await pc.run();
    expect(pc.text()).toContain('Milk');
    expect(pc.spaces.view[0]?.ended).toBeNull();
    const [offer] = phone.spaces.offers;
    if (offer) await phone.spaces.add(offer);
    expect(phone.text()).toContain('Milk');
  });

  it('one you made and shared goes from this phone only too, and goes on for the others', async () => {
    const { pc, phone, sam, all } = await shared();
    await phone.spaces.leave('s-home1', 'here');
    expect(await inTrash(phone)).toEqual(['Groceries']);
    await sam.flint.capture('Bread', 'gro1', NOW);
    await all(sam, pc);
    expect(pc.text()).toContain('Bread');
    for (const device of [pc, sam]) expect(device.spaces.view[0]?.ended).toBeNull();
    await phone.spaces.findMore();
    expect(phone.spaces.view).toEqual([]);
    const [offer] = phone.spaces.offers;
    expect(offer).toMatchObject({ space: 's-home1', removed: true, own: false });
    if (offer) await phone.spaces.add(offer);
    expect(phone.text()).toContain('Bread');
  });

  it('says first when the last changes can’t go up, and goes on when asked again', async () => {
    const { sam, phone, pc, all } = await shared();
    await sam.flint.capture('Bread', 'gro1', NOW);
    sam.left = 0;
    await expect(sam.spaces.leave('s-home1', 'remove')).rejects.toThrow(/go on anyway/);
    expect(sam.text()).toContain('Bread');
    await sam.spaces.leave('s-home1', 'remove', true);
    expect(sam.text()).toBeUndefined();
    await all(pc, phone);
    expect(pc.text()).toContain('Milk');
  });

  it('goes also while a picture waits for Wi-Fi; to keep its lists, that has to come first', async () => {
    const { sam } = await shared();
    const late = '- [ ] Tiles ![](attachments/late.png)';
    await sam.flint.capture(late, 'gro1', NOW);
    await sam.run();
    sam.flint.filesLate = () => 'Its pictures wait for Wi-Fi.';
    await expect(sam.spaces.leave('s-home1', 'personal')).rejects.toThrow('wait for Wi-Fi');
    expect(sam.text()).toContain('Milk');
    expect(sam.spaces.view[0]?.status).not.toBeNull();
    await sam.spaces.leave('s-home1', 'remove');
    expect(await inTrash(sam)).toEqual(['Groceries']);
    expect(sam.spaces.view).toEqual([]);
  });

  it('keeps its lists whatever the names here are: numbered, and cut when they are long', async () => {
    const { sam } = await shared();
    const long = 'x'.repeat(200);
    for (const name of ['Groceries', long]) await sam.flint.newList(name, 'tasks', NOW);
    for (const name of ['Groceries 2', long])
      await sam.flint.newList(name, 'tasks', NOW, 's-home1');
    // (Names that long don't sync: 06 §0.)
    await sam.spaces.leave('s-home1', 'personal', true);
    expect(mine(sam).map((path) => path.replace(long.slice(3), '…'))).toEqual(
      expect.arrayContaining(['Groceries 2 2.md', 'Groceries 2.md', 'Groceries.md']),
    );
    expect(mine(sam)).toContain(`${'x'.repeat(198)} 2.md`);
    expect(mine(sam)).toHaveLength(6);
  });

  it('changes nothing when a list or something in its Trash can’t be read', async () => {
    for (const path of [
      'Spaces/Home/Groceries.md',
      'Spaces/Home/.flint/trash/2026-03-10-100000-Old.md',
    ]) {
      const { sam } = await shared();
      sam.kept.flint.set('Spaces/Home/.flint/trash/2026-03-10-100000-Old.md', list('old1'));
      sam.kept.flint.notText.add(path);
      await expect(sam.spaces.leave('s-home1', 'remove', true)).rejects.toThrow(/can’t be read/);
      expect(sam.text()).toContain('Milk');
      expect(sam.spaces.view).toHaveLength(1);
      expect(sam.kept.flint.texts.has(path)).toBe(true);
    }
  });

  it('stays as a space of your own, only here, and syncs or is shared again when you like', async () => {
    const { phone, sam, pc, all } = await shared();
    await phone.spaces.removePerson('s-home1', SAM);
    await all(pc, phone, sam);
    const own = await sam.spaces.leave('s-home1', 'space');
    expect(own).toMatch(/^s-/);
    expect(sam.spaces.view).toMatchObject([
      { id: own, name: 'Home', account: null, ended: null, status: null, people: [] },
    ]);
    expect(sam.text()).toContain('Milk');
    // Also after a restart, and nobody hears of what is added now.
    await sam.flint.capture('Private', 'gro1', NOW);
    const later = await Device.open('SAM', cloudOf(sam), SAM, sam.kept);
    expect(later.spaces.view).toMatchObject([{ id: own, account: null }]);
    await all(pc, phone, later);
    expect(pc.text()).not.toContain('Private');
    // Its type changes: on all your devices, and only here again.
    await later.spaces.syncWith(own ?? '', SAM);
    await all(later);
    expect(later.spaces.view).toMatchObject([{ id: own, account: SAM, owned: true }]);
    const again = await later.spaces.leave(own ?? '', 'space');
    expect(later.spaces.view).toMatchObject([{ id: again, account: null, ended: null }]);
    expect(later.text()).toContain('Private');
  });

  it('puts a list into the Trash as it is on the phone, also when it couldn’t be read at the start', async () => {
    const { sam, cloud } = await shared();
    sam.kept.flint.notText.add('Spaces/Home/Groceries.md');
    const later = await Device.open('SAM', cloud, SAM, sam.kept);
    sam.kept.flint.notText.clear();
    await later.spaces.leave('s-home1', 'remove', true);
    const [item] = await later.flint.trash();
    await later.flint.restore(item?.file ?? '', NOW);
    expect(later.kept.flint.texts.get('Groceries.md')).toContain('Milk');
  });

  it('a list that came back can be restored from the Trash beside it, as one of its own', async () => {
    const { phone, pc, all } = await shared();
    const text = phone.text() ?? '';
    phone.kept.flint.set('Spaces/Home/.flint/trash/2026-03-10-100000-Groceries.md', text);
    const [item] = await phone.flint.trash();
    await phone.flint.restore(item?.file ?? '', NOW);
    await all(phone, pc);
    expect(phone.spaces.view[0]?.status?.phase).toBe('synced');
    expect(pc.names()).toEqual(expect.arrayContaining(['Groceries', 'Groceries (restored)']));
    await phone.flint.undo(NOW);
    expect(await inTrash(phone)).toEqual(['Groceries']);
  });

  it('waits for a round that went on after its account was removed', async () => {
    const { sam, pc, phone, all, cloud } = await shared();
    const names = ['One', 'Two', 'Three'];
    for (const name of names) await sam.flint.newList(name, 'tasks', NOW, 's-home1');
    await all(sam, pc, phone);
    // A round reads the space's file for as long as the test wants.
    let go: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const lists = Object.getOwnPropertyDescriptor(PhoneSpace.prototype, 'lists')?.value as (
      this: PhoneSpace,
    ) => ReturnType<PhoneSpace['lists']>;
    let reading = false;
    PhoneSpace.prototype.lists = async function (this: PhoneSpace) {
      reading = true;
      await gate;
      return lists.call(this);
    };
    try {
      await sam.flint.capture('Bread', 'gro1', NOW);
      sam.spaces.sync.accountGap(SAM);
      while (!reading) await new Promise((resolve) => setTimeout(resolve, 0));
      sam.accounts = [];
      await sam.spaces.sync.reload();
      const left = sam.spaces.leave('s-home1', 'personal', true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sam.text()).toContain('Milk');
      go();
      await left;
    } finally {
      go();
      PhoneSpace.prototype.lists = lists;
    }
    await all(pc, phone);
    expect(cloud).toBeDefined();
    for (const device of [pc, phone]) {
      expect(await inTrash(device)).toEqual([]);
      expect(device.names()).toEqual(expect.arrayContaining(['Groceries', ...names]));
    }
  });

  it('never ends for everyone without having said so', async () => {
    const { phone, pc, all } = await shared();
    await expect(phone.spaces.leave('s-home1', 'personal', false, false)).rejects.toThrow(
      /ends it for everyone/,
    );
    await all(pc, phone);
    expect(pc.spaces.view[0]?.ended).toBeNull();
    expect(phone.text()).toContain('Milk');
  });

  it('sends the last changes up before it goes', async () => {
    const { sam, phone, pc, all } = await shared();
    await sam.flint.capture('Bread', 'gro1', NOW);
    await sam.spaces.leave('s-home1', 'remove');
    await all(pc, phone);
    expect(pc.text()).toContain('Bread');
  });

  it('takes someone out, who keeps a copy', async () => {
    const { sam, phone, pc, all } = await shared();
    // (Who is in it is heard again a little later.)
    clock.ahead = 60_000;
    await phone.spaces.removePerson('s-home1', SAM);
    await all(pc, phone, sam);
    expect(phone.spaces.view[0]?.people).toEqual([]);
    expect(sam.spaces.view[0]?.ended).not.toBeNull();
    expect(sam.text()).toContain('Milk');
  });

  it.each(['space', 'personal', 'remove', 'here'] as const)(
    'stopped anywhere, deletes nothing for anyone, and loses nothing here (%s)',
    async (keep) => {
      let finished = false;
      for (let stop = 0; !finished; stop++) {
        const { cloud, sam, phone, pc, all } = await shared();
        await sam.flint.capture('Bread', 'gro1', NOW);
        await all(sam, pc, phone);
        const kept: Kept = {
          flint: new MemoryFiles(Object.fromEntries(sam.kept.flint.texts)),
          sync: new MemoryFiles(Object.fromEntries(sam.kept.sync.texts)),
        };
        for (const files of ['flint', 'sync'] as const)
          for (const [path, content] of sam.kept[files].bytes) kept[files].bytes.set(path, content);
        const leaving = await Device.open('SAM', cloud, SAM, kept);
        // From now on this many changes on the phone, then it is off.
        let left = stop;
        const restore: (() => void)[] = [];
        for (const files of [kept.flint, kept.sync])
          for (const key of ['write', 'writeBytes', 'rename', 'remove'] as const) {
            const real = files[key].bind(files) as (...args: unknown[]) => Promise<void>;
            Object.assign(files, {
              [key]: (...args: unknown[]) =>
                left-- > 0 ? real(...args) : Promise.reject(new Error('off')),
            });
            restore.push(() => void Object.assign(files, { [key]: real }));
          }
        finished = await leaving.spaces.leave('s-home1', keep).then(
          () => left >= 0,
          () => false,
        );
        for (const back of restore) back();
        const again = await Device.open('SAM', cloud, SAM, kept);
        await all(again, pc, phone, again, pc, phone);
        for (const device of [pc, phone]) {
          expect(device.text(), `${keep} ${stop}`).toContain('Milk');
          expect(device.text(), `${keep} ${stop}`).toContain('Bread');
        }
        const here = [...kept.flint.texts].filter(([, text]) => text.includes('Bread'));
        expect(here.length, `${keep} ${stop}`).toBeGreaterThan(0);
      }
      expect(finished).toBe(true);
    },
    60_000,
  );
});
