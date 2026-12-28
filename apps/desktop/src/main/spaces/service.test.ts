import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FakeSpaceStore,
  readSpaceArchive,
  writeFilesArchive,
  writeSpaceArchive,
  type SpaceStore,
} from '@flint/core/spaces';
import type { ListsMergeContext } from '@flint/core/sync';
import { vi, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace } from '../capture/workspace.js';
import { prepareFlintFolder } from '../storage/flint-folder.js';
import { AFTER_CHANGE_MS, EVERY_MS } from '../sync/service.js';
import { FolderSpace, SpaceAttachments } from './local-space.js';
import { spaceCodec, spaceHash } from './platform.js';
import { SpaceData, linkedSpaces, spaceDataFolder } from './space-data.js';
import { SpaceSyncService, type SpaceStatus, type SpaceTimers } from './service.js';

/**
 * SPACE-02, SPACE-09: spaces' sync in the app. Each PC is a real Flint folder with the space
 * `Home` and its app data; the provider is the fake one; timers fire when the test says.
 */
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flint-space-service-'));
});
// Two PCs' real folders through several rounds: under the whole suite's parallel load a test can
// take more than Vitest's 5 s (a ceiling only; nothing here waits for a time, D-156).
vi.setConfig({ testTimeout: 30_000 });

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const each of cleanup.splice(0)) await each();
  await rm(root, { recursive: true, force: true });
});

const SPACE = 's-home1';
const spaceJson = `${JSON.stringify({ flint: 1, id: SPACE, name: 'Home' }, null, 2)}\n`;
const list = (id: string, body: string): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${body}`;
const context = (device: string): ListsMergeContext => ({
  mineDevice: device,
  theirsDevice: () => 'OTHER-PC',
  when: () => '10 Mar 09:00',
  touched: () => null,
  isTaken: () => false,
});

/** Timers the test fires by hand. */
function handTimers() {
  const pending = new Map<number, { run: () => void; ms: number; every: boolean }>();
  let next = 0;
  const timers: SpaceTimers = {
    setTimeout: (run, ms) => {
      pending.set(++next, { run, ms, every: false });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
    setInterval: (run, ms) => {
      pending.set(++next, { run, ms, every: true });
      return next;
    },
    clearInterval: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    /** The delays waiting now (timeouts only). */
    waiting: () => [...pending.values()].filter((each) => !each.every).map((each) => each.ms),
    /** Fires the timeouts waiting now. */
    fire: () => {
      const due = [...pending].filter(([, each]) => !each.every);
      for (const [handle] of due) pending.delete(handle);
      for (const [, each] of due) each.run();
    },
  };
}

async function pc(
  name: string,
  address: string,
  cloud: FakeSpaceStore,
  fileId: string,
  filesId: string,
) {
  const folder = join(root, name, 'Flint');
  await prepareFlintFolder(folder, {});
  const space = join(folder, 'Spaces', 'Home');
  await mkdir(join(space, '.flint'), { recursive: true });
  await writeFile(join(space, '.flint', 'space.json'), spaceJson);
  const workspace = await Workspace.open(folder, join(root, name, 'ui-state.json'));
  const userData = join(root, name, 'app');
  await new SpaceData(spaceDataFolder(userData, SPACE)).writeLink({
    space: SPACE,
    provider: 'fake',
    account: address,
    fileId,
    filesId,
  });
  const clock = handTimers();
  const statuses: SpaceStatus[][] = [];
  const signedIn = { value: true };
  const store: SpaceStore = cloud.as(address);
  const service = new SpaceSyncService({
    links: () => linkedSpaces(userData),
    storeFor: () => (signedIn.value ? store : null),
    local: (id) =>
      new FolderSpace({
        workspace: () => workspace,
        space: id,
        busy: () => false,
        meta: new SpaceData(spaceDataFolder(userData, id)),
      }),
    attachments: () => new SpaceAttachments(() => space),
    hash: spaceHash,
    data: (id) => new SpaceData(spaceDataFolder(userData, id)),
    name: (id) => workspace.spaces().find((each) => each.id === id)?.name ?? null,
    codec: spaceCodec,
    device: { device: name, app: 'Flint', version: '1.8.0' },
    context: () => context(name),
    timers: clock.timers,
    log: () => undefined,
    onStatus: (now) => statuses.push([...now]),
  });
  cleanup.push(async () => {
    await service.stop();
    await workspace.settled();
  });
  await service.start();
  await service.idle();
  /** A round now, and whatever it queued, done. */
  const sync = async () => {
    await service.requestAll();
    await service.idle();
  };
  const status = () => service.statuses()[0];
  const file = (each: string) => readFile(join(space, `${each}.md`), 'utf8');
  const edit = async (each: string, text: string) => {
    await writeFile(join(space, `${each}.md`), text);
    await workspace.syncWritten(join(space, `${each}.md`));
  };
  return {
    workspace,
    service,
    sync,
    clock,
    status,
    statuses,
    file,
    edit,
    signedIn,
    userData,
    space,
  };
}

async function members() {
  const cloud = new FakeSpaceStore();
  const owner = cloud.as('alex@example.com');
  const { id } = await owner.create(
    'Home.flintspace',
    'application/vnd.flintnotes.space',
    writeSpaceArchive({ lists: new Map(), meta: new Map([['space.json', spaceJson]]) }, spaceCodec),
  );
  const files = await owner.create(
    'Home.flintfiles',
    'application/vnd.flintnotes.space-files',
    writeFilesArchive({ index: new Map(), data: new Map() }, spaceCodec),
  );
  await owner.share([id, files.id], 'sam@example.com');
  return {
    cloud,
    id,
    pc: (name: string, address: string) => pc(name, address, cloud, id, files.id),
  };
}

describe('spaces’ sync in the app (SPACE-02)', () => {
  it('syncs a second after a change (not restarted by more) and every 3 minutes; Sam gets Alex’s list', async () => {
    const { pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com');
    await alex.sync();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    alex.service.changed();
    alex.service.changed();
    expect(alex.clock.waiting()).toEqual([1_000]);
    alex.clock.fire();
    await alex.service.idle();
    await sam.sync();
    expect(await sam.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    expect(sam.status()).toMatchObject({ space: SPACE, phase: 'synced', problem: null });
    expect(sam.status()?.lastSync).not.toBeNull();
    // The 3-minute timer is set (an interval, not a waiting timeout).
    expect(EVERY_MS).toBe(180_000);
  });

  it('a full drive: whose it is, nothing lost, and on by itself once there is room (D-199)', async () => {
    const { cloud, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com');
    await sam.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    // The space's files are in Alex's.
    cloud.full.add('alex@example.com');
    await sam.sync();
    expect(sam.status()).toMatchObject({ phase: 'attention', full: 'space' });
    expect(await sam.file('Groceries')).toContain('Eggs');
    cloud.full.clear();
    // Sam's own holds only their pins and reminders: the space goes on without it.
    cloud.full.add('sam@example.com');
    await sam.edit('Groceries', list('gro1', '- [ ] Eggs [pinned:: true] [id:: eg01]\n'));
    await mkdir(join(sam.space, 'attachments'), { recursive: true });
    await writeFile(join(sam.space, 'attachments', '20260310-ab12.png'), 'png bytes');
    await sam.edit(
      'Flat',
      '---\nflint: 1\nid: fla1\nmode: note\n---\n![](attachments/20260310-ab12.png)\n',
    );
    await sam.sync();
    expect(sam.status()).toMatchObject({ phase: 'attention', full: 'yours' });
    await alex.sync();
    expect(await alex.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    expect(await readFile(join(alex.space, 'attachments', '20260310-ab12.png'), 'utf8')).toBe(
      'png bytes',
    );
    cloud.full.clear();
    await sam.sync();
    expect(sam.status()).toMatchObject({ phase: 'synced', problem: null });
    expect(sam.status()).not.toHaveProperty('full');
  });

  it('a picture in a note reaches Sam’s PC, marked as from the internet', async () => {
    const { pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com');
    await mkdir(join(alex.space, 'attachments'), { recursive: true });
    await writeFile(join(alex.space, 'attachments', '20260310-ab12.png'), 'png bytes');
    await alex.edit(
      'Flat',
      `---\nflint: 1\nid: fla1\nmode: note\n---\n![](attachments/20260310-ab12.png)\n`,
    );
    await alex.sync();
    await sam.sync();
    const path = join(sam.space, 'attachments', '20260310-ab12.png');
    expect(await readFile(path, 'utf8')).toBe('png bytes');
    if (process.platform === 'win32')
      expect(await readFile(`${path}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3');
  });

  it('your pins reach your other PC through your own .flintmine, found once and kept', async () => {
    const { pc } = await members();
    const desk = await pc('ALEX-PC', 'alex@example.com');
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com');
    await desk.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await desk.sync();
    await laptop.sync();
    await desk.edit('Groceries', list('gro1', '- [ ] Eggs [pinned:: true] [id:: eg01]\n'));
    await desk.sync();
    // Drive's change feed tells the laptop your .flintmine changed.
    const [mineLink] = await linkedSpaces(desk.userData);
    laptop.service.remoteChanged('alex@example.com', new Set([mineLink?.mineId ?? '']));
    await laptop.service.idle();
    expect(await laptop.file('Groceries')).toBe(
      list('gro1', '- [ ] Eggs [pinned:: true] [id:: eg01]\n'),
    );
    const [deskLink] = await linkedSpaces(desk.userData);
    const [laptopLink] = await linkedSpaces(laptop.userData);
    expect(deskLink?.mineId).toBeDefined();
    expect(laptopLink?.mineId).toBe(deskLink?.mineId);
  });

  it('offline: retried after 2 s, then 4 s; back online it syncs and the wait starts over', async () => {
    const { cloud, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.sync();
    cloud.offline = true;
    await alex.sync();
    expect(alex.status()?.phase).toBe('offline');
    expect(alex.clock.waiting()).toEqual([2_000]);
    alex.clock.fire();
    await alex.service.idle();
    expect(alex.clock.waiting()).toEqual([4_000]);
    cloud.offline = false;
    alex.clock.fire();
    await alex.service.idle();
    expect(alex.status()?.phase).toBe('synced');
    cloud.offline = true;
    await alex.sync();
    expect(alex.clock.waiting()).toEqual([2_000]);
  });

  it('a space file that fails the checks needs attention: nothing here changes, no retry', async () => {
    const { cloud, id, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.sync();
    cloud.writeNow(id, new TextEncoder().encode('not a zip'));
    await alex.sync();
    expect(alex.status()).toMatchObject({
      phase: 'attention',
      problem: "Home's file couldn't be read safely",
    });
    expect(alex.clock.waiting()).toEqual([]);
    expect(await alex.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
  });

  it('the review’s 10: a file here that stays unreadable is said after 3 rounds, still retried', async () => {
    const { pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.sync();
    await writeFile(join(alex.space, 'Groceries.md'), '');
    for (let round = 1; round <= 3; round++) {
      await alex.sync();
      expect(alex.status()?.phase).toBe(round < 3 ? 'syncing' : 'attention');
      expect(alex.clock.waiting()).toEqual([AFTER_CHANGE_MS]);
    }
    expect(alex.status()?.problem).toContain('Groceries');
  });

  it('a space a newer Flint raised: Update Flint, nothing here changes, no retry', async () => {
    const { cloud, id, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.sync();
    const shared = readSpaceArchive(cloud.content(id) ?? new Uint8Array(), spaceCodec);
    cloud.writeNow(
      id,
      writeSpaceArchive(
        {
          lists: new Map([['Groceries', list('gro1', '- [ ] Changed by 2.0 [id:: eg01]\n')]]),
          meta: new Map([
            ...shared.meta,
            ['compat.json', JSON.stringify({ flint: 1, sync: 2, devices: {} })],
          ]),
        },
        spaceCodec,
      ),
    );
    await alex.sync();
    expect(alex.status()).toMatchObject({
      phase: 'attention',
      problem: 'Update Flint to keep syncing',
    });
    expect(alex.clock.waiting()).toEqual([]);
    expect(await alex.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
  });

  it('the members’ names, as the provider reports them, reach everyone (people.json)', async () => {
    const { cloud, id, pc } = await members();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.sync();
    const shared = readSpaceArchive(cloud.content(id) ?? new Uint8Array(), spaceCodec);
    const people = JSON.parse(shared.meta.get('people.json') ?? '{}') as {
      people: Record<string, { name: string; owner: boolean }>;
    };
    expect(people.people['alex@example.com']).toMatchObject({ name: 'Alex', owner: true });
    expect(people.people['sam@example.com']).toMatchObject({ name: 'Sam', owner: false });
  });

  it('a conflict in a shared note names the person: “Also changed by Sam on SAM-PC”', async () => {
    const { cloud, pc } = await members();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    const alex = await pc('ALEX-PC', 'alex@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com');
    const note = (body: string) => `---\nflint: 1\nid: not1\nmode: note\n---\n${body}`;
    await alex.edit('Trip', note('Leave at 9.\n'));
    await alex.sync();
    await sam.sync();
    await alex.edit('Trip', note('Leave at 8.\n'));
    await sam.edit('Trip', note('Leave at 10.\n'));
    await sam.sync();
    await alex.sync();
    expect(await alex.file('Trip')).toContain('Also changed by Sam on SAM-PC');
  });

  it('SPACE-07: a list just moved in waits for its Undo; nothing goes up until the hold ends', async () => {
    const { cloud, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    alex.service.hold(SPACE, 6_000);
    await alex.edit('Trip', list('trp1', '- [ ] Tickets [id:: ti01]\n'));
    const calls = cloud.calls.length;
    await alex.sync();
    expect(cloud.calls.length).toBe(calls);
    expect(alex.clock.waiting().some((ms) => ms > 5_000 && ms <= 6_000)).toBe(true);
    // Undo would have taken it back by now; the hold ends and the round runs.
    const now = Date.now;
    Date.now = () => now() + 6_001;
    try {
      alex.clock.fire();
      await alex.service.idle();
    } finally {
      Date.now = now;
    }
    expect(cloud.calls.length).toBeGreaterThan(calls);
  });

  it('signed out: Sign in again, and nothing is read or written', async () => {
    const { cloud, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    alex.signedIn.value = false;
    const calls = cloud.calls.length;
    await alex.sync();
    expect(alex.status()).toMatchObject({ phase: 'attention', problem: 'Sign in again' });
    expect(cloud.calls.length).toBe(calls);
  });

  it('Drive’s change feed: a change to the space’s file syncs Sam at once; another file starts nothing', async () => {
    const { cloud, id, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com');
    await sam.sync();
    const feed = cloud.feed('sam@example.com');
    const token = await feed.changesStart();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.sync();
    const changed = await feed.changes(token);
    expect(changed.fileIds).toContain(id);
    const before = cloud.calls.length;
    sam.service.remoteChanged('sam@example.com', new Set(['some-other-file']));
    await sam.service.idle();
    expect(cloud.calls.length).toBe(before);
    sam.service.remoteChanged('sam@example.com', new Set(changed.fileIds));
    await sam.service.idle();
    expect(await sam.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    expect(sam.service.spaceFileIds('sam@example.com').has(id)).toBe(true);
  });

  it('one round at a time per space: asks during a round make one more, not many', async () => {
    const { cloud, pc } = await members();
    const alex = await pc('ALEX-PC', 'alex@example.com');
    await alex.sync();
    const reads = () => cloud.calls.filter((call) => call.includes('read f')).length;
    const before = reads();
    const first = alex.service.requestAll();
    void alex.service.requestAll();
    void alex.service.requestAll();
    await first;
    await alex.service.idle();
    // Two rounds (the one running and one queued), each reading the space (quick rounds: only
    // the text; the .flintmine and attachments at their turn).
    expect(reads() - before).toBe(2);
  });
});
