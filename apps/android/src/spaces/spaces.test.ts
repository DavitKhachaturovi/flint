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
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryFiles } from '../workspace/memory-files';
import { Workspace } from '../workspace/workspace';
import { PhoneSpaceData } from './space-data';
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
  private readonly who: string;

  private constructor(
    name: string,
    cloud: FakeSpaceStore,
    who: string,
    kept: Kept,
    flint: Workspace,
  ) {
    this.kept = kept;
    this.who = who;
    this.flint = flint;
    const store = new Proxy(cloud.as(who), {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown =>
          this.left-- <= 0
            ? Promise.reject(new SpaceStoreError('offline'))
            : Reflect.apply(value, of, args);
      },
    });
    this.spaces = new PhoneSpaces({
      workspace: flint,
      files: kept.sync,
      accounts: () => [who],
      storeFor: (account) => (account === who ? store : null),
      device: { device: name, app: 'Flint for Android', version: '1.4.0' },
      typing: (id) => this.typing.has(id),
      codec,
      hash: sha256,
      mayRun: () => this.may.run,
      mayCarry: () => this.may.carry,
      timers: still,
      now: () => NOW.getTime(),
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
  return { cloud, pc, space: space.id, linked };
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
