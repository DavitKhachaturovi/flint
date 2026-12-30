/* eslint-disable @typescript-eslint/require-await -- an in-memory PC answers at once. */
/**
 * The sync engine against the fake Drive (SYNC-01, D-161): two simulated PCs editing the same list
 * and note, offline edits, deletes, stopping with and without removal from Drive, linked files,
 * groups, a full Drive and a trashed folder.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeDrive } from './fake-drive.js';
import { LockMarks } from '../locks/index.js';
import { SYNC_VERSION } from './compat.js';
import { SyncEngine } from './engine.js';
import { additions, edits, START, Typing, type Edit } from '../../test/outline-typing.js';
import { SAME_RUNS } from '../../test/same-runs.js';
import { conflictTime } from './conflict.js';
import { emptyState, readState, type SyncMode, type SyncState } from './state.js';
import { DriveError } from './drive.js';
import type {
  AgentFlag,
  LockFlag,
  BaseStore,
  Drive,
  LocalGroup,
  LocalItem,
  LocalSide,
  TaskTimes,
} from './drive.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

class Pc implements LocalSide {
  readonly device: string;
  readonly lists = new Map<string, { name: string; text: string }>();
  groupList: LocalGroup[] = [];
  readonly trash: string[] = [];
  readonly trashedTasks: string[] = [];
  readonly attachments = new Map<string, Uint8Array>();
  readonly linked = new Map<string, number>();
  readonly times = new Map<string, Map<string, TaskTimes>>();
  readonly bases = new Map<string, string>();
  clock = Date.UTC(2026, 2, 10, 9, 0);
  readonly engine: SyncEngine;
  /** SPACE-07: lists living in another space on this PC. */
  readonly away = new Set<string>();

  /** A list being typed in. */
  busy: (id: string) => boolean = () => false;

  elsewhere(id: string): boolean {
    return this.away.has(id);
  }

  /** The state as last saved to disk (what a restart finds). */
  saved = '';

  constructor(
    device: string,
    drive: FakeDrive,
    mode: SyncMode = 'everything',
    state: SyncState = emptyState(),
    view: Drive = drive.as(),
  ) {
    this.device = device;
    state.mode = mode;
    const bases: BaseStore = {
      get: async (id) => this.bases.get(id) ?? null,
      set: async (id, text) => void this.bases.set(id, text),
      delete: async (id) => void this.bases.delete(id),
    };
    this.engine = new SyncEngine({
      drive: view,
      local: this,
      bases,
      state,
      folderName: 'Flint',
      app: { name: 'Flint', version: '1.9.0' },
      save: async () => void (this.saved = JSON.stringify(state)),
    });
  }

  /** This PC started again: its files and bases, and the state as last saved. */
  restarted(drive: FakeDrive): Pc {
    const pc = new Pc(this.device, drive, 'everything', readState(this.saved));
    for (const [id, list] of this.lists) pc.lists.set(id, { ...list });
    for (const [id, text] of this.bases) pc.bases.set(id, text);
    pc.groupList = this.groupList.map((group) => ({ ...group }));
    return pc;
  }

  async sync() {
    const report = await this.engine.run();
    this.saved = JSON.stringify(this.engine.state);
    return report;
  }

  /** Sends this PC's requests through `through` (to stop it, or let another PC in between). */
  intercept(through: <T>(call: () => Promise<T>) => Promise<T>): void {
    const engine = this.engine as unknown as { drive: Drive };
    const real = engine.drive;
    engine.drive = {
      folder: (...args) => through(() => real.folder(...args)),
      list: (...args) => through(() => real.list(...args)),
      read: (...args) => through(() => real.read(...args)),
      ...(real.holds && { holds: real.holds }),
      create: (...args) => through(() => real.create(...args)),
      update: (...args) => through(() => real.update(...args)),
      versions: (...args) => through(() => real.versions(...args)),
      readVersion: (...args) => through(() => real.readVersion(...args)),
      trash: (...args) => through(() => real.trash(...args)),
    };
  }

  add(id: string, name: string, text: string): void {
    this.lists.set(id, { name, text });
  }

  text(id: string): string | undefined {
    return this.lists.get(id)?.text;
  }

  edit(id: string, change: (text: string) => string): void {
    const list = this.lists.get(id);
    if (list) list.text = change(list.text);
  }

  now(): number {
    return this.clock;
  }

  async items(): Promise<LocalItem[]> {
    return [...this.lists].map(([listId, list]) => ({
      listId,
      name: list.name,
      group: this.groupList.find((group) => group.lists.includes(listId))?.id ?? null,
      skip: list.text.trim() === '',
    }));
  }

  async read(id: string) {
    return this.lists.get(id)?.text ?? null;
  }

  private free(name: string, id: string): string {
    const taken = (candidate: string) =>
      [...this.lists].some(
        ([other, list]) => other !== id && list.name.toLowerCase() === candidate.toLowerCase(),
      );
    if (!taken(name)) return name;
    for (let number = 2; ; number++) if (!taken(`${name} ${number}`)) return `${name} ${number}`;
  }

  async write(id: string, text: string, name: string) {
    const known = this.lists.get(id);
    const used = known ? known.name : this.free(name, id);
    this.lists.set(id, { name: used, text });
    return used;
  }

  async rename(id: string, name: string) {
    const list = this.lists.get(id);
    const used = this.free(name, id);
    if (list) list.name = used;
    return used;
  }

  async trashList(id: string) {
    this.trash.push(id);
    this.lists.delete(id);
  }

  async trashTask(_id: string, block: string) {
    this.trashedTasks.push(block);
  }

  async groups() {
    return this.groupList;
  }

  async applyGroups(groups: readonly LocalGroup[], removed: readonly string[]) {
    this.groupList = this.groupList.filter((group) => !removed.includes(group.id));
    for (const group of groups) {
      const lists = group.lists.filter((id) => this.lists.has(id));
      const index = this.groupList.findIndex((entry) => entry.id === group.id);
      const next = { id: group.id, name: group.name, lists };
      if (index >= 0) this.groupList[index] = next;
      else this.groupList.push(next);
    }
  }

  async taskTimes(id: string) {
    return this.times.get(id) ?? new Map();
  }

  async applyTaskTimes(id: string, times: ReadonlyMap<string, TaskTimes>) {
    this.times.set(id, new Map(times));
  }

  /** AGENT-06: Hidden from agents on this PC. */
  flags: Record<string, AgentFlag> = {};

  async agentFlags(): Promise<Record<string, AgentFlag> | null> {
    return this.flags;
  }

  async applyAgentFlags(flags: Readonly<Record<string, AgentFlag>>): Promise<boolean | void> {
    this.flags = { ...this.flags, ...flags };
  }

  async renamedTasks() {}

  async readAttachment(name: string) {
    return this.attachments.get(name) ?? null;
  }

  async attachmentSize(name: string) {
    return this.attachments.get(name)?.length ?? null;
  }

  async writeAttachment(name: string, content: Uint8Array) {
    this.attachments.set(name, content);
  }

  async linkedFileSize(target: string) {
    return this.linked.get(target) ?? null;
  }
}

const head = (id: string, mode = 'tasks') => `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const groceries = head('groc') + '- [ ] Oat milk [id:: aaaaaa]\n- [ ] Dry cleaning [id:: bbbbbb]\n';
const trip =
  head('trip', 'note') + '# Kazbegi weekend\n\nLeave Friday after work.\n\nWhere to stay\n';

async function twoPcs(mode: SyncMode = 'everything') {
  const drive = new FakeDrive();
  const laptop = new Pc('DAVIT-LAPTOP', drive, mode);
  const work = new Pc('WORK-PC', drive, mode);
  laptop.add('groc', 'Groceries', groceries);
  laptop.add('trip', 'Trip ideas', trip);
  expect((await laptop.sync()).status).toBe('synced');
  expect((await work.sync()).status).toBe('synced');
  return { drive, laptop, work };
}

describe('SyncEngine (SYNC-01, D-161)', () => {
  it('uploads, then brings everything to the second PC', async () => {
    const { drive, work } = await twoPcs();
    expect(drive.contents()).toEqual(
      new Map([
        ['Groceries', groceries],
        ['Trip ideas', trip],
      ]),
    );
    expect(work.text('groc')).toBe(groceries);
    expect(work.lists.get('trip')?.name).toBe('Trip ideas');
  });

  it('an idle run only lists the folder', async () => {
    const { drive, laptop } = await twoPcs();
    // The work PC added itself to compat.json (SYNC-02): read once, then idle.
    await laptop.sync();
    drive.calls.length = 0;
    await laptop.sync();
    expect(drive.calls).toEqual(['folder', 'list']);
  });

  it('two PCs editing the same list and note merge', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, eggs'));
    work.edit('groc', (text) => text + '- [ ] Light bulbs [id:: cccccc]\n');
    laptop.edit('trip', (text) => text.replace('Leave Friday after work.', 'Leave Friday at six.'));
    work.edit('trip', (text) =>
      text.replace('Leave Friday after work.', 'Leave Saturday morning.'),
    );
    await laptop.sync();
    drive.clock += 60_000;
    const report = await work.sync();
    await laptop.sync();
    const expected =
      head('groc') +
      '- [ ] Oat milk, eggs [id:: aaaaaa]\n- [ ] Dry cleaning [id:: bbbbbb]\n- [ ] Light bulbs [id:: cccccc]\n';
    expect(work.text('groc')).toBe(expected);
    expect(laptop.text('groc')).toBe(expected);
    expect(report.conflicts.get('trip')).toBe(1);
    expect(work.text('trip')).toContain(
      `Leave Saturday morning.\n> [!conflict] Also changed on DAVIT-LAPTOP, ${conflictTime(new Date(Date.UTC(2026, 2, 10, 9, 0)))} (the 1 line above is WORK-PC's)\n> Leave Friday at six.\n`,
    );
    expect(laptop.text('trip')).toBe(work.text('trip'));
  });

  it('offline edits sync when back', async () => {
    const { drive, laptop, work } = await twoPcs();
    drive.offline = true;
    laptop.edit('groc', (text) => text.replace('Dry cleaning', 'Dry cleaning, Sat'));
    expect((await laptop.sync()).status).toBe('offline');
    work.edit('groc', (text) => text.replace('Oat milk', 'Oat milk (2)'));
    expect((await work.sync()).status).toBe('offline');
    drive.offline = false;
    await laptop.sync();
    await work.sync();
    await laptop.sync();
    expect(laptop.text('groc')).toContain('Oat milk (2)');
    expect(laptop.text('groc')).toContain('Dry cleaning, Sat');
    expect(work.text('groc')).toBe(laptop.text('groc'));
  });

  it('a deleted list goes to Trash on the other PC; edited there, it stays', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.lists.delete('groc');
    await laptop.sync();
    expect(drive.contents().has('Groceries')).toBe(false);
    await work.sync();
    expect(work.trash).toEqual(['groc']);
    expect(work.lists.has('groc')).toBe(false);

    laptop.lists.delete('trip');
    work.edit('trip', (text) => text + 'Book the guesthouse.\n');
    await laptop.sync();
    await work.sync();
    expect(work.text('trip')).toContain('Book the guesthouse.');
    expect(drive.contents().get('Trip ideas')).toContain('Book the guesthouse.');
  });

  it("a deleted task goes to the other PC's Trash", async () => {
    const { laptop, work } = await twoPcs();
    laptop.edit('groc', (text) => text.replace('- [ ] Dry cleaning [id:: bbbbbb]\n', ''));
    await laptop.sync();
    await work.sync();
    expect(work.text('groc')).not.toContain('Dry cleaning');
    expect(work.trashedTasks).toEqual(['- [ ] Dry cleaning [id:: bbbbbb]']);
  });

  it('stop syncing on this PC only: kept here, not downloaded again, others keep syncing', async () => {
    const { drive, laptop, work } = await twoPcs();
    work.engine.stop(['groc'], false, () => []);
    await work.sync();
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, eggs'));
    await laptop.sync();
    await work.sync();
    expect(work.text('groc')).toBe(groceries);
    expect(drive.contents().get('Groceries')).toContain('Oat milk, eggs');
  });

  it('SPACE-07: a synced list now in another space is forgotten here, never trashed or rewritten, in Everything mode too', async () => {
    const { drive, laptop, work } = await twoPcs();
    // The list's file left the synced folder for a space on this PC, without "stop syncing" first
    // (a Redo, a crash, Everything turned on later): the engine sees it missing, but elsewhere.
    const moved = work.lists.get('groc');
    work.lists.delete('groc');
    work.away.add('groc');
    await work.sync();
    expect(drive.contents().get('Groceries')).toBe(groceries);
    expect(work.engine.state.items['groc']).toBeUndefined();
    // Edited on the other PC: never downloaded here (not into the space, not as a new copy).
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, eggs'));
    await laptop.sync();
    await work.sync();
    expect(work.lists.has('groc')).toBe(false);
    expect(work.trash).toEqual([]);
    expect(laptop.trash).toEqual([]);
    expect(laptop.text('groc')).toContain('Oat milk, eggs');
    expect(moved?.text).toBe(groceries);
  });

  it('also remove from Drive: every PC keeps its copy, stops, and says so', async () => {
    const { drive, laptop, work } = await twoPcs();
    work.engine.stop(['groc'], true, () => []);
    await work.sync();
    expect(drive.contents().has('Groceries')).toBe(false);
    await laptop.sync();
    expect(laptop.text('groc')).toBe(groceries);
    expect(laptop.engine.state.notices).toEqual(['groc']);
    expect(laptop.trash).toEqual([]);
    laptop.edit('groc', (text) => text + '- [ ] Eggs [id:: dddddd]\n');
    await laptop.sync();
    expect(drive.contents().has('Groceries')).toBe(false);
  });

  it('removed in Drive itself counts as unsynced, never as deleted', async () => {
    const { drive, laptop } = await twoPcs();
    drive.trashInDrive('Groceries');
    // Looked at again for a minute first (D-199): an older Flint records a delete after its uploads.
    for (let look = 0; look < 3; look++) {
      expect((await laptop.sync()).again).toBe(true);
      expect(laptop.engine.state.notices).toEqual([]);
      laptop.clock += 20_000;
    }
    await laptop.sync();
    expect(laptop.text('groc')).toBe(groceries);
    expect(laptop.engine.state.notices).toEqual(['groc']);
  });

  it('only what I choose: nothing goes up or comes down until chosen (Q1)', async () => {
    const drive = new FakeDrive();
    const laptop = new Pc('DAVIT-LAPTOP', drive, 'everything');
    laptop.add('groc', 'Groceries', groceries);
    laptop.add('trip', 'Trip ideas', trip);
    await laptop.sync();
    const work = new Pc('WORK-PC', drive, 'chosen');
    work.add('backend', 'Backend', head('backend') + '- [ ] Fix the gateway [id:: kkkkkk]\n');
    const report = await work.sync();
    expect(work.lists.has('groc')).toBe(false);
    expect(drive.contents().has('Backend')).toBe(false);
    expect(report.remoteOnly.map((item) => item.name).sort()).toEqual(['Groceries', 'Trip ideas']);
    work.engine.start(['trip']);
    await work.sync();
    expect(work.text('trip')).toBe(trip);
    expect(work.lists.has('groc')).toBe(false);
  });

  it('a first meeting: one Inbox, a same-name list renamed (Q2)', async () => {
    const drive = new FakeDrive();
    const laptop = new Pc('DAVIT-LAPTOP', drive);
    laptop.add('inbox', 'Inbox', head('inbox') + '- [ ] Call the bank [id:: xxxxxx]\n');
    laptop.add('groc', 'Groceries', groceries);
    await laptop.sync();
    const work = new Pc('WORK-PC', drive);
    work.add('inbox', 'Inbox', head('inbox') + '- [ ] Buy stamps [id:: xxxxxx]\n');
    work.add('other', 'Groceries', head('other') + '- [ ] Printer paper [id:: pppppp]\n');
    await work.sync();
    const inbox = work.text('inbox') ?? '';
    // The incoming task (the laptop's) gets a new ID; this PC's keeps its own.
    expect(inbox).toContain('Buy stamps [id:: xxxxxx]');
    expect(inbox).toMatch(/Call the bank \[id:: [a-z0-9]{4,6}\]/);
    expect(inbox).not.toContain('Call the bank [id:: xxxxxx]');
    expect(work.lists.get('groc')?.name).toBe('Groceries 2');
    expect(work.lists.get('other')?.name).toBe('Groceries');
    await laptop.sync();
    expect(laptop.text('inbox')).toBe(inbox);
  });

  it('a linked file’s details that arrive after its note are taken, though the note doesn’t change again', async () => {
    const drive = new FakeDrive();
    const a = new Pc('A-PC', drive);
    const b = new Pc('B-PC', drive);
    const target = 'file:///D:/flight.mp4';
    a.linked.set(target, 1000);
    a.add('trip', 'Trip', `${head('trip', 'note')}![film](${target})\n`);
    // A sync of B between A's note and A's bookkeeping going up.
    let between = false;
    a.intercept(async (call) => {
      const answer = await call();
      if (!between && drive.contents().has('Trip')) {
        between = true;
        await b.sync();
      }
      return answer;
    });
    await a.sync();
    expect(b.text('trip')).toContain(target);
    for (const pc of [a, b, a, b]) await pc.sync();
    const details = { [target]: { device: 'A-PC', size: 1000 } };
    expect(b.engine.state.linked['trip']).toEqual(details);
    expect(a.engine.state.linked['trip']).toEqual(details);
    // And they leave it at that: nothing is written back and forth.
    const version = drive.fileNamed('items.json')?.version;
    for (const pc of [a, b, a, b]) await pc.sync();
    expect(drive.fileNamed('items.json')?.version).toBe(version);
  });

  it('linked files: which PC has them, never in the markdown', async () => {
    const { laptop, work } = await twoPcs();
    laptop.linked.set('file:///D:/Videos/Drone/kazbegi-flight.mp4', 1_932_735_283);
    laptop.edit(
      'trip',
      (text) => text + '\n![kazbegi-flight.mp4](file:///D:/Videos/Drone/kazbegi-flight.mp4)\n',
    );
    await laptop.sync();
    await work.sync();
    expect(work.text('trip')).toContain('file:///D:/Videos/Drone/kazbegi-flight.mp4');
    expect(work.engine.state.linked['trip']).toEqual({
      'file:///D:/Videos/Drone/kazbegi-flight.mp4': { device: 'DAVIT-LAPTOP', size: 1_932_735_283 },
    });
  });

  it('attachments inside the Flint folder travel; a full Drive syncs text first, smallest first', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.attachments.set('small.png', new Uint8Array(10));
    laptop.attachments.set('big.mp4', new Uint8Array(5000));
    laptop.edit(
      'trip',
      (text) => text + '\n![](attachments/small.png)\n![](attachments/big.mp4)\n',
    );
    drive.quota = 2000;
    const report = await laptop.sync();
    expect(report.status).toBe('quota');
    expect(report.didNotFit).toEqual([{ name: 'big.mp4', size: 5000 }]);
    expect(drive.contents().get('Trip ideas')).toContain('small.png');
    await work.sync();
    expect(work.attachments.get('small.png')?.length).toBe(10);
    drive.quota = Number.POSITIVE_INFINITY;
    expect((await laptop.sync()).status).toBe('synced');
    await work.sync();
    expect(work.attachments.get('big.mp4')?.length).toBe(5000);
  });

  it('tells its own writes from another PC’s, when the change feed names them (D-199)', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.attachments.set('small.png', new Uint8Array(10));
    laptop.edit('trip', (text) => text + '\n![](attachments/small.png)\n');
    laptop.groupList = [{ id: 'g-pers', name: 'Personal', lists: ['groc'] }];
    await laptop.sync();
    const { engine } = laptop;
    const folder = engine.state.folderId ?? '';
    const unknown = (): string[] =>
      drive.list(folder).flatMap(({ id, kind, name, revision }) => {
        const inDrive = kind === 'list' ? `${name}.md` : name;
        return engine.knows(id, inDrive, revision, kind === 'list' ? folder : 'sub') ? [] : [name];
      });
    expect(unknown()).toEqual([]);
    await work.sync();
    work.edit('groc', (text) => text.replace('Oat', 'Soy'));
    await work.sync();
    expect(unknown()).toContain('Groceries');
    await laptop.sync();
    expect(unknown()).toEqual([]);
    // Renamed, or taken out of the folder, by hand: its content as it was.
    const { id, name, revision } = drive.fileNamed('Trip ideas') ?? expect.fail();
    expect(engine.knows(id, `${name}.md`, revision, folder)).toBe(true);
    expect(engine.knows(id, 'Other.md', revision, folder)).toBe(false);
    expect(engine.knows(id, `${name}.md`, revision, 'elsewhere')).toBe(false);
    expect(engine.knows('another', `${name}.md`, revision, folder)).toBe(false);
  });

  it('a new list in a group both PCs have arrives in it, and stays', async () => {
    const { laptop, work } = await twoPcs();
    laptop.groupList = [{ id: 'g', name: 'Group', lists: ['groc'] }];
    for (const pc of [laptop, work, laptop]) await pc.sync();
    laptop.add('new', 'New', `${head('new')}- [ ] New [id:: nnnnnn]\n`);
    laptop.groupList = [{ id: 'g', name: 'Group', lists: ['groc', 'new'] }];
    for (const pc of [laptop, work, laptop, work, laptop]) await pc.sync();
    for (const pc of [laptop, work]) expect(pc.groupList[0]?.lists).toEqual(['groc', 'new']);
  });

  it('a full Drive: what others changed still arrives, and the lists that wait are named (D-199)', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.attachments.set('small.png', new Uint8Array(10));
    laptop.edit('trip', (text) => text + '\n![](attachments/small.png)\n');
    laptop.groupList = [{ id: 'g-pers', name: 'Personal', lists: ['groc', 'trip'] }];
    await laptop.sync();
    work.add('mine', 'Mine', `${head('mine')}- [ ] Here only [id:: hhhhhh]\n`);
    work.add('next', 'Next', `${head('next')}- [ ] Here too [id:: iiiiii]\n`);
    work.groupList = [{ id: 'g-work', name: 'Work', lists: ['groc', 'mine'] }];
    work.attachments.set('own.png', new Uint8Array(1));
    work.edit('groc', (text) => `${text}![](attachments/own.png)\n`);
    drive.quota = 0;
    for (let run = 0; run < 3; run++) {
      const report = await work.sync();
      expect(report.status).toBe('quota');
      expect(report.waiting.map((each) => each.name).sort()).toEqual(['Groceries', 'Mine', 'Next']);
      // Text first: the picture waits too, though it alone might fit.
      expect(report.didNotFit).toEqual([{ name: 'own.png', size: 1 }]);
      expect(work.attachments.get('small.png')?.length).toBe(10);
      expect(work.groupList.map((group) => group.name)).toContain('Personal');
    }
    drive.quota = Number.POSITIVE_INFINITY;
    const report = await work.sync();
    expect(report).toMatchObject({ status: 'synced', waiting: [], didNotFit: [] });
    await laptop.sync();
    expect(laptop.text('mine')).toContain('Here only');
    expect(laptop.attachments.get('own.png')?.length).toBe(1);
    expect(laptop.groupList.find((group) => group.name === 'Work')?.lists).toEqual([
      'groc',
      'mine',
    ]);
    for (const pc of [work, laptop, work]) await pc.sync();
    expect(work.groupList.find((group) => group.name === 'Work')?.lists).toEqual(['groc', 'mine']);
  });

  it('a full Drive: a group never names a list that isn’t there yet, for another PC to drop (D-199)', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.add('new', 'New', `${head('new')}- [ ] ${'long '.repeat(400)}[id:: nnnnnn]\n`);
    laptop.groupList = [{ id: 'g-new', name: 'Group', lists: ['groc', 'new'] }];
    drive.quota = 1900;
    expect((await laptop.sync()).status).toBe('quota');
    for (const pc of [work, laptop, work]) await pc.sync();
    expect(work.groupList.map((group) => group.lists)).toEqual([['groc']]);
    expect(laptop.groupList.map((group) => group.lists)).toEqual([['groc', 'new']]);
    drive.quota = Number.POSITIVE_INFINITY;
    for (const pc of [laptop, work, laptop, work]) await pc.sync();
    for (const pc of [laptop, work])
      expect(pc.groupList.map((group) => group.lists)).toEqual([['groc', 'new']]);
  });

  it('a full Drive: a task moved between lists meanwhile is never in neither there (D-199)', async () => {
    for (const [from, to] of [
      ['one', 'two'],
      ['two', 'one'],
    ] as const) {
      const { drive, laptop: a, work: b } = await twoPcs();
      for (const id of ['one', 'two'])
        a.add(id, id, `${head(id)}- [ ] Stays ${id} [id:: st${id}0]\n`);
      for (const pc of [a, b]) await pc.sync();
      drive.quota = 0;
      a.edit('groc', (text) => `${text}- [ ] No room [id:: noroom]\n`);
      expect((await a.sync()).status).toBe('quota');
      const task = `- [ ] Stays ${from} [id:: st${from}0]\n`;
      a.edit(from, (text) => text.replace(task, ''));
      a.edit(to, (text) => text + task);
      for (let run = 0; run < 3; run++) {
        expect((await a.sync()).status).toBe('quota');
        await b.sync();
        expect(`${b.text('one') ?? ''}${b.text('two') ?? ''}`).toContain(task);
        expect(b.trashedTasks).toEqual([]);
      }
      drive.quota = Number.POSITIVE_INFINITY;
      for (const pc of [a, b, a, b]) await pc.sync();
      for (const pc of [a, b]) {
        expect(pc.text(from)).not.toContain(`st${from}0`);
        expect(pc.text(to)?.split(`st${from}0`)).toHaveLength(2);
      }
    }
  });

  it('a full Drive: a list deleted there and edited here goes back up once there is room (D-199)', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.lists.delete('groc');
    await laptop.sync();
    work.edit('groc', (text) => `${text}- [ ] Kept [id:: kkkkkk]\n`);
    drive.quota = 0;
    for (let run = 0; run < 3; run++) {
      expect((await work.sync()).status).toBe('quota');
      expect(work.text('groc')).toContain('Kept');
    }
    drive.quota = Number.POSITIVE_INFINITY;
    for (const pc of [work, laptop, work]) await pc.sync();
    for (const pc of [work, laptop]) expect(pc.text('groc')).toContain('Kept');
    expect(work.engine.state.notices).toEqual([]);
  });

  it('a first sync: new files side by side, a few at a time; the same lists whatever is answered first or cut off (D-199)', async () => {
    let most = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.nat({ max: 4 }), { minLength: 40, maxLength: 80 }),
        fc.option(fc.integer({ min: 1, max: 45 }), { nil: 0 }),
        fc.boolean(),
        fc.boolean(),
        async (turns, cut, lost, together) => {
          const shared = 7;
          const drive = new FakeDrive();
          const pcs = ['A', 'B'].map((name) => new Pc(name, drive));
          const [a, b] = pcs as [Pc, Pc];
          let asked = 0;
          for (const pc of pcs) {
            let now = 0;
            let count = 0;
            pc.intercept(async (call) => {
              const mine = ++count;
              most = Math.max(most, ++now);
              try {
                for (let turn = turns[asked++ % turns.length] ?? 0; turn > 0; turn--)
                  await Promise.resolve();
                if (pc === a && mine === cut && !lost) throw new DriveError('offline');
                const answer = await call();
                if (pc === a && mine === cut) throw new DriveError('offline');
                return answer;
              } finally {
                now--;
              }
            });
            if (together)
              for (let list = 0; list < 7; list++) {
                const id = `${pc.device}${list}`;
                pc.add(id, `List ${id}`, `${head(id)}- [ ] Mine [id:: mine${id}]\n`);
              }
            for (let list = 0; list < shared; list++)
              pc.add(
                `list${list}`,
                `List ${list}`,
                `${head(`list${list}`)}- [ ] Both [id:: both${list}0]\n${pc === a ? `- [ ] Own [id:: own${list}00]\n` : ''}`,
              );
            pc.add(
              `only${pc.device}`,
              `Only ${pc.device}`,
              `${head(`only${pc.device}`)}- [ ] ${pc.device} [id:: only${pc.device}0]\n![](attachments/${pc.device}.png)\n`,
            );
            pc.attachments.set(`${pc.device}.png`, new Uint8Array(20));
          }
          if (together) await Promise.all([a.sync(), b.sync()]);
          for (const pc of [a, b, a, b, a]) await pc.sync();
          for (const pc of pcs) {
            for (let list = 0; list < shared; list++) {
              const text = pc.text(`list${list}`) ?? '';
              expect(text.split(`both${list}0`)).toHaveLength(2);
              expect(text.split(`own${list}00`)).toHaveLength(2);
            }
            expect([...pc.lists.keys()].sort()).toEqual([...a.lists.keys()].sort());
            expect([...pc.attachments.keys()].sort()).toEqual(['A.png', 'B.png']);
          }
          for (const id of a.lists.keys()) expect(b.text(id)).toBe(a.text(id));
          const made = drive.names().filter((name) => !name.endsWith('.json'));
          // (Two PCs at once make a file each; the newer one counts from then on.)
          if (!together) expect(made.length).toBe(new Set(made).size);
        },
      ),
      { numRuns: Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 300) / 5) },
    );
    expect(most).toBe(8);
  }, 300_000);

  describe('groups on a device that syncs only what was chosen (D-202)', () => {
    const work = { id: 'work', name: 'Work', lists: ['aaaa'] };
    const home = { id: 'home', name: 'Home', lists: ['bbbb'] };
    const start = async () => {
      const drive = new FakeDrive();
      const [pc, phone] = [new Pc('PC', drive), new Pc('PHONE', drive, 'chosen')];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.add('bbbb', 'Beta', head('bbbb'));
      pc.groupList = [{ ...work }, { ...home }];
      await pc.sync();
      return { pc: Object.assign(pc, { drive }), phone };
    };
    const inTurn = async (...all: Pc[]): Promise<void> => {
      for (const each of all) await each.sync();
    };

    it('nothing chosen: the others keep theirs', async () => {
      const { pc, phone } = await start();
      await inTurn(phone, phone, phone, pc);
      expect(pc.groupList).toEqual([work, home]);
      expect(phone.groupList).toEqual([]);
    });

    it('one chosen later comes here, and stays there', async () => {
      const { pc, phone } = await start();
      await inTurn(phone, phone);
      phone.engine.state.chosen = ['work'];
      await inTurn(phone, phone, pc, phone);
      expect(pc.groupList).toEqual([work, home]);
      expect(phone.groupList).toEqual([work]);
    });

    it('everything chosen later: all of them come here', async () => {
      const { pc, phone } = await start();
      await inTurn(phone, phone);
      phone.engine.state.mode = 'everything';
      await inTurn(phone, phone, pc, phone);
      for (const each of [pc, phone]) expect(each.groupList).toEqual([work, home]);
    });

    it('one chosen and deleted here is deleted for all, and only that one', async () => {
      const { pc, phone } = await start();
      phone.engine.state.chosen = ['work'];
      await inTurn(phone, pc, phone);
      phone.groupList = [];
      await inTurn(phone, pc, phone, pc);
      expect(pc.groupList).toEqual([home]);
      expect(phone.groupList).toEqual([]);
    });

    it('chosen while a sync is under way: it comes here with the next one', async () => {
      for (const everything of [false, true]) {
        const { pc, phone } = await start();
        await phone.sync();
        // (The last thing a run asks this side for, after the groups were merged.)
        const flags = phone as unknown as LocalSide;
        flags.agentFlags = async () => {
          if (everything) phone.engine.state.mode = 'everything';
          else phone.engine.state.chosen = ['work'];
          return {};
        };
        flags.applyAgentFlags = async () => undefined;
        await inTurn(phone, phone, phone, pc);
        expect(pc.groupList).toEqual([work, home]);
        expect(phone.groupList).toEqual(everything ? [work, home] : [work]);
      }
    });

    it('chosen while its lists are still looked at: it comes here with them', async () => {
      for (const everything of [false, true])
        for (let step = 1; step <= 12; step++) {
          const { pc, phone } = await start();
          await phone.sync();
          phone.add('nnnn', 'Notes', head('nnnn'));
          phone.engine.state.chosen = ['nnnn'];
          let steps = 0;
          const items = phone.items.bind(phone);
          const read = phone.read.bind(phone);
          const choose = (): void => {
            if (++steps !== step) return;
            if (everything) phone.engine.state.mode = 'everything';
            else phone.engine.state.chosen = ['nnnn', 'work'];
          };
          phone.items = () => (choose(), items());
          phone.read = (id) => (choose(), read(id));
          await phone.sync();
          phone.items = items;
          phone.read = read;
          await inTurn(phone, pc, phone, pc);
          for (const group of [work, ...(everything ? [home] : [])])
            if (steps >= step)
              expect([step, phone.groupList.find(({ id }) => id === group.id)]).toEqual([
                step,
                group,
              ]);
          expect([step, pc.groupList]).toEqual([step, [work, home]]);
        }
    });

    it('stopped, changed elsewhere, and synced again: what was added there stays', async () => {
      const { pc, phone } = await start();
      phone.engine.state.chosen = ['work'];
      await inTurn(phone, phone);
      phone.engine.state.stopped = ['work'];
      pc.add('cccc', 'Gamma', head('cccc'));
      pc.groupList = [{ ...work, lists: ['aaaa', 'cccc'] }, { ...home }];
      await inTurn(pc, phone, phone);
      phone.engine.state.stopped = [];
      await inTurn(phone, pc, phone, pc);
      expect(pc.groupList).toEqual([{ ...work, lists: ['aaaa', 'cccc'] }, home]);
    });

    it('a saved state of 1.12.0 keeps only the groups that sync here', () => {
      const saved = {
        flint: 1,
        mode: 'chosen',
        chosen: ['work'],
        stopped: [],
        groups: [work, home],
      };
      const groups = (more: object): string[] =>
        readState(JSON.stringify({ ...saved, ...more })).groups.map(({ id }) => id);
      expect(groups({})).toEqual(['work']);
      expect(groups({ stopped: ['work'] })).toEqual([]);
      expect(groups({ mode: 'everything', chosen: [] })).toEqual(['work', 'home']);
      expect(groups({ mode: 'everything', chosen: [], stopped: ['home'] })).toEqual(['work']);
      // A damaged entry costs nothing else.
      const damaged = readState(
        JSON.stringify({ ...saved, provider: 'microsoft', groups: [null, 1, work] }),
      );
      expect([damaged.groups, damaged.provider]).toEqual([[work], 'microsoft']);
    });

    it('a list of the group that is stopped and not here stays in it, in its place', async () => {
      const all = { ...work, lists: ['aaaa', 'bbbb', 'cccc'] };
      for (const mode of ['chosen', 'everything'] as const)
        for (const came of [false, true]) {
          const { pc, phone } = await start();
          pc.add('cccc', 'Gamma', head('cccc'));
          pc.groupList = [{ ...all }];
          await pc.sync();
          Object.assign(phone.engine.state, { mode, chosen: mode === 'chosen' ? ['work'] : [] });
          if (came) await inTurn(phone, pc, phone);
          phone.engine.state.stopped = ['bbbb'];
          phone.lists.delete('bbbb');
          phone.groupList = phone.groupList.map((group) => ({
            ...group,
            lists: group.lists.filter((id) => id !== 'bbbb'),
          }));
          await inTurn(phone, pc, phone, pc);
          expect(pc.groupList).toEqual([all]);
          // Taken out here by hand, one that is here goes for all; so does a list deleted here.
          phone.groupList = [{ ...work, lists: ['cccc'] }];
          await inTurn(phone, pc, phone, pc);
          expect(pc.groupList).toEqual([{ ...work, lists: ['bbbb', 'cccc'] }]);
          phone.lists.delete('cccc');
          phone.groupList = [{ ...work, lists: [] }];
          await inTurn(phone, pc, phone, pc);
          expect(pc.groupList).toEqual([{ ...work, lists: ['bbbb'] }]);
          expect([...pc.lists.keys()].sort()).toEqual(['aaaa', 'bbbb']);
        }
    });

    it('what is hidden from agents stays so in Drive, also of lists that don’t sync here', async () => {
      const { pc, phone } = await start();
      const at = '2026-03-10T08:00:00.000Z';
      const flags = (each: Pc, own: Record<string, AgentFlag>): void => {
        Object.assign(each, {
          agentFlags: () => Promise.resolve({ ...own }),
          applyAgentFlags: (more: Record<string, AgentFlag>) =>
            Promise.resolve(void Object.assign(own, more)),
        });
      };
      const [here, there]: Record<string, AgentFlag>[] = [
        { aaaa: { hidden: true, at }, bbbb: { hidden: true, at }, home: { hidden: true, at } },
        {},
      ];
      flags(pc, here ?? {});
      flags(phone, there ?? {});
      phone.engine.state.chosen = ['aaaa'];
      const { drive } = pc;
      const inDrive = (): unknown =>
        (JSON.parse(drive.contents('meta').get('items.json') ?? '{}') as { agents?: unknown })
          .agents;
      const files = (): string =>
        drive
          .list(pc.engine.state.folderId ?? '')
          .map(({ flintId, revision }) => `${flintId} ${revision}`)
          .join();
      await inTurn(pc, phone);
      const [marks, before] = [inDrive(), files()];
      expect(marks).toEqual(here);
      expect(there).toEqual({ aaaa: { hidden: true, at }, home: { hidden: true, at } });
      await inTurn(phone, pc, phone, pc);
      // And neither writes the file again and again.
      expect([inDrive(), files()]).toEqual([marks, before]);
      // A list deleted takes its mark along.
      pc.lists.delete('bbbb');
      await inTurn(pc, phone, pc);
      expect(Object.keys(inDrive() as object)).toEqual(['aaaa', 'home']);
    });

    it('mixed devices, whatever they choose, stop and regroup: only what someone took away is gone', async () => {
      const LISTS = ['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'];
      const act = fc.record({
        who: fc.nat({ max: 2 }),
        kind: fc.nat({ max: 9 }),
        one: fc.nat({ max: 30 }),
        two: fc.nat({ max: 30 }),
      });
      await fc.assert(
        fc.asyncProperty(fc.array(act, { minLength: 1, maxLength: 14 }), async (acts) => {
          const drive = new FakeDrive();
          const all = ['PC', 'LAPTOP', 'PHONE'].map((name) => new Pc(name, drive));
          const [pc] = all as [Pc];
          for (const id of LISTS) pc.add(id, id, head(id));
          const first: LocalGroup[] = [
            { id: 'g1', name: 'One', lists: ['aaaa', 'bbbb'] },
            { id: 'g2', name: 'Two', lists: ['cccc'] },
            { id: 'g3', name: 'Three', lists: [] },
          ];
          pc.groupList = first.map((group) => ({ ...group }));
          for (const each of [...all, ...all]) await each.sync();
          /** What someone deleted, renamed or put elsewhere: anything else has to be as it was. */
          const touched = new Set<string>();
          for (const { who, kind, one, two } of acts) {
            const each = all[who] ?? pc;
            const { state } = each.engine;
            const synced = (id: string): boolean => each.engine.wanted(id, () => []);
            const mine = each.groupList.filter(({ id }) => synced(id));
            const group = mine[one % Math.max(1, mine.length)];
            const other = mine[two % Math.max(1, mine.length)];
            const change = (id: string, next: (group: LocalGroup) => LocalGroup): void => {
              each.groupList = each.groupList.map((old) => (old.id === id ? next(old) : old));
            };
            if (kind === 0 && who > 0) {
              const ids = [...LISTS, 'g1', 'g2', 'g3'];
              state.mode = 'chosen';
              state.chosen = ids.filter((_, index) => ((one * 31 + two) >> index) % 2 === 1);
              state.stopped = state.stopped.filter((id) => !state.chosen.includes(id));
              await each.sync();
            } else if (kind === 1) {
              Object.assign(state, { mode: 'everything', chosen: [], stopped: [] });
              await each.sync();
            } else if (kind === 2 && who > 0) {
              const id = [...LISTS, 'g1', 'g2'][one % 7] ?? 'aaaa';
              // As the app does: forgotten at once, then a sync (if it is online).
              const members = each.groupList.find((old) => old.id === id)?.lists ?? [];
              each.engine.stop([id], false, () => members);
              for (const list of [id, ...members]) delete state.items[list];
              if (one % 3 > 0) await each.sync();
              // Its copy here may go as well.
              if (two % 2 === 0 && each.lists.delete(id))
                each.groupList = each.groupList.map((old) => ({
                  ...old,
                  lists: old.lists.filter((list) => list !== id),
                }));
            } else if (kind === 3 && group) {
              touched.add(`name ${group.id}`);
              change(group.id, (old) => ({ ...old, name: `${old.name}!` }));
            } else if (kind === 4 && group && other && group !== other && group.lists.length > 0) {
              const list = group.lists[two % group.lists.length] ?? '';
              touched.add(`list ${list}`);
              change(group.id, (old) => ({ ...old, lists: old.lists.filter((id) => id !== list) }));
              change(other.id, (old) => ({ ...old, lists: [...old.lists, list] }));
            } else if (kind === 5 && group && two % 3 === 0) {
              touched.add(`group ${group.id}`);
              each.groupList = each.groupList.filter(({ id }) => id !== group.id);
            } else if (kind === 6 && group) {
              change(group.id, (old) => ({ ...old, lists: [...old.lists].reverse() }));
            } else await each.sync();
            drive.clock += 200_000;
          }
          const settle = async (): Promise<void> => {
            for (let round = 0; round < 4; round++) for (const each of all) await each.sync();
          };
          const files = (): string =>
            drive
              .list(pc.engine.state.folderId ?? '')
              .map(({ flintId, revision }) => `${flintId} ${revision}`)
              .join();
          await settle();
          const before = files();
          for (const each of all) {
            await each.sync();
            expect(files()).toBe(before);
          }
          expect([...pc.lists.keys()].sort()).toEqual(LISTS);
          for (const { id, name, lists } of first) {
            if (touched.has(`group ${id}`)) continue;
            const now = pc.groupList.find((group) => group.id === id);
            expect([id, now?.name.replace(/!+$/, '')]).toEqual([id, name]);
            if (!touched.has(`name ${id}`)) expect([id, now?.name]).toEqual([id, name]);
            for (const list of lists)
              if (!touched.has(`list ${list}`))
                expect([id, list, now?.lists.includes(list)]).toEqual([id, list, true]);
          }
          // All of them on everything: they have the same.
          for (const each of all)
            Object.assign(each.engine.state, { mode: 'everything', chosen: [], stopped: [] });
          await settle();
          const groups = (each: Pc): unknown =>
            each.groupList
              .map(({ id, name, lists }) => [id, name, [...lists].sort()])
              .sort(([one], [two]) => (String(one) < String(two) ? -1 : 1));
          for (const each of all) expect(groups(each)).toEqual(groups(pc));
        }),
        { numRuns: Number(process.env['FLINT_FUZZ_RUNS'] ?? 300), ...SAME_RUNS },
      );
    }, 120_000);

    it('a list that is in a group twice here is there once after a sync', async () => {
      const { pc, phone } = await start();
      phone.engine.state.mode = 'everything';
      await inTurn(phone, pc);
      phone.groupList = [{ ...work, lists: ['aaaa', 'aaaa'] }, { ...home }];
      await inTurn(phone, pc, phone);
      for (const each of [pc, phone]) expect(each.groupList).toEqual([work, home]);
    });

    it('a list hidden from agents is hidden on every device, from the moment it is there', async () => {
      const at = '2026-03-10T08:00:00.000Z';
      const { pc, phone } = await start();
      const { drive } = pc;
      const own = new Map<Pc, Record<string, AgentFlag>>();
      const open: string[] = [];
      const marked = (each: Pc, flags: Record<string, AgentFlag> = {}): Pc => {
        own.set(each, flags);
        const write = each.write.bind(each);
        Object.assign(each, {
          agentFlags: () => Promise.resolve({ ...flags }),
          applyAgentFlags: (more: Record<string, AgentFlag>) =>
            Promise.resolve(void Object.assign(flags, more)),
          write: async (id: string, text: string, name: string) => {
            if (id === 'aaaa' && flags[id]?.hidden !== true) open.push(each.device);
            return write(id, text, name);
          },
        });
        return each;
      };
      marked(pc, { aaaa: { hidden: true, at } });
      marked(phone);
      phone.engine.state.chosen = ['bbbb'];
      const all = [pc, phone];
      // Another device joins after each sync of the one that doesn't have the list.
      for (const name of ['LAPTOP', 'TABLET', 'DESK']) {
        await inTurn(...all, phone);
        const next = marked(new Pc(name, drive));
        await next.sync();
        expect([name, own.get(next)?.['aaaa']]).toEqual([name, { hidden: true, at }]);
        all.push(next);
      }
      for (let round = 0; round < 3; round++) await inTurn(phone, ...all);
      for (const each of all)
        if (each !== phone) expect(own.get(each)?.['aaaa']).toEqual({ hidden: true, at });
      expect(open).toEqual([]);
      // Chosen there later, it comes hidden as well; shown again on one, it is on all.
      phone.engine.state.chosen = ['aaaa', 'bbbb'];
      await phone.sync();
      expect([own.get(phone)?.['aaaa'], open]).toEqual([{ hidden: true, at }, []]);
      const later = '2026-03-10T09:30:00.000Z';
      Object.assign(own.get(pc) ?? {}, { aaaa: { hidden: false, at: later } });
      await inTurn(...all, ...all);
      for (const each of all) expect(own.get(each)?.['aaaa']).toEqual({ hidden: false, at: later });
    });

    it('a list of the group that can’t come here now stays in it', async () => {
      const all = { ...work, lists: ['aaaa', 'cccc'] };
      for (const why of ['refused', 'of a newer Flint', 'its name is taken'] as const) {
        const { pc, phone } = await start();
        const text = head('cccc');
        pc.add(
          'cccc',
          'Gamma',
          why === 'of a newer Flint' ? text.replace('flint: 1', 'flint: 99') : text,
        );
        pc.groupList = [{ ...all }];
        await pc.sync();
        phone.engine.state.chosen = ['work'];
        const write = phone.write.bind(phone);
        if (why === 'its name is taken')
          phone.write = (id, body, name) =>
            id === 'cccc' ? Promise.reject(new Error('EBUSY')) : write(id, body, name);
        const read = pc.drive.read.bind(pc.drive);
        if (why === 'refused')
          pc.drive.read = (file) => {
            const { id } = file;
            if (
              pc.drive
                .list(pc.engine.state.folderId ?? '')
                .some((each) => each.id === id && each.flintId === 'cccc')
            )
              throw new DriveError('other', 'Drive answered 403');
            return read(file);
          };
        for (let round = 0; round < 3; round++) {
          await phone.sync().catch(() => undefined);
          await pc.sync().catch(() => undefined);
          expect([why, pc.groupList]).toEqual([why, [all]]);
        }
      }
    });

    it('one stopped and synced again before the next sync: what changed elsewhere comes', async () => {
      for (const what of ['renamed', 'a list taken out', 'deleted'] as const) {
        const { pc, phone } = await start();
        phone.engine.state.mode = 'everything';
        await inTurn(phone, pc);
        phone.engine.stop(['work'], false, () => ['aaaa']);
        phone.engine.start(['work', 'aaaa']);
        const now =
          what === 'deleted'
            ? []
            : [what === 'renamed' ? { ...work, name: 'Office' } : { ...work, lists: [] }];
        pc.groupList = [...now, { ...home }];
        await inTurn(pc, phone, pc);
        for (const each of [pc, phone])
          expect([what, each.groupList]).toEqual([what, [...now, home]]);
      }
    });

    it('one stopped, deleted here and synced again before the next sync: it comes back', async () => {
      const { pc, phone } = await start();
      phone.engine.state.chosen = ['work'];
      await inTurn(phone, phone);
      phone.engine.stop(['work'], false, () => ['aaaa']);
      phone.groupList = [];
      Object.assign(phone.engine.state, { mode: 'everything', chosen: [], stopped: [] });
      await inTurn(phone, pc, phone);
      for (const each of [pc, phone]) expect(each.groupList).toEqual([work, home]);
    });

    it('the order of the lists in a group is each PC’s own (D-161 Q3), and never written for itself', async () => {
      const { pc, phone } = await start();
      phone.engine.state.mode = 'everything';
      pc.groupList = [{ ...work, lists: ['aaaa', 'bbbb'] }];
      await inTurn(pc, phone, pc, phone);
      pc.groupList = [{ ...work, lists: ['bbbb', 'aaaa'] }];
      const file = (): string =>
        pc.drive
          .list(pc.engine.state.folderId ?? '')
          .filter(({ flintId }) => flintId === 'groups.json')
          .map(({ version, revision }) => `${version} ${revision}`)
          .join();
      const before = file();
      for (const each of [pc, phone, pc, phone]) {
        await each.sync();
        expect(file()).toBe(before);
      }
      expect(pc.groupList).toEqual([{ ...work, lists: ['bbbb', 'aaaa'] }]);
      expect(phone.groupList).toEqual([{ ...work, lists: ['aaaa', 'bbbb'] }]);
      // One added there comes here, the order as it is; and deleted there, the group goes here too.
      phone.add('cccc', 'Gamma', head('cccc'));
      phone.groupList = [{ ...work, lists: ['cccc', 'aaaa', 'bbbb'] }];
      await inTurn(phone, pc);
      expect(pc.groupList).toEqual([{ ...work, lists: ['bbbb', 'aaaa', 'cccc'] }]);
      phone.groupList = [];
      await inTurn(phone, pc);
      expect(pc.groupList).toEqual([]);
    });

    it('a state from before, that knows them all: nothing is deleted', async () => {
      for (const chosen of [[], ['work']]) {
        const { pc, phone } = await start();
        phone.engine.state.groups = [{ ...work }, { ...home }];
        await phone.sync();
        phone.engine.state.chosen = chosen;
        await inTurn(phone, phone, pc);
        expect(pc.groupList).toEqual([work, home]);
      }
    });
  });

  describe('locked notes, on every device from the first moment (NOTE-11, D-216)', () => {
    const at = '2026-03-10T08:00:00.000Z';
    const later = '2026-03-10T08:30:00.000Z';
    /** As the phone: it knows locks, and nothing of Hidden from agents. */
    class Locks extends Pc {
      readonly locks: Record<string, LockFlag> = {};
      damaged = false;
      full = false;
      lockFlags = (): Promise<Record<string, LockFlag> | null> =>
        Promise.resolve(this.damaged ? null : { ...this.locks });
      applyLockFlags = (more: Readonly<Record<string, LockFlag>>): Promise<boolean> => {
        if (!this.full && !this.damaged) Object.assign(this.locks, more);
        return Promise.resolve(!this.full);
      };
      readable(id: string): boolean {
        return this.lists.has(id) && !this.damaged && !this.locks[id]?.locked;
      }
    }
    const inTurn = async (...all: Pc[]): Promise<void> => {
      for (const each of all) await each.sync();
    };
    const pair = (): { drive: FakeDrive; pc: Locks; phone: Locks } => {
      const drive = new FakeDrive();
      const [pc, phone] = [new Locks('PC', drive), new Locks('PHONE', drive)];
      delete (phone as Partial<LocalSide>).agentFlags;
      return { drive, pc, phone };
    };
    const inDrive = (drive: FakeDrive): unknown =>
      (JSON.parse(drive.contents('meta').get('items.json') ?? '{}') as { locks?: unknown }).locks;

    it('a new locked note comes locked, whichever step another device looks at', async () => {
      const drive = new FakeDrive();
      const view = { ...drive.as() };
      const pc = new Locks('PC', drive, 'everything', emptyState(), view);
      for (const id of ['aaaa', 'bbbb']) pc.add(id, id, head(id));
      await inTurn(pc, pc);
      pc.add('ssss', 'ssss', head('ssss'));
      pc.locks['ssss'] = { locked: true, at };
      const real = { ...view };
      const read: string[] = [];
      let steps = 0;
      const look = async (what: string): Promise<void> => {
        const next = new Locks(`NEW${++steps}`, drive);
        const write = next.write.bind(next);
        next.write = async (id, text, name) => {
          const used = await write(id, text, name);
          if (id === 'ssss' && next.readable(id)) read.push(`arriving, before ${what}`);
          return used;
        };
        await next.sync();
        if (next.readable('ssss')) read.push(`before ${what}`);
      };
      view.create = async (...args) => {
        await look(`create ${args[3]}`);
        return real.create(...args);
      };
      view.update = async (...args) => {
        await look(`update ${args[0].flintId}`);
        return real.update(...args);
      };
      await pc.sync();
      Object.assign(view, real);
      await look('nothing more');
      expect(steps).toBeGreaterThan(2);
      expect(read).toEqual([]);
      expect(drive.contents('list').has('ssss')).toBe(true);
    });

    it('the later change wins, both ways, and is written once', async () => {
      const { drive, pc, phone } = pair();
      pc.add('aaaa', 'Alpha', head('aaaa'));
      await inTurn(pc, phone);
      phone.locks['aaaa'] = { locked: true, at };
      await inTurn(phone, pc);
      expect(pc.locks).toEqual({ aaaa: { locked: true, at } });
      pc.locks['aaaa'] = { locked: false, at: later };
      await inTurn(pc, phone);
      expect(phone.locks).toEqual({ aaaa: { locked: false, at: later } });
      const files = (): string =>
        drive
          .list(pc.engine.state.folderId ?? '')
          .map(({ flintId, revision }) => `${flintId} ${revision}`)
          .join();
      const before = files();
      await inTurn(phone, pc, phone);
      expect([files(), inDrive(drive)]).toEqual([before, { aaaa: { locked: false, at: later } }]);
    });

    it('a clock that is ahead: taken once, and the lock can be taken off elsewhere', async () => {
      const { drive, pc, phone } = pair();
      const taken: string[] = [];
      const marks = new LockMarks();
      marks.take(null);
      pc.lockFlags = () => Promise.resolve(marks.changes());
      pc.applyLockFlags = (more) => {
        for (const [id, change] of Object.entries(more))
          if (marks.adopt(id, change)) taken.push(id);
        return Promise.resolve(true);
      };
      pc.add('aaaa', 'Alpha', head('aaaa'));
      await inTurn(pc, phone);
      phone.locks['aaaa'] = { locked: true, at: '2026-03-10T23:00:00.000Z' };
      await inTurn(phone, pc, pc, phone, pc);
      expect([marks.isLocked('aaaa'), taken]).toEqual([true, ['aaaa']]);
      marks.set('aaaa', false, new Date(at));
      await inTurn(pc, phone, pc);
      expect([marks.isLocked('aaaa'), phone.locks['aaaa']?.locked]).toEqual([false, false]);
      expect(inDrive(drive)).toMatchObject({ aaaa: { locked: false } });
    });

    it('a device that doesn’t know locks keeps them in Drive', async () => {
      const { drive, pc } = pair();
      const old = new Pc('OLD', drive);
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.locks['aaaa'] = { locked: true, at };
      await inTurn(pc, old);
      old.add('bbbb', 'Beta', head('bbbb'));
      old.flags = { bbbb: { hidden: true, at } };
      await inTurn(old, pc, old);
      expect(inDrive(drive)).toEqual({ aaaa: { locked: true, at } });
      expect(pc.locks).toEqual({ aaaa: { locked: true, at } });
    });

    it('while its locks can’t be read, nothing new goes up; one that can’t be kept doesn’t come', async () => {
      const { drive, pc, phone } = pair();
      pc.add('aaaa', 'Alpha', head('aaaa'));
      await inTurn(pc, phone);
      phone.damaged = true;
      phone.add('ssss', 'ssss', head('ssss'));
      await inTurn(phone, phone);
      expect(drive.contents('list').has('ssss')).toBe(false);
      phone.damaged = false;
      phone.locks['ssss'] = { locked: true, at };
      pc.full = true;
      await inTurn(phone, pc);
      expect([drive.contents('list').has('ssss'), pc.lists.has('ssss')]).toEqual([true, false]);
      pc.full = false;
      await inTurn(pc);
      expect([pc.lists.has('ssss'), pc.readable('ssss')]).toEqual([true, false]);
    });

    it('a deleted note takes its lock along, and brings it back', async () => {
      const { drive, pc, phone } = pair();
      for (const id of ['aaaa', 'ssss']) pc.add(id, id, head(id));
      pc.locks['ssss'] = { locked: true, at };
      await inTurn(pc, phone);
      const note = pc.lists.get('ssss') ?? { name: 'ssss', text: head('ssss') };
      pc.lists.delete('ssss');
      await inTurn(pc, phone, pc);
      expect([inDrive(drive), phone.lists.has('ssss')]).toEqual([{}, false]);
      pc.lists.set('ssss', note);
      await inTurn(pc, phone);
      expect([phone.lists.has('ssss'), phone.readable('ssss')]).toEqual([true, false]);
    });
  });

  describe('hidden from agents, on every device from the first moment (AGENT-06, D-204)', () => {
    const at = '2026-03-10T08:00:00.000Z';
    const later = '2026-03-10T08:30:00.000Z';
    /** A device with marks and what agents could read on it, looked at after every step it takes. */
    class Marked extends Pc {
      readonly drive: FakeDrive;
      readonly view: { -readonly [K in keyof Drive]: Drive[K] };
      constructor(device: string, drive: FakeDrive) {
        const view = { ...drive.as() };
        super(device, drive, 'everything', emptyState(), view);
        [this.drive, this.view] = [drive, view];
      }
      readonly marks: Record<string, AgentFlag> = {};
      readonly withGroup = new Set<string>();
      override agentFlags = (): Promise<Record<string, AgentFlag> | null> =>
        Promise.resolve(this.damaged ? null : { ...this.marks });
      override applyAgentFlags = (more: Readonly<Record<string, AgentFlag>>): Promise<boolean> => {
        if (!this.full) Object.assign(this.marks, more);
        return Promise.resolve(!this.full);
      };
      hideWithGroup = (hidden: readonly string[], looked: readonly string[]): Promise<void> => {
        for (const id of looked) this.withGroup.delete(id);
        for (const id of hidden) if (!this.shownHere.has(id)) this.withGroup.add(id);
        return Promise.resolve();
      };
      readonly shownHere = new Set<string>();
      /** Its marks are in a file that can’t be read, or can’t be written. */
      damaged = false;
      full = false;
      hide(id: string, hidden = true, when = at): void {
        this.marks[id] = { hidden, at: when };
      }
      /** As the agents' API tells it: by its own mark, its group's here, or its group's elsewhere. */
      readable(id: string): boolean {
        if (!this.lists.has(id)) return false;
        const group = this.groupList.find(({ lists }) => lists.includes(id));
        return !(
          this.marks[id]?.hidden ||
          (group && this.marks[group.id]?.hidden) ||
          this.withGroup.has(id)
        );
      }
    }
    const devices = (...names: string[]): Marked[] => {
      const drive = new FakeDrive();
      return names.map((name) => new Marked(name, drive));
    };
    const inTurn = async (...all: Pc[]): Promise<void> => {
      for (const each of all) await each.sync();
    };
    /** `pc` syncs, and before each of its steps in Drive a new device does its first sync. */
    const joining = async (
      pc: Marked,
      secret: readonly string[],
      stop = false,
    ): Promise<{ read: string[]; steps: number }> => {
      const { drive } = pc;
      const read: string[] = [];
      let steps = 0;
      let busy = false;
      const { view } = pc;
      const real = { ...view };
      const look = async (what: string): Promise<void> => {
        if (busy) return;
        busy = true;
        steps++;
        const next = new Marked(`NEW${steps}`, drive);
        const write = next.write.bind(next);
        next.write = async (id, text, name) => {
          const used = await write(id, text, name);
          if (next.readable(id) && secret.includes(id)) read.push(`${id} arriving, before ${what}`);
          return used;
        };
        await next.sync();
        for (const id of secret) if (next.readable(id)) read.push(`${id}, before ${what}`);
        busy = false;
      };
      view.create = async (...args) => {
        await look(`create ${args[3]}`);
        if (stop && !busy && args[1] === 'list') throw new DriveError('offline');
        return real.create(...args);
      };
      view.update = async (...args) => {
        await look(`update ${args[0].flintId}`);
        return real.update(...args);
      };
      await pc.sync();
      Object.assign(view, real);
      await look('nothing more');
      return { read, steps };
    };

    it('a new list goes up after its mark, whoever looks in between', async () => {
      const [pc] = devices('PC') as [Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      await inTurn(pc, pc);
      pc.add('ssss', 'Secret', head('ssss'));
      pc.hide('ssss');
      const { read, steps } = await joining(pc, ['ssss']);
      expect(steps).toBeGreaterThan(2);
      expect(read).toEqual([]);
    });

    it('a new list in a hidden group, and a new hidden group with old lists', async () => {
      const [pc] = devices('PC') as [Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: [] }];
      pc.hide('work');
      await inTurn(pc, pc);
      pc.add('ssss', 'Secret', head('ssss'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
      expect((await joining(pc, ['ssss'])).read).toEqual([]);
      pc.add('tttt', 'Too', head('tttt'));
      pc.groupList = [...pc.groupList, { id: 'home', name: 'Home', lists: ['tttt'] }];
      pc.hide('home');
      expect((await joining(pc, ['ssss', 'tttt'])).read).toEqual([]);
      // Nothing of it stays behind once the groups say it.
      await inTurn(pc, pc);
      expect(pc.drive.contents('meta').get('items.json')).not.toContain('hiddenWith');
    });

    it('a first sync of everything, cut off after its marks', async () => {
      for (const stop of [false, true]) {
        const [pc] = devices('PC') as [Marked];
        for (const id of ['aaaa', 'ssss', 'tttt']) pc.add(id, id, head(id));
        pc.groupList = [{ id: 'work', name: 'Work', lists: ['tttt'] }];
        pc.hide('ssss');
        pc.hide('work');
        expect((await joining(pc, ['ssss', 'tttt'], stop)).read).toEqual([]);
      }
    });

    it('a list deleted and put back, its mark with it', async () => {
      const [pc] = devices('PC') as [Marked];
      for (const id of ['aaaa', 'ssss']) pc.add(id, id, head(id));
      pc.hide('ssss');
      await inTurn(pc, pc);
      const list = pc.lists.get('ssss') ?? { name: 'ssss', text: head('ssss') };
      pc.lists.delete('ssss');
      await inTurn(pc, pc);
      expect(pc.drive.contents('meta').get('items.json')).not.toContain('ssss');
      pc.lists.set('ssss', list);
      expect((await joining(pc, ['ssss'])).read).toEqual([]);
    });

    it('a device that has the list, but not its hidden group', async () => {
      const [pc, phone] = devices('PC', 'PHONE') as [Marked, Marked];
      for (const id of ['aaaa', 'ssss']) pc.add(id, id, head(id));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
      pc.hide('work');
      Object.assign(phone.engine.state, { mode: 'chosen', chosen: ['ssss'] });
      await inTurn(pc, phone, pc, phone);
      expect([phone.groupList, phone.readable('ssss')]).toEqual([[], false]);
      // Its sync stopped: as it was.
      phone.engine.stop(['ssss'], false, () => []);
      await inTurn(phone);
      expect(phone.readable('ssss')).toBe(false);
      phone.engine.start(['ssss']);
      // Shown there by hand, or its group shown to agents on the other: it is.
      phone.shownHere.add('ssss');
      await inTurn(phone, pc, phone);
      expect([phone.readable('ssss'), pc.readable('ssss')]).toEqual([true, false]);
      phone.shownHere.delete('ssss');
      pc.hide('work', false, later);
      await inTurn(pc, phone);
      expect(phone.readable('ssss')).toBe(true);
    });

    it('devices join, choose, are cut off anywhere and move hidden lists: none can be read, ever', async () => {
      const act = fc.record({
        who: fc.nat({ max: 5 }),
        kind: fc.nat({ max: 11 }),
        one: fc.nat({ max: 30 }),
        two: fc.nat({ max: 30 }),
      });
      await fc.assert(
        fc.asyncProperty(fc.array(act, { minLength: 1, maxLength: 16 }), async (acts) => {
          const all = devices('PC', 'LAPTOP');
          const [pc] = all as [Marked];
          const { drive } = pc;
          const secret = new Set(['hhhh', 'gggg']);
          for (const id of ['aaaa', 'bbbb', 'hhhh', 'gggg']) pc.add(id, id, head(id));
          pc.groupList = [
            { id: 'open', name: 'Open', lists: ['aaaa'] },
            { id: 'work', name: 'Work', lists: ['gggg'] },
            { id: 'home', name: 'Home', lists: [] },
          ];
          for (const id of ['hhhh', 'work', 'home']) pc.hide(id);
          const read: string[] = [];
          const looked = (each: Marked, when: string): void => {
            for (const id of secret)
              if (each.readable(id)) read.push(`${id} on ${each.device}, ${when}`);
          };
          const watch = (each: Marked): Marked => {
            const write = each.write.bind(each);
            each.write = async (id, text, name) => {
              const used = await write(id, text, name);
              looked(each, `${id} written`);
              return used;
            };
            return each;
          };
          all.forEach(watch);
          /** A sync, its requests failing from the `stop`th on. */
          const sync = async (each: Marked, stop = Infinity): Promise<void> => {
            const real = { ...each.view };
            let left = stop;
            for (const [name, call] of Object.entries(real) as [
              string,
              (...args: never[]) => unknown,
            ][])
              if (name !== 'holds')
                Object.assign(each.view, {
                  [name]: (...args: never[]) =>
                    --left < 0 ? Promise.reject(new DriveError('offline')) : call(...args),
                });
            await each.sync();
            Object.assign(each.view, real);
            looked(each, `after a sync${stop < Infinity ? ` stopped at ${stop}` : ''}`);
          };
          let made = 0;
          for (const { who, kind, one, two } of acts) {
            const each = all[who % all.length] ?? pc;
            const { state } = each.engine;
            const wanted = (id: string): boolean => each.engine.wanted(id, () => []);
            if (kind === 0 && all.length < 5)
              all.push(watch(new Marked(`NEW${all.length}`, drive)));
            else if (kind === 1 && each !== pc) {
              const ids = [...drive.contents('list').keys(), 'open', 'work', 'home'];
              state.mode = 'chosen';
              state.chosen = ids.filter((_, index) => ((one * 31 + two) >> (index % 10)) % 2 === 1);
            } else if (kind === 2)
              Object.assign(state, { mode: 'everything', chosen: [], stopped: [] });
            else if (kind === 3 || kind === 4) {
              // A new list, hidden by itself or in a hidden group that is here.
              const id = `n${String(++made).padStart(3, '0')}`;
              const group = each.groupList.find(({ id: of }) => of === (one % 2 ? 'work' : 'home'));
              each.add(id, id, head(id));
              secret.add(id);
              if (kind === 3 || !group || !each.marks[group.id]?.hidden) each.hide(id);
              else
                each.groupList = each.groupList.map((old) =>
                  old === group ? { ...old, lists: [...old.lists, id] } : old,
                );
            } else if (kind === 5) {
              // From one hidden group to the other, both here; synced before a group stops syncing here
              // (one that doesn’t sync hides its lists only on its own device).
              const [from, to] = one % 2 ? ['work', 'home'] : ['home', 'work'];
              const source = each.groupList.find(({ id }) => id === from);
              const id = source?.lists[two % Math.max(1, source.lists.length)];
              if (
                id &&
                each.groupList.some(({ id: of }) => of === to) &&
                wanted('work') &&
                wanted('home')
              )
                each.groupList = each.groupList.map((old) =>
                  old.id === from
                    ? { ...old, lists: old.lists.filter((list) => list !== id) }
                    : old.id === to
                      ? { ...old, lists: [...old.lists, id] }
                      : old,
                );
              await sync(each);
            } else await sync(each, kind > 8 ? 1 + ((one * 31 + two) % 40) : undefined);
            drive.clock += 200_000;
            looked(each, 'after a step');
          }
          for (let round = 0; round < 4; round++) for (const each of all) await sync(each);
          expect(read).toEqual([]);
        }),
        { numRuns: Number(process.env['FLINT_FUZZ_RUNS'] ?? 300), ...SAME_RUNS },
      );
    }, 120_000);

    /** The next write of items.json is refused, as another device wrote it. */
    const refuse = (pc: Marked, times = 1): void => {
      const { update } = pc.view;
      let left = times;
      pc.view.update = (...args) =>
        args[0].flintId === 'items.json' && left-- > 0
          ? Promise.reject(new DriveError('changed'))
          : update(...args);
    };

    it('one held back for its marks: deleted elsewhere and edited here, it still comes back', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.add('ssss', 'Secret', head('ssss') + '- [ ] one [id:: one001]\n');
      pc.hide('ssss');
      await inTurn(pc, other, pc);
      other.lists.delete('ssss');
      await inTurn(other);
      pc.add('ssss', 'Secret', (pc.lists.get('ssss')?.text ?? '').replace('one', 'one typed'));
      refuse(pc);
      for (let round = 0; round < 4; round++) {
        await inTurn(pc, other);
        pc.drive.clock += 40_000;
        pc.clock += 40_000;
      }
      expect([pc.engine.state.notices, other.lists.get('ssss')?.text]).toEqual([
        [],
        expect.stringContaining('one typed'),
      ]);
      expect(other.readable('ssss')).toBe(false);
    });

    it('a task moved into one held back stays where it was for the others until then', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      const task = '- [ ] milk [id:: mil001]\n';
      pc.add('aaaa', 'Alpha', head('aaaa') + task);
      await inTurn(pc, other, pc);
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.add('ssss', 'Secret', head('ssss') + task);
      pc.hide('ssss');
      refuse(pc);
      await inTurn(pc, other);
      expect(other.trashedTasks).toEqual([]);
      expect(other.lists.get('aaaa')?.text).toContain('milk');
      await inTurn(pc, other);
      expect([other.lists.get('aaaa')?.text, other.lists.get('ssss')?.text]).toEqual([
        head('aaaa'),
        head('ssss') + task,
      ]);
      expect(other.trashedTasks).toEqual([]);
    });

    it('a list that gives tasks to two held back is held once, and no other with it', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      const [milk, eggs, oat] = ['mil001', 'egg001', 'oat001'].map(
        (id) => `- [ ] ${id.slice(0, 3)} [id:: ${id}]\n`,
      ) as [string, string, string];
      pc.add('aaaa', 'Alpha', head('aaaa') + milk + eggs);
      pc.add('bbbb', 'Beta', head('bbbb') + oat);
      await inTurn(pc, other, pc);
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.add('bbbb', 'Beta', head('bbbb'));
      for (const [id, text] of [
        ['ssss', milk],
        ['tttt', eggs],
      ] as const) {
        pc.add(id, id, head(id) + text);
        pc.hide(id);
      }
      pc.add('zzzz', 'Plain', head('zzzz') + oat);
      refuse(pc);
      await inTurn(pc, other);
      expect(other.trashedTasks).toEqual([]);
      await inTurn(pc, other);
      expect([other.trashedTasks, [...other.lists.keys()].sort()]).toEqual([
        [],
        ['aaaa', 'bbbb', 'ssss', 'tttt', 'zzzz'],
      ]);
    });

    it('its group stops syncing here before it named the list: hidden still', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: [] }];
      pc.hide('work');
      await inTurn(pc, other, pc);
      pc.add('ssss', 'Secret', head('ssss'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
      const { update } = pc.view;
      pc.view.update = (...args) =>
        args[0].flintId === 'groups.json'
          ? Promise.reject(new DriveError('offline'))
          : update(...args);
      await inTurn(pc);
      pc.view.update = update;
      Object.assign(pc.engine.state, { mode: 'chosen', chosen: [] });
      await inTurn(pc, other, pc, other);
      expect([other.lists.has('ssss'), other.readable('ssss')]).toEqual([true, false]);
    });

    it('taken out of the hidden group before that said so, it is shown everywhere', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: [] }];
      pc.hide('work');
      await inTurn(pc, other, pc);
      pc.add('ssss', 'Secret', head('ssss'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
      const { update } = pc.view;
      pc.view.update = (...args) =>
        args[0].flintId === 'groups.json'
          ? Promise.reject(new DriveError('offline'))
          : update(...args);
      await inTurn(pc, other);
      expect([other.lists.has('ssss'), other.readable('ssss')]).toEqual([true, false]);
      pc.view.update = update;
      pc.groupList = [{ id: 'work', name: 'Work', lists: [] }];
      await inTurn(pc, other, pc, other);
      expect([pc.readable('ssss'), other.readable('ssss')]).toEqual([true, true]);
      expect(pc.drive.contents('meta').get('items.json')).not.toContain('hiddenWith');
    });

    it('a hidden group that doesn’t sync hides its lists on its own device only', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['aaaa'] }];
      pc.hide('work');
      pc.engine.state.stopped = ['work'];
      await inTurn(pc, other);
      expect([pc.readable('aaaa'), other.readable('aaaa')]).toEqual([false, true]);
      expect(pc.drive.contents('meta').get('items.json')).not.toContain('hiddenWith');
    });

    it('hidden while the sync that sends it is under way, and cut off after it', async () => {
      for (const group of [false, true]) {
        const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
        pc.add('aaaa', 'Alpha', head('aaaa'));
        pc.groupList = [{ id: 'work', name: 'Work', lists: [] }];
        if (group) pc.hide('work');
        await inTurn(pc, other, pc);
        pc.add('ssss', 'Secret', head('ssss'));
        const read = pc.read.bind(pc);
        pc.read = (id) => {
          // (As late as the lists are read.)
          if (id === 'ssss' && !group) pc.hide('ssss');
          else if (id === 'ssss') pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
          return read(id);
        };
        const real = { ...pc.view };
        let sent = false;
        pc.view.create = async (...args) => {
          const file = await real.create(...args);
          sent ||= args[1] === 'list';
          return file;
        };
        pc.view.update = (...args) =>
          sent ? Promise.reject(new DriveError('offline')) : real.update(...args);
        await inTurn(pc, other);
        expect([group, other.lists.has('ssss'), other.readable('ssss')]).toEqual([
          group,
          true,
          false,
        ]);
      }
    });

    it('shown by itself, but in a hidden group: hidden on the others too', async () => {
      const [pc, other, phone] = devices('PC', 'OTHER', 'PHONE') as [Marked, Marked, Marked];
      pc.add('ssss', 'Secret', head('ssss'));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['ssss'] }];
      pc.hide('work');
      pc.hide('ssss', false, later);
      Object.assign(phone.engine.state, { mode: 'chosen', chosen: ['ssss'] });
      const read: string[] = [];
      for (const each of [other, phone]) {
        const write = each.write.bind(each);
        each.write = async (id, text, name) => {
          const used = await write(id, text, name);
          if (each.readable(id)) read.push(each.device);
          return used;
        };
      }
      await inTurn(pc, other, phone, pc, other, phone);
      expect([read, other.readable('ssss'), phone.readable('ssss')]).toEqual([[], false, false]);
    });

    it('marks that can’t be read: nothing new goes up; ones that can’t be kept: nothing hidden comes', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      pc.add('aaaa', 'Alpha', head('aaaa'));
      await inTurn(pc, other, pc);
      pc.add('ssss', 'Secret', head('ssss'));
      pc.hide('ssss');
      pc.damaged = true;
      pc.add('aaaa', 'Alpha', head('aaaa') + '- [ ] typed [id:: typ001]\n');
      await inTurn(pc, other);
      expect([other.lists.has('ssss'), other.lists.get('aaaa')?.text]).toEqual([
        false,
        expect.stringContaining('typed'),
      ]);
      pc.damaged = false;
      other.full = true;
      // (In memory it has the mark by then; it isn’t kept all the same.)
      await inTurn(pc, other, other);
      Object.assign(other.marks, pc.marks);
      await inTurn(other, other);
      expect(other.lists.has('ssss')).toBe(false);
      other.full = false;
      await inTurn(other);
      expect([other.lists.has('ssss'), other.readable('ssss')]).toEqual([true, false]);
    });

    it('marks go with their list or group, and are never cleared for one not there yet', async () => {
      const [pc, other] = devices('PC', 'OTHER') as [Marked, Marked];
      for (const id of ['aaaa', 'ssss']) pc.add(id, id, head(id));
      pc.groupList = [{ id: 'work', name: 'Work', lists: ['aaaa'] }];
      pc.hide('ssss');
      pc.hide('work');
      await inTurn(pc, other, pc, other);
      const marks = (): string[] => {
        const { agents = {} } = JSON.parse(pc.drive.contents('meta').get('items.json') ?? '{}') as {
          agents?: object;
        };
        return Object.keys(agents).sort();
      };
      expect(marks()).toEqual(['ssss', 'work']);
      other.lists.delete('ssss');
      other.groupList = [];
      await inTurn(other, pc, other);
      expect([marks(), pc.groupList, [...pc.lists.keys()]]).toEqual([[], [], ['aaaa']]);
    });
  });

  describe('the review of D-199', () => {
    const line = (word: string, id: string): string => `- [ ] ${word} [id:: ${id}]\n`;
    /** Two lists on both PCs, and room for only a little more. */
    const start = async () => {
      const drive = new FakeDrive();
      const [a, b] = ['A', 'B'].map((name) => new Pc(name, drive)) as [Pc, Pc];
      a.add('aaaa', 'Alpha', head('aaaa') + line('Task', 'tttttt') + line('Stay', 'ssssss'));
      a.add('bbbb', 'Beta', head('bbbb') + line('Other', 'oooooo'));
      for (const pc of [a, b, a]) await pc.sync();
      const inDrive = (task: string): string[] =>
        [...drive.contents()].flatMap(([name, text]) => (text.includes(task) ? [name] : []));
      const on = (pc: Pc, task: string): string[] =>
        [...pc.lists].flatMap(([id, { text }]) => (text.includes(task) ? [id] : []));
      const room = (more: number): void => {
        const folder = a.engine.state.folderId ?? '';
        drive.quota = drive.list(folder).reduce((sum, file) => sum + file.size, 0) + more;
      };
      return { drive, a, b, inDrive, on, room };
    };
    const inTurn = async (...pcs: Pc[]): Promise<void> => {
      for (const pc of pcs) await pc.sync();
    };

    it('a full Drive: a list is only deleted there once its tasks are in Drive elsewhere', async () => {
      const { drive, a, b, inDrive, on, room } = await start();
      a.add('nnnn', 'New', head('nnnn') + line('Long '.repeat(300), 'nnnnnn'));
      room(400);
      await a.sync();
      a.edit('nnnn', (text) => text + line('Task', 'tttttt') + line('Stay', 'ssssss'));
      a.lists.delete('aaaa');
      for (let run = 0; run < 3; run++) {
        await inTurn(a, b);
        for (const task of ['tttttt', 'ssssss']) {
          expect(inDrive(task)).toEqual(['Alpha']);
          expect(on(b, task)).toEqual(['aaaa']);
        }
      }
      drive.quota = Number.POSITIVE_INFINITY;
      await inTurn(a, b, a, b);
      for (const pc of [a, b]) {
        expect([...pc.lists.keys()].sort()).toEqual(['bbbb', 'nnnn']);
        expect(on(pc, 'tttttt')).toEqual(['nnnn']);
      }
    });

    it('a list deleted while another PC syncs at any step, cut off or with no room: deleted there too', async () => {
      for (const how of ['between', 'offline', 'full'] as const)
        for (let step = 1; step <= 14; step++) {
          const { drive, a, b } = await start();
          a.lists.delete('aaaa');
          a.add('nnnn', 'New', head('nnnn') + line('New', 'nnnnnn'));
          let count = 0;
          let off = false;
          a.intercept(async (call) => {
            if (++count === step && how === 'offline') off = true;
            if (off) throw new DriveError('offline');
            const answer = await call();
            if (count === step && how === 'between') await b.sync();
            if (count === step && how === 'full') drive.quota = 0;
            return answer;
          });
          await a.sync();
          await b.sync();
          off = false;
          await inTurn(a, b);
          drive.quota = Number.POSITIVE_INFINITY;
          await inTurn(a, b, a, b);
          for (const pc of [a, b]) {
            expect([...pc.lists.keys()].sort(), `${how} ${step}`).toEqual(['bbbb', 'nnnn']);
            expect(pc.engine.state.stopped, `${how} ${step}`).toEqual([]);
          }
          expect(b.trash, `${how} ${step}`).toEqual(['aaaa']);
        }
    });

    it('a list deleted here and edited elsewhere while the others go up: the edit wins', async () => {
      for (let step = 1; step <= 12; step++) {
        const { drive, a, b } = await start();
        a.lists.delete('aaaa');
        a.add('nnnn', 'New', head('nnnn') + line('New', 'nnnnnn'));
        let count = 0;
        let next: string | null = null;
        a.intercept(async (call) => {
          if (++count !== step) return call();
          b.edit('aaaa', (text) => text.replace('Stay', 'Stay here'));
          await b.sync();
          const { length } = drive.calls;
          const answer = await call();
          next = drive.calls[length] ?? null;
          return answer;
        });
        await a.sync();
        if (next === null) break;
        await inTurn(b, a, b, a);
        // (Between the last look and the trash there is no telling: it is in Flint's Trash there.)
        if (next === 'trash') expect(b.trash).toEqual(['aaaa']);
        else
          for (const pc of [a, b])
            expect(pc.text('aaaa') ?? '', `step ${step}, ${String(next)}`).toContain('Stay here');
      }
    });

    it('a full Drive: a task stays in its list there until the one it goes to has room', async () => {
      for (const how of ['chain', 'typed in', 'started again'] as const) {
        const { drive, a, b, inDrive, on, room } = await start();
        // Full from the run before.
        a.add('nnnn', 'New', head('nnnn') + line('Long '.repeat(300), 'nnnnnn'));
        room(200);
        await a.sync();
        const task = line('Task', 'tttttt');
        a.edit(
          'aaaa',
          (text) => text.replace(task, '') + (how === 'chain' ? line('Typed', 'yyyyyy') : ''),
        );
        a.edit('bbbb', (text) => text + task + line('Much '.repeat(100), 'mmmmmm'));
        const pc = how === 'started again' ? a.restarted(drive) : a;
        await inTurn(pc, b);
        pc.busy = (id) => how === 'typed in' && id === 'bbbb';
        await inTurn(pc, b);
        pc.busy = () => false;
        await inTurn(pc, b);
        expect(inDrive('tttttt'), how).toEqual(['Alpha']);
        expect(b.trashedTasks, how).toEqual([]);
        drive.quota = Number.POSITIVE_INFINITY;
        await inTurn(pc, b, pc, b);
        for (const each of [pc, b]) expect(on(each, 'tttttt'), how).toEqual(['bbbb']);
      }
    });

    it('a new list typed in during its first sync stays in its group', async () => {
      const { a, b } = await start();
      a.groupList = [{ id: 'g', name: 'Group', lists: ['aaaa'] }];
      await inTurn(a, b, a);
      a.add('nnnn', 'New', head('nnnn') + line('New', 'nnnnnn'));
      a.groupList = [{ id: 'g', name: 'Group', lists: ['aaaa', 'nnnn'] }];
      a.busy = (id) => id === 'nnnn';
      await inTurn(a, b);
      a.busy = () => false;
      await inTurn(a, b, a, b, a);
      for (const pc of [a, b]) expect(pc.groupList[0]?.lists).toEqual(['aaaa', 'nnnn']);
    });

    // (OneDrive holds one file of a name.)
    const twoOfAName = it.skipIf(FakeDrive.like === 'onedrive');
    twoOfAName(
      'two `groups.json`, a group only in the newer one: kept, and one file is left',
      async () => {
        for (const newestFirst of [false, true]) {
          const { drive, a, b } = await start();
          const folder = a.engine.state.folderId ?? '';
          const list = drive.list.bind(drive);
          const group = { id: 'g', name: 'Work', lists: ['aaaa', 'bbbb'] };
          // As 1.11.0 may have left it: it read and wrote whichever Drive listed first.
          drive.clock += 1_000;
          drive.create(
            folder,
            'meta',
            'groups.json',
            'groups.json',
            encodeUtf8(JSON.stringify({ flint: 1, groups: [group] })),
            'B',
          );
          if (newestFirst) drive.list = (id) => list(id).reverse();
          for (const pc of [a, b]) {
            pc.groupList = [{ ...group }];
            pc.engine.state.groups = [{ ...group }];
          }
          await inTurn(a, b, a, b);
          for (const pc of [a, b]) expect(pc.groupList).toEqual([group]);
          expect(drive.names().filter((name) => name === 'groups.json')).toHaveLength(1);
          // Deleted later, it stays deleted.
          a.groupList = [];
          await inTurn(a, b, a, b);
          for (const pc of [a, b]) expect(pc.groupList).toEqual([]);
        }
      },
    );

    it('a list that only this PC has doesn’t keep a group deleted elsewhere', async () => {
      const { a, b } = await start();
      a.engine.stop(['bbbb'], false, () => []);
      a.add('mmmm', 'Mine', '');
      a.groupList = [{ id: 'g', name: 'Group', lists: ['aaaa', 'mmmm'] }];
      await inTurn(a, b, a);
      expect(b.groupList[0]?.lists).toEqual(['aaaa']);
      b.groupList = [];
      await inTurn(b, a, b, a);
      expect([a.groupList, b.groupList]).toEqual([[], []]);
    });

    it('new lists with a picture each, cut off at any step: every picture goes up', async () => {
      for (let step = 1; step <= 40; step++) {
        const drive = new FakeDrive();
        const pc = new Pc('A', drive);
        const names = [1, 2, 3, 4, 5, 6].map((n) => `p${n}.png`);
        for (const name of names) {
          pc.attachments.set(name, new Uint8Array(20));
          pc.add(
            name,
            name,
            `${head(name)}- [ ] See [id:: ${name.slice(0, 2)}0000]\n![](attachments/${name})\n`,
          );
        }
        let count = 0;
        pc.intercept((call) =>
          ++count === step ? Promise.reject(new DriveError('offline')) : call(),
        );
        await inTurn(pc, pc, pc);
        expect([...drive.contents('attachment').keys()].sort(), `step ${step}`).toEqual(names);
      }
    });

    it('an attachment cut off at any step goes up with the next run', async () => {
      for (let step = 1; step <= 14; step++) {
        const { drive, a, b } = await start();
        a.attachments.set('p.png', new Uint8Array(20));
        a.edit('aaaa', (text) => `${text}![](attachments/p.png)\n`);
        let count = 0;
        let off = false;
        a.intercept(async (call) => {
          if (++count === step) off = true;
          if (off) throw new DriveError('offline');
          return call();
        });
        await a.sync();
        off = false;
        count = 100;
        await inTurn(a, a, b);
        expect([...drive.contents('attachment').keys()], `step ${step}`).toEqual(['p.png']);
        expect(b.attachments.has('p.png'), `step ${step}`).toBe(true);
        expect(a.engine.state.pending).toEqual([]);
      }
    });
  });

  it('groups carry name and members (Q3)', async () => {
    const { laptop, work } = await twoPcs();
    laptop.groupList = [{ id: 'g-pers', name: 'Personal', lists: ['groc', 'trip'] }];
    await laptop.sync();
    await work.sync();
    expect(work.groupList).toEqual([{ id: 'g-pers', name: 'Personal', lists: ['groc', 'trip'] }]);
    work.groupList = [{ id: 'g-pers', name: 'Home', lists: ['groc'] }];
    await work.sync();
    await laptop.sync();
    expect(laptop.groupList).toEqual([{ id: 'g-pers', name: 'Home', lists: ['groc'] }]);
  });

  it('an unchanged group is not applied again on every run (D-183)', async () => {
    const { laptop, work } = await twoPcs();
    laptop.groupList = [{ id: 'g-pers', name: 'Personal', lists: ['groc', 'trip'] }];
    await laptop.sync();
    await work.sync();
    // Applying it told the workspace something changed, which asked for another run, for ever.
    const applied: string[] = [];
    for (const pc of [laptop, work]) {
      const apply = pc.applyGroups.bind(pc);
      pc.applyGroups = async (groups, removed) => {
        applied.push(...groups.map((group) => group.id), ...removed);
        await apply(groups, removed);
      };
    }
    for (let run = 0; run < 3; run++) {
      await laptop.sync();
      await work.sync();
    }
    expect(applied).toEqual([]);
    // A real change still comes through: renamed on the laptop.
    laptop.groupList = [{ id: 'g-pers', name: 'Home', lists: ['groc', 'trip'] }];
    await laptop.sync();
    await work.sync();
    expect(applied).toEqual(['g-pers']);
    expect(work.groupList).toEqual([{ id: 'g-pers', name: 'Home', lists: ['groc', 'trip'] }]);
  });

  it('a trashed Drive folder pauses sync and never touches local data (Q8)', async () => {
    const { drive, laptop } = await twoPcs();
    drive.trashFolder(laptop.engine.state.folderId as string);
    laptop.edit('groc', (text) => text + '- [ ] Eggs [id:: dddddd]\n');
    const before = new Map([...laptop.lists].map(([id, list]) => [id, list.text]));
    expect((await laptop.sync()).status).toBe('folder-gone');
    expect(new Map([...laptop.lists].map(([id, list]) => [id, list.text]))).toEqual(before);
    drive.restoreFolder(laptop.engine.state.folderId as string);
    expect((await laptop.sync()).status).toBe('synced');
    expect(drive.contents().get('Groceries')).toContain('Eggs');
  });

  it('a renamed or moved Drive folder is found by its ID', async () => {
    const { drive, laptop } = await twoPcs();
    drive.renameFolder(laptop.engine.state.folderId as string, 'Archive › Flint');
    expect((await laptop.sync()).status).toBe('synced');
    expect(laptop.engine.state.folderPath).toContain(' › Archive › Flint');
  });

  it('a revoked sign-in says so and loses nothing', async () => {
    const { drive, laptop } = await twoPcs();
    drive.signedOut = true;
    laptop.edit('groc', (text) => text + '- [ ] Eggs [id:: dddddd]\n');
    expect((await laptop.sync()).status).toBe('auth');
    drive.signedOut = false;
    await laptop.sync();
    expect(drive.contents().get('Groceries')).toContain('Eggs');
  });

  it('a run that has to run again says why, for the log (D-181)', async () => {
    const { drive, work } = await twoPcs();
    await work.sync();
    work.edit('groc', (text) => text + '- [ ] Stamps [id:: ssssss]\n');
    drive.beforeWrite = (file) => {
      drive.beforeWrite = null;
      // Another PC writes the list between this run's read and its write.
      const theirs = `${drive.contents().get('Groceries') ?? ''}- [ ] Tape [id:: tttttt]\n`;
      drive.update(file, new TextEncoder().encode(theirs), { device: 'laptop' });
    };
    const report = await work.sync();
    expect(report.again).toBe(true);
    expect(report.againWhy).toEqual(['groc: changed in Drive (changed)']);
    // The next run merges it and has nothing more to do.
    const next = await work.sync();
    expect(next.again).toBe(false);
    expect(next.againWhy).toEqual([]);
    expect(work.text('groc')).toContain('Tape');
  });

  it('a write racing another PC merges again on the next run', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, eggs'));
    work.edit('groc', (text) => text.replace('Dry cleaning', 'Dry cleaning, Sat'));
    await work.sync();
    let raced = false;
    work.edit('groc', (text) => text + '- [ ] Stamps [id:: ssssss]\n');
    drive.beforeWrite = () => {
      if (raced) return;
      raced = true;
      drive.beforeWrite = null;
      // The laptop writes between the work PC's read and write.
      void laptop.sync();
    };
    const report = await work.sync();
    drive.beforeWrite = null;
    await laptop.sync();
    if (report.again) await work.sync();
    await laptop.sync();
    await work.sync();
    for (const pc of [laptop, work]) {
      expect(pc.text('groc')).toContain('Oat milk, eggs');
      expect(pc.text('groc')).toContain('Dry cleaning, Sat');
      expect(pc.text('groc')).toContain('Stamps');
    }
  });

  /** `first` writes; while its write is on its way, `second` runs a whole sync of its own. */
  const race = (drive: FakeDrive, first: Pc, second: Pc): void => {
    drive.gap = async (_file, device) => {
      if (device !== first.device) return;
      drive.gap = null;
      await second.sync();
    };
  };

  it('two PCs writing a list and a note at the same moment: both edits stay (D-190 Q9)', async () => {
    for (const id of ['groc', 'trip']) {
      const { drive, laptop: a, work: b } = await twoPcs();
      const line = (name: string): string =>
        id === 'groc' ? `- [ ] ${name} [id:: ${name}]\n` : `\n${name}\n`;
      a.edit(id, (text) => text + line('fromA'));
      b.edit(id, (text) => text + line('fromB'));
      race(drive, a, b);
      await a.sync();
      expect(drive.gap).toBeNull();
      for (const pc of [b, a, b]) await pc.sync();
      for (const pc of [a, b]) {
        expect(pc.text(id)).toContain('fromA');
        expect(pc.text(id)).toContain('fromB');
        expect(pc.trashedTasks).toEqual([]);
      }
      expect(a.text(id)).toBe(b.text(id));
    }
  });

  it('groups changed on two PCs at the same moment both stay (D-190 Q9)', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.groupList = [{ id: 'g-a', name: 'From A', lists: ['groc'] }];
    b.groupList = [{ id: 'g-b', name: 'From B', lists: ['trip'] }];
    race(drive, a, b);
    await a.sync();
    for (const pc of [b, a, b]) await pc.sync();
    for (const pc of [a, b])
      expect(pc.groupList.map((group) => group.name).sort()).toEqual(['From A', 'From B']);
  });

  it('the connection drops right after a write: the next run still finds what it replaced', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.edit('groc', (text) => `${text}- [ ] fromA [id:: fromA]\n`);
    b.edit('groc', (text) => `${text}- [ ] fromB [id:: fromB]\n`);
    race(drive, a, b);
    drive.landed = async (_file, device) => {
      if (device !== a.device) return;
      drive.landed = null;
      drive.offline = true;
    };
    expect((await a.sync()).status).toBe('offline');
    drive.offline = false;
    for (const pc of [a, b, a]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('groc')).toContain('fromA');
      expect(pc.text('groc')).toContain('fromB');
    }
  });

  it('Flint closes right after a write: started again, it finds what the write replaced', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.edit('groc', (text) => `${text}- [ ] fromA [id:: fromA]\n`);
    b.edit('groc', (text) => `${text}- [ ] fromB [id:: fromB]\n`);
    race(drive, a, b);
    let again: Pc | null = null;
    drive.landed = async (_file, device) => {
      if (device !== a.device) return;
      drive.landed = null;
      again = a.restarted(drive);
      throw new Error('closed');
    };
    await a.sync();
    const restarted = again as unknown as Pc;
    for (const pc of [restarted, b, restarted]) await pc.sync();
    for (const pc of [restarted, b]) {
      expect(pc.text('groc')).toContain('fromA');
      expect(pc.text('groc')).toContain('fromB');
    }
    expect(restarted.engine.state.writes).toEqual({});
    expect(restarted.engine.state.replaced).toEqual({});
  });

  it('the other PC syncs before the repair: its edit comes back', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.edit('groc', (text) => `${text}- [ ] fromA [id:: fromA]\n`);
    b.edit('groc', (text) => `${text}- [ ] fromB [id:: fromB]\n`);
    race(drive, a, b);
    drive.landed = async (_file, device) => {
      if (device !== a.device) return;
      drive.landed = null;
      // B reads A's version, which lacks its own line, before A has looked.
      await b.sync();
    };
    await a.sync();
    for (const pc of [b, a, b]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('groc')).toContain('fromA');
      expect(pc.text('groc')).toContain('fromB');
    }
  });

  it('a write with nothing in between asks Drive for one thing more: the versions', async () => {
    const { drive, laptop } = await twoPcs();
    await laptop.sync();
    laptop.edit('trip', (text) => `${text}More\n`);
    drive.calls.length = 0;
    await laptop.sync();
    const calls = drive.calls.filter((call) => call !== 'folder' && call !== 'list');
    expect(calls.slice(0, 2)).toEqual(['update', 'versions']);
    expect(calls).not.toContain('readVersion');
  });

  const addTask = (pc: Pc, id: string, list = 'groc'): void =>
    pc.edit(list, (text) => `${text}- [ ] ${id} [id:: ${id}]\n`);

  it('another PC syncs at any point of a run, which may stop at any other: nothing is lost', async () => {
    // Every request of A's run is a point where B can sync, and where A can lose the network
    // (before or after the request) or be closed.
    for (const stop of ['none', 'offline', 'lost answer', 'closed'] as const) {
      let points = 1;
      for (let at = 1; at <= points; at++) {
        for (let end = stop === 'none' ? 0 : 1; end <= (stop === 'none' ? 0 : points); end++) {
          const { drive, laptop: a, work: b } = await twoPcs();
          addTask(a, 'fromA');
          addTask(b, 'fromB');
          a.groupList = [{ id: 'g-a', name: 'From A', lists: ['groc'] }];
          b.groupList = [{ id: 'g-b', name: 'From B', lists: ['trip'] }];
          let count = 0;
          let closed: Pc | null = null;
          a.intercept(async (call) => {
            count++;
            if (closed) throw new Error('closed');
            if (count === at) await b.sync();
            if (count === end && stop === 'offline') throw new DriveError('offline');
            const answer = await call();
            if (count === end && stop === 'lost answer') throw new DriveError('offline');
            if (count === end && stop === 'closed') {
              closed = a.restarted(drive);
              throw new Error('closed');
            }
            return answer;
          });
          await a.sync();
          points = Math.max(points, stop === 'none' ? count : 14);
          // The stop may come in a later run: from then on it is the PC started again.
          const now = (): Pc => closed ?? a;
          for (let round = 0; round < 3; round++) {
            await b.sync();
            await now().sync();
          }
          await b.sync();
          const pc = now();
          const where = `${stop}: B at ${at}, stopped at ${end}`;
          for (const each of [pc, b]) {
            const text = each.text('groc') ?? '';
            expect(text.match(/fromA \[/g), where).toHaveLength(1);
            expect(text.match(/fromB \[/g), where).toHaveLength(1);
            expect(each.groupList.map((group) => group.name).sort(), where).toEqual([
              'From A',
              'From B',
            ]);
          }
        }
      }
    }
  }, 60_000);

  it('a task moved to another list while the other PC edits it: once, moved, with the edit', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.add('work', 'Work', `${head('work')}- [ ] Report [id:: rrrrrr]\n`);
    await a.sync();
    await b.sync();
    a.edit('groc', (text) => text.replace('- [ ] Oat milk [id:: aaaaaa]\n', ''));
    a.edit('work', (text) => `${text}- [ ] Oat milk [id:: aaaaaa]\n`);
    b.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, two'));
    race(drive, a, b);
    await a.sync();
    for (const pc of [b, a, b]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('groc')).not.toContain('aaaaaa');
      expect(pc.text('work')).toContain('- [ ] Oat milk, two [id:: aaaaaa]');
    }
  });

  it('that move while the other list is being typed in: it waits, then the same', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.add('work', 'Work', `${head('work')}- [ ] Report [id:: rrrrrr]\n`);
    await a.sync();
    await b.sync();
    a.edit('groc', (text) => text.replace('- [ ] Oat milk [id:: aaaaaa]\n', ''));
    a.edit('work', (text) => `${text}- [ ] Oat milk [id:: aaaaaa]\n`);
    b.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, two'));
    race(drive, a, b);
    let typing = false;
    a.busy = (id) => typing && id === 'work';
    drive.landed = async (file) => void (typing ||= file.name === 'Work');
    await a.sync();
    const typed = a.text('work');
    await a.sync();
    expect(a.text('work')).toBe(typed);
    typing = false;
    drive.landed = null;
    for (const pc of [a, b, a, b]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('groc')).not.toContain('aaaaaa');
      expect(pc.text('work')?.match(/aaaaaa/g)).toHaveLength(1);
      expect(pc.text('work')).toContain('Oat milk, two');
    }
  });

  /** A's write replaced B's, and A lost the network before looking. */
  const waiting = async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    addTask(a, 'fromA');
    addTask(b, 'fromB');
    race(drive, a, b);
    drive.landed = async (_file, device) => {
      if (device !== a.device) return;
      drive.landed = null;
      drive.offline = true;
    };
    await a.sync();
    drive.offline = false;
    return { drive, a, b };
  };

  it('a list deleted here while a replaced edit waits: the edit wins, as ever', async () => {
    const { a, b } = await waiting();
    a.lists.delete('groc');
    for (const pc of [a, b, a]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('groc')).toContain('fromB');
      expect(pc.trash).toEqual([]);
    }
    expect(a.engine.state.replaced).toEqual({});
  });

  it('a list stopped or moved to a space while a replaced edit waits: Drive gets the edit', async () => {
    for (const how of ['stopped', 'moved']) {
      const { drive, a, b } = await waiting();
      if (how === 'stopped') a.engine.stop(['groc'], false, () => []);
      else a.away.add('groc');
      delete a.engine.state.items['groc'];
      for (const pc of [a, b, a]) await pc.sync();
      expect(b.text('groc')).toContain('fromA');
      expect(b.text('groc')).toContain('fromB');
      expect(a.engine.state.replaced).toEqual({});
      expect(a.engine.state.writes).toEqual({});
      drive.calls.length = 0;
      await a.sync();
      expect(drive.calls).toEqual(['folder', 'list']);
    }
  });

  it('a version Drive lists but won’t give: everything else still syncs', async () => {
    const { drive, a, b } = await waiting();
    const real = drive.readVersion.bind(drive);
    drive.readVersion = (file, version) => {
      if (file.name === 'Groceries') throw new DriveError('other', 'Drive answered 403: no');
      return real(file, version);
    };
    a.edit('trip', (text) => `${text}\nTents\n`);
    expect((await a.sync()).status).toBe('synced');
    await b.sync();
    expect(b.text('trip')).toContain('Tents');
  });

  it('a write not listed yet is looked for again; a passing error drops nothing', async () => {
    for (const trouble of ['lag', 'error']) {
      const { drive, laptop: a, work: b } = await twoPcs();
      addTask(a, 'fromA');
      addTask(b, 'fromB');
      race(drive, a, b);
      const versions = drive.versions.bind(drive);
      const read = drive.readVersion.bind(drive);
      if (trouble === 'lag') drive.versions = (file) => versions(file).slice(0, -1);
      else
        drive.readVersion = () => {
          throw new DriveError('other', 'Drive answered 403: rateLimitExceeded');
        };
      await a.sync();
      drive.versions = versions;
      drive.readVersion = read;
      for (const pc of [a, b, a, b]) await pc.sync();
      for (const pc of [a, b])
        for (const word of ['fromA', 'fromB']) expect(pc.text('groc'), trouble).toContain(word);
    }
  });

  it('“Also remove from Drive” is done after a restart when Flint closed in between', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    a.groupList = [{ id: 'g-a', name: 'From A', lists: ['groc'] }];
    await a.sync();
    await b.sync();
    a.engine.stop(['g-a'], true, () => ['groc']);
    a.edit('trip', (text) => `${text}\nTents\n`);
    let closed: Pc | null = null;
    drive.landed = async (file, device) => {
      if (device !== a.device || file.name !== 'Trip ideas') return;
      drive.landed = null;
      closed = a.restarted(drive);
      throw new Error('closed');
    };
    a.saved = JSON.stringify(a.engine.state);
    await a.sync();
    await (closed as unknown as Pc).sync();
    expect(drive.fileNamed('Groceries')).toBeUndefined();
    expect(drive.contents('meta').get('groups.json')).not.toContain('g-a');
    expect(drive.contents('meta').get('removed.json')).toContain('groc');
  });

  it('a state that can’t be saved doesn’t stop sync', async () => {
    const { laptop: a, work: b } = await twoPcs();
    (a.engine as unknown as { save: () => Promise<void> }).save = () =>
      Promise.reject(new Error('disk full'));
    addTask(a, 'fromA');
    expect((await a.sync()).status).toBe('synced');
    await b.sync();
    expect(b.text('groc')).toContain('fromA');
  });

  it('groups in another order on another PC are left as they are', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    const [one, two] = [
      { id: 'g-1', name: 'One', lists: ['groc'] },
      { id: 'g-2', name: 'Two', lists: ['trip'] },
    ];
    a.groupList = [one, two];
    await a.sync();
    await b.sync();
    b.groupList = [two, one];
    for (const pc of [b, a, b, a]) await pc.sync();
    drive.calls.length = 0;
    await b.sync();
    await a.sync();
    expect(drive.calls.filter((call) => call === 'update')).toEqual([]);
  });

  it('one PC, a failed upload, then something done and undone: it stays undone', async () => {
    const steps: [(pc: Pc) => void, (pc: Pc) => void][] = [
      [
        (pc) => addTask(pc, 'later'),
        (pc) => pc.edit('groc', (text) => text.replace('- [ ] later [id:: later]\n', '')),
      ],
      [
        (pc) => pc.edit('groc', (text) => text.replace('- [ ] Dry', '- [x] Dry')),
        (pc) => pc.edit('groc', (text) => text.replace('- [x] Dry', '- [ ] Dry')),
      ],
    ];
    for (const [change, undo] of steps) {
      const { drive, laptop: a, work: b } = await twoPcs();
      addTask(a, 'first');
      a.intercept(async (call) => {
        if (drive.calls.length > 0 && drive.offline) throw new DriveError('offline');
        return call();
      });
      // The connection drops as the upload is sent.
      const real = drive.gap;
      drive.gap = async () => {
        drive.gap = real;
        throw new DriveError('offline');
      };
      expect((await a.sync()).status).toBe('offline');
      const wanted = a.text('groc');
      change(a);
      await a.sync();
      undo(a);
      for (const pc of [a, b, a, b, a]) await pc.sync();
      for (const pc of [a, b]) expect(pc.text('groc')).toBe(wanted);
      expect(a.engine.state.writes).toEqual({});
      expect(a.engine.state.replaced).toEqual({});
    }
  });

  it('fuzzed: one PC whose requests fail at any moment: Drive ends with what was typed', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            edit: fc.constantFrom('add', 'remove', 'tick', 'none'),
            fail: fc.option(
              fc.record({ at: fc.integer({ min: 1, max: 8 }), after: fc.boolean() }),
              { nil: null },
            ),
          }),
          { minLength: 2, maxLength: 8 },
        ),
        // Drive's version list lagging now and then.
        fc.array(fc.boolean(), { maxLength: 12 }),
        async (steps, lags) => {
          const { drive, laptop: a, work: b } = await twoPcs();
          const versions = drive.versions.bind(drive);
          const behindNow = [...lags];
          drive.versions = (file) => versions(file).slice(0, behindNow.shift() ? -1 : undefined);
          let count = 0;
          let fail: { at: number; after: boolean } | null = null;
          a.intercept(async (call) => {
            const now = ++count === fail?.at ? fail : null;
            if (now && !now.after) throw new DriveError('offline');
            const answer = await call();
            if (now) throw new DriveError('offline');
            return answer;
          });
          for (const [index, step] of steps.entries()) {
            if (step.edit === 'add') addTask(a, `t${index}`);
            if (step.edit === 'remove')
              a.edit('groc', (text) => text.replace(/- \[.\] t\d+ \[id:: t\d+\]\n/, ''));
            if (step.edit === 'tick')
              a.edit('groc', (text) =>
                text.includes('- [x] Oat')
                  ? text.replace('- [x] Oat', '- [ ] Oat')
                  : text.replace('- [ ] Oat', '- [x] Oat'),
              );
            const typed = a.text('groc');
            count = 0;
            fail = step.fail;
            await a.sync();
            expect(a.text('groc')).toBe(typed);
          }
          fail = null;
          const typed = a.text('groc');
          for (let round = 0; round < 18; round++) await a.sync();
          await b.sync();
          expect(a.text('groc')).toBe(typed);
          expect(b.text('groc')).toBe(typed);
          expect(a.engine.state.writes).toEqual({});
          drive.calls.length = 0;
          await a.sync();
          expect(drive.calls).toEqual(['folder', 'list']);
        },
      ),
      { numRuns: Number(process.env['FLINT_FUZZ_RUNS'] ?? 300) },
    );
  }, 120_000);

  it('a repair for a list deleted, stopped or moved here may stop anywhere: the edit isn’t lost', async () => {
    for (const how of ['deleted', 'stopped', 'moved'] as const)
      for (const stop of ['offline', 'lost answer', 'closed'] as const)
        for (let end = 1; end <= 20; end++) {
          const { drive, a, b } = await waiting();
          if (how === 'deleted') a.lists.delete('groc');
          else {
            if (how === 'stopped') a.engine.stop(['groc'], false, () => []);
            else a.away.add('groc');
            delete a.engine.state.items['groc'];
          }
          a.edit('trip', (text) => `${text}\nTents\n`);
          let count = 0;
          let closed: Pc | null = null;
          a.intercept(async (call) => {
            count++;
            if (closed) throw new Error('closed');
            if (count === end && stop === 'offline') throw new DriveError('offline');
            const answer = await call();
            if (count === end && stop === 'lost answer') throw new DriveError('offline');
            if (count === end && stop === 'closed') {
              closed = a.restarted(drive);
              for (const id of a.away) closed.away.add(id);
              throw new Error('closed');
            }
            return answer;
          });
          for (let round = 0; round < 3; round++) await ((closed as Pc | null) ?? a).sync();
          for (let round = 0; round < 2; round++) {
            await b.sync();
            await ((closed as Pc | null) ?? a).sync();
          }
          const where = `${how}, ${stop} at ${end}`;
          expect(b.text('groc'), where).toContain('fromB');
          expect(drive.contents().get('Groceries'), where).toContain('fromB');
        }
  }, 60_000);

  it('a list stopped while an edit waits, Drive refusing once: the edit goes back, then it is quiet', async () => {
    for (const refused of ['version', 'list']) {
      const { drive, a, b } = await waiting();
      a.engine.stop(['groc'], false, () => []);
      delete a.engine.state.items['groc'];
      const [read, versions] = [drive.readVersion.bind(drive), drive.versions.bind(drive)];
      let times = 0;
      const no = (): never => {
        throw new DriveError('other', 'Drive answered 403: rateLimitExceeded');
      };
      // The version is refused after the check found it; the list, at the check itself.
      if (refused === 'version')
        drive.readVersion = (file, id) =>
          a.engine.state.replaced['groc'] && times++ === 0 ? no() : read(file, id);
      else drive.versions = (file) => (times++ === 0 ? no() : versions(file));
      for (let run = 0; run < 3; run++) await a.sync();
      expect(times, refused).toBeGreaterThan(0);
      await b.sync();
      expect(b.text('groc'), refused).toContain('fromB');
      drive.calls.length = 0;
      await a.sync();
      expect(drive.calls, refused).toEqual(['folder', 'list']);
    }
  });

  /** Drive's version list lacks the newest version for its next `looks` answers. */
  const behind = (drive: FakeDrive, looks: number): void => {
    const versions = drive.versions.bind(drive);
    let left = looks;
    drive.versions = (file) => versions(file).slice(0, left-- > 0 ? -1 : undefined);
  };

  it('one PC, Drive’s list behind: a list deleted right after an edit stays deleted', async () => {
    for (const looks of [1, 2, 3]) {
      const { drive, laptop: a, work: b } = await twoPcs();
      behind(drive, looks);
      addTask(a, 'first');
      await a.sync();
      a.lists.delete('groc');
      // (The delete waits for the list: it could tell of another PC's edit.)
      for (const pc of [a, b, a, b, a, b]) await pc.sync();
      for (const pc of [a, b]) expect(pc.text('groc'), `${looks} looks`).toBeUndefined();
      expect(drive.fileNamed('Groceries')).toBeUndefined();
    }
  });

  it('one PC, the same text again and again, an upload cut off, the list behind: as typed (CI’s fuzz)', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    const tick = (): void =>
      a.edit('groc', (text) =>
        text.includes('- [x] Oat')
          ? text.replace('- [x] Oat', '- [ ] Oat')
          : text.replace('- [ ] Oat', '- [x] Oat'),
      );
    const plain = a.text('groc') ?? '';
    tick();
    await a.sync();
    addTask(a, 'first');
    await a.sync();
    a.edit('groc', () => plain);
    await a.sync();
    // Ticked once more: this upload never leaves the PC; unticked before the next sync.
    tick();
    drive.gap = async () => {
      drive.gap = null;
      throw new DriveError('offline');
    };
    expect((await a.sync()).status).toBe('offline');
    tick();
    const typed = a.text('groc');
    await a.sync();
    behind(drive, 1);
    for (let round = 0; round < 6; round++) for (const pc of [a, b]) await pc.sync();
    for (const pc of [a, b]) expect(pc.text('groc')).toBe(typed);
    expect(a.engine.state.writes).toEqual({});
  });

  it('one PC, Drive’s list behind: something done and undone stays undone', async () => {
    for (const looks of [1, 2, 3, 4]) {
      const { drive, laptop: a, work: b } = await twoPcs();
      const before = a.text('groc');
      behind(drive, looks);
      addTask(a, 'first');
      await a.sync();
      await a.sync();
      drive.clock += 1000;
      a.edit('groc', () => before ?? '');
      for (const pc of [a, b, a, b, a]) await pc.sync();
      for (const pc of [a, b]) expect(pc.text('groc'), `${looks} looks`).toBe(before);
    }
  });

  it('a write that replaced another, cut off, then a second one cut off, the list behind: both edits stay', async () => {
    for (const looks of [1, 2, 3, 4]) {
      // A's write landed on B's, and the network went before its check.
      const { drive, a, b } = await waiting();
      behind(drive, looks);
      addTask(a, 'later');
      drive.landed = async (_file, device) => {
        if (device !== a.device) return;
        drive.landed = null;
        drive.offline = true;
      };
      expect((await a.sync()).status).toBe('offline');
      drive.offline = false;
      for (let round = 0; round < 6; round++) for (const pc of [a, b]) await pc.sync();
      for (const pc of [a, b])
        for (const id of ['fromA', 'fromB', 'later'])
          expect(pc.text('groc'), `${looks} looks`).toContain(id);
    }
  });

  it('a task moved while the other PC edits it, Drive’s list behind: moved, with the edit', async () => {
    for (const looks of [1, 2, 3]) {
      const { drive, laptop: a, work: b } = await twoPcs();
      a.add('work', 'Work', `${head('work')}- [ ] Report [id:: rrrrrr]\n`);
      await a.sync();
      await b.sync();
      a.edit('groc', (text) => text.replace('- [ ] Oat milk [id:: aaaaaa]\n', ''));
      a.edit('work', (text) => `${text}- [ ] Oat milk [id:: aaaaaa]\n`);
      b.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, two'));
      race(drive, a, b);
      behind(drive, looks);
      await a.sync();
      for (let round = 0; round < 4; round++) for (const pc of [a, b]) await pc.sync();
      for (const pc of [a, b]) {
        const all = `${pc.text('groc') ?? ''}${pc.text('work') ?? ''}`;
        expect(all, `${looks} looks`).toContain('Oat milk, two');
        expect(all.match(/aaaaaa/g), `${looks} looks`).toHaveLength(1);
      }
    }
  });

  it('a state from the first 1.9.1 preview, stopped with a version waiting: both edits stay', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    const before = a.text('groc') ?? '';
    addTask(a, 'fromA');
    await a.sync();
    const file = drive.fileNamed('Groceries');
    if (!file) throw new Error('no file');
    // B's write landed on A's, and the preview noted it without `landed`.
    const theirs = `${before}- [ ] fromB [id:: fromB]\n`;
    b.edit('groc', () => theirs);
    const landed = await drive.as().update(file, encodeUtf8(theirs), { device: b.device });
    const [start, own, last] = drive.versions(file).slice(-3);
    a.engine.state.replaced['groc'] = {
      fileId: file.id,
      versions: [
        {
          id: last?.id ?? '',
          revision: landed.revision,
          had: own?.id ?? '',
          start: start?.id ?? '',
        },
      ],
    };
    for (const pc of [a, b, a, b]) await pc.sync();
    for (const pc of [a, b])
      for (const id of ['fromA', 'fromB']) expect(pc.text('groc')).toContain(id);
  });

  it('Drive’s list behind, another PC’s very same text in it: not taken for this PC’s write', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    const raw = drive.as();
    const write = async (text: string, pc: Pc): Promise<void> => {
      const file = drive.fileNamed('Trip ideas');
      if (file) await raw.update(file, encodeUtf8(text), { device: pc.device });
    };
    const before = a.text('trip') ?? '';
    const tents = `${before}\nTents\n`;
    a.edit('trip', () => tents);
    // Between A's check and its write: B wrote the very same text, then a line of its own.
    drive.gap = async () => {
      drive.gap = null;
      await write(tents, b);
      await write(`${before}\nStove\n`, b);
    };
    // The list lacks A's write at its first look.
    const versions = drive.versions.bind(drive);
    let looks = 0;
    drive.versions = (file) => versions(file).slice(0, looks++ === 0 ? -1 : undefined);
    for (const pc of [a, b, a, b]) await pc.sync();
    for (const pc of [a, b])
      for (const line of ['Tents', 'Stove']) expect(pc.text('trip')).toContain(line);
  });

  it('a note overwritten just while it is read, and put back since: not taken for the one listed (D-199)', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    b.edit('trip', (text) => `${text}\nTents\n`);
    const [before, after] = [a.text('trip') ?? '', b.text('trip') ?? ''];
    await b.sync();
    const put = async (text: string): Promise<void> => {
      const file = drive.fileNamed('Trip ideas') ?? expect.fail();
      await drive.as().update(file, encodeUtf8(text), { device: 'THIRD-PC' });
    };
    const read = drive.read.bind(drive);
    const trip = drive.fileNamed('Trip ideas')?.id;
    await put(`${after}\nStove\n`);
    drive.read = (file) => {
      if (file.id !== trip) return read(file);
      // Another PC's older text lands right before, and what it replaced is put back right after.
      drive.read = read;
      const listed = decodeUtf8(read(file));
      const now = drive.fileNamed('Trip ideas') ?? expect.fail();
      drive.update(now, encodeUtf8(before), { device: 'THIRD-PC' });
      const content = read(file);
      drive.update(drive.fileNamed('Trip ideas') ?? now, encodeUtf8(listed), {
        device: 'THIRD-PC',
      });
      return content;
    };
    await a.sync();
    a.edit('groc', (text) => `${text}- [ ] Later [id:: llllll]\n`);
    for (const pc of [a, b, a]) await pc.sync();
    for (const pc of [a, b])
      for (const line of ['Tents', 'Stove']) expect(pc.text('trip')).toContain(line);
  });

  it('a write not listed at first, the other PC writing the very same later: nothing is undone', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    const before = a.text('trip') ?? '';
    a.edit('trip', (text) => `${text}\nTents\n`);
    // B's older text lands on A's write (its own repair of a moment ago), and Drive's list lags.
    drive.landed = async (file) => {
      drive.landed = null;
      drive.clock += 10;
      await drive.as().update(file, encodeUtf8(before), { device: b.device });
    };
    const versions = drive.versions.bind(drive);
    drive.versions = (file) => versions(file).slice(0, -2);
    await a.sync();
    drive.versions = versions;
    drive.clock += 10;
    // B puts A's line back, as its repair would.
    const file = drive.fileNamed('Trip ideas');
    if (!file) throw new Error('no file');
    await drive.as().update(file, encodeUtf8(`${before}\nTents\n`), { device: b.device });
    for (const pc of [a, b, a, b]) await pc.sync();
    for (const pc of [a, b]) expect(pc.text('trip')).toContain('Tents');
  });

  it('a task that went up unanswered and was deleted by the other PC stays deleted', async () => {
    const { drive, laptop: a, work: b } = await twoPcs();
    addTask(a, 'first');
    drive.landed = async () => {
      drive.landed = null;
      throw new DriveError('offline');
    };
    expect((await a.sync()).status).toBe('offline');
    drive.clock += 5 * 60_000;
    await b.sync();
    b.edit('groc', (text) => text.replace('- [ ] first [id:: first]\n', ''));
    await b.sync();
    drive.clock += 5 * 60_000;
    for (const pc of [a, b, a]) await pc.sync();
    for (const pc of [a, b]) expect(pc.text('groc')).not.toContain('first');
  });

  it('bookkeeping Drive won’t give isn’t asked for on every run', async () => {
    const { drive, laptop: a } = await twoPcs();
    await a.sync();
    const file = drive
      .list(a.engine.state.folderId ?? '')
      .find((each) => each.name === 'items.json');
    a.engine.state.replaced['meta:items.json'] = {
      fileId: file?.id ?? '',
      versions: [{ id: 'v', revision: 'r', had: 'v', start: 'v' }],
    };
    drive.readVersion = () => {
      throw new DriveError('other', 'Drive answered 403: no');
    };
    for (let run = 0; run < 6; run++) await a.sync();
    drive.calls.length = 0;
    await a.sync();
    expect(drive.calls).toEqual(['folder', 'list']);
  });

  it('a state from another build is read without stopping sync', async () => {
    const state = readState(
      JSON.stringify({
        writes: { groc: { fileId: 'f', from: 'r', hash: 'h' } },
        replaced: { x: 1 },
      }),
    );
    expect(state.writes).toEqual({});
    expect(state.replaced).toEqual({});
  });

  it('fuzzed: PCs syncing at once, in any order of requests: no line is lost (D-190 Q9)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.array(fc.constantFrom('groc', 'trip'), { minLength: 1, maxLength: 2 }), {
          minLength: 2,
          maxLength: 3,
        }),
        // Drive's clock standing still or moving, and its version list lagging now and then.
        fc.boolean(),
        fc.array(fc.boolean(), { maxLength: 10 }),
        async (s, edits, moving, lags) => {
          const drive = new FakeDrive();
          const versions = drive.versions.bind(drive);
          const behindNow = [...lags];
          drive.versions = (file) => versions(file).slice(0, behindNow.shift() ? -1 : undefined);
          const view = (): Drive => {
            const real = drive.as();
            const step = (): Promise<unknown> => s.schedule(Promise.resolve());
            return {
              folder: async (...args) => (await step(), real.folder(...args)),
              list: async (...args) => (await step(), real.list(...args)),
              read: async (...args) => (await step(), real.read(...args)),
              ...(real.holds && { holds: real.holds }),
              create: async (...args) => (await step(), real.create(...args)),
              update: async (...args) => (await step(), real.update(...args)),
              versions: async (...args) => (await step(), real.versions(...args)),
              readVersion: async (...args) => (await step(), real.readVersion(...args)),
              trash: async (...args) => (await step(), real.trash(...args)),
            };
          };
          const pcs = edits.map(
            (_, index) => new Pc(`PC-${index}`, drive, 'everything', emptyState(), view()),
          );
          pcs[0]?.add('groc', 'Groceries', groceries);
          pcs[0]?.add('trip', 'Trip ideas', trip);
          for (const pc of pcs) await s.waitFor(pc.sync());
          // Drive's gap: another PC's requests may run between a write's check and its landing.
          drive.gap = async () => {
            await s.schedule(Promise.resolve());
            if (moving) drive.clock += 10;
          };
          drive.landed = async () => void (await s.schedule(Promise.resolve()));
          const added: [string, string][] = [];
          await s.waitFor(
            Promise.all(
              pcs.map(async (pc, who) => {
                for (const [n, id] of (edits[who] ?? []).entries()) {
                  const word = `pc${who}x${n}`;
                  added.push([id, word]);
                  pc.edit(id, (text) =>
                    id === 'groc' ? `${text}- [ ] ${word} [id:: ${word}]\n` : `${text}\n${word}\n`,
                  );
                  await pc.sync();
                }
              }),
            ),
          );
          for (let round = 0; round < 8; round++) for (const pc of pcs) await s.waitFor(pc.sync());
          // The version list may have lagged until the last of them: what a PC then put back reaches
          // the others in the next ones.
          behindNow.length = 0;
          for (let round = 0; round < 2; round++) for (const pc of pcs) await s.waitFor(pc.sync());
          const words = added.filter(([id]) => id === 'groc').map(([, word]) => word);
          for (const pc of pcs) {
            for (const [id, word] of added) expect(pc.text(id)).toContain(word);
            // Every task once, under the ID it was given.
            const ids = [...(pc.text('groc') ?? '').matchAll(/\[id:: (\w+)\]/g)].map((m) => m[1]);
            expect(ids.sort()).toEqual(['aaaaaa', 'bbbbbb', ...words].sort());
            expect(pc.text('groc')).toBe(pcs[0]?.text('groc'));
            expect(pc.text('trip')).toBe(pcs[0]?.text('trip'));
          }
        },
      ),
      { numRuns: Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 600) / 2) },
    );
  }, 120_000);

  it('task times travel: the newer wins, a future clock is clamped (Q4)', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.times.set('groc', new Map([['aaaaaa', { c: 100, t: Date.UTC(2030, 0, 1) }]]));
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, eggs'));
    await laptop.sync();
    await work.sync();
    const t = work.times.get('groc')?.get('aaaaaa')?.t ?? 0;
    expect(t).toBeLessThanOrEqual(drive.clock);
  });
});

describe('AI agents across PCs (AGENT-01, AGENT-06, D-185)', () => {
  it('carries who made and last changed a task; a later user edit clears "changed by"', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.edit('groc', (text) => text + '- [ ] Ship it [id:: cccccc]\n');
    laptop.times.set(
      'groc',
      new Map([['cccccc', { c: laptop.clock, t: laptop.clock, cb: 'Claude', tb: 'Claude' }]]),
    );
    await laptop.sync();
    drive.clock += 60_000;
    await work.sync();
    expect(work.times.get('groc')?.get('cccccc')).toMatchObject({ cb: 'Claude', tb: 'Claude' });
    // The user edits it on the work PC later: no agent changed it last, everywhere.
    work.clock += 120_000;
    drive.clock = Math.max(drive.clock, work.clock);
    work.edit('groc', (text) => text.replace('Ship it', 'Ship it today'));
    work.times.set('groc', new Map([['cccccc', { c: laptop.clock, t: work.clock, cb: 'Claude' }]]));
    await work.sync();
    await laptop.sync();
    const times = laptop.times.get('groc')?.get('cccccc');
    expect(times?.cb).toBe('Claude');
    expect(times?.tb).toBeUndefined();
  });

  it('syncs Hidden from agents for synced items; the later change wins', async () => {
    const { laptop, work } = await twoPcs();
    laptop.flags = { groc: { hidden: true, at: '2026-03-10T09:05:00.000Z' } };
    await laptop.sync();
    await work.sync();
    expect(work.flags['groc']).toEqual({ hidden: true, at: '2026-03-10T09:05:00.000Z' });
    // Shown again on the work PC later.
    work.flags = { groc: { hidden: false, at: '2026-03-10T09:10:00.000Z' } };
    await work.sync();
    await laptop.sync();
    expect(laptop.flags['groc']?.hidden).toBe(false);
    // An older change from the laptop doesn't win back.
    laptop.flags = { groc: { hidden: true, at: '2026-03-10T09:07:00.000Z' } };
    await laptop.sync();
    expect(laptop.flags['groc']?.hidden).toBe(false);
    // Something not synced never travels.
    laptop.flags = { ...laptop.flags, local: { hidden: true, at: '2026-03-10T09:20:00.000Z' } };
    await laptop.sync();
    await work.sync();
    expect(work.flags['local']).toBeUndefined();
  });
});

describe('What each device can read (SYNC-02, D-166)', () => {
  const meta = (drive: FakeDrive, name: string): Record<string, unknown> =>
    JSON.parse(drive.contents('meta').get(name) ?? 'null') as Record<string, unknown>;
  const setMeta = (drive: FakeDrive, name: string, value: unknown): void => {
    const file = drive.fileNamed(name);
    if (!file) throw new Error(`no ${name} in Drive`);
    drive.update(file, encodeUtf8(JSON.stringify(value)), { device: 'PIXEL-9' });
  };
  const newerTrip = trip.replace('flint: 1', 'flint: 2') + '\nA line from a newer Flint.\n';

  it('records each device in compat.json with what it handles; the place stays at sync version 1', async () => {
    const { drive, laptop } = await twoPcs();
    const compat = meta(drive, 'compat.json');
    expect(compat['sync']).toBe(1);
    expect(Object.keys(compat['devices'] as object).sort()).toEqual(['DAVIT-LAPTOP', 'WORK-PC']);
    expect((compat['devices'] as Record<string, unknown>)['WORK-PC']).toMatchObject({
      app: 'Flint',
      version: '1.9.0',
      sync: SYNC_VERSION,
      seen: '2026-03-10T09:00:00.000Z',
    });
    const report = await laptop.sync();
    expect(report.devices.map((device) => device.device).sort()).toEqual([
      'DAVIT-LAPTOP',
      'WORK-PC',
    ]);
  });

  it('a Drive raised to a newer sync version pauses: nothing read, merged or written', async () => {
    const { drive, laptop } = await twoPcs();
    setMeta(drive, 'compat.json', {
      ...meta(drive, 'compat.json'),
      sync: SYNC_VERSION + 1,
      raisedBy: { device: 'PIXEL-9', app: 'Flint for Android', version: '1.4.0' },
    });
    laptop.edit('groc', (text) => text + '- [ ] Bread [id:: cccccc]\n');
    const edited = laptop.text('groc');
    drive.calls.length = 0;
    const report = await laptop.sync();
    expect(report.status).toBe('update');
    expect(report.driveSync).toBe(SYNC_VERSION + 1);
    expect(report.raisedBy).toEqual({
      device: 'PIXEL-9',
      name: 'Flint for Android',
      version: '1.4.0',
    });
    expect(drive.calls).toEqual(['folder', 'list', 'read']);
    expect(drive.contents().get('Groceries')).toBe(groceries);
    expect(laptop.text('groc')).toBe(edited);
  });

  it('keeps fields a newer Flint added to the bookkeeping', async () => {
    const { drive, laptop, work } = await twoPcs();
    laptop.groupList = [{ id: 'g1', name: 'Personal', lists: ['groc'] }];
    await laptop.sync();
    await work.sync();
    const groups = meta(drive, 'groups.json');
    setMeta(drive, 'groups.json', {
      ...groups,
      future: true,
      groups: (groups['groups'] as object[]).map((group) => ({ ...group, colour: 'blue' })),
    });
    const items = meta(drive, 'items.json') as {
      items: Record<string, { tasks: Record<string, object> }>;
    };
    const groc = items.items['groc'] ?? { tasks: {} };
    groc.tasks['aaaaaa'] = { ...groc.tasks['aaaaaa'], c: Date.UTC(2026, 2, 9), weight: 3 };
    setMeta(drive, 'items.json', items);
    setMeta(drive, 'compat.json', { ...meta(drive, 'compat.json'), future: { a: 1 } });
    // The laptop rewrites all three: a renamed group, an edited task, an hour later.
    laptop.clock += 2 * 60 * 60 * 1000;
    drive.clock = laptop.clock;
    laptop.groupList = [{ id: 'g1', name: 'Home', lists: ['groc'] }];
    laptop.edit('groc', (text) => text.replace('Oat milk', 'Oat milk, 2'));
    laptop.times.set('groc', new Map([['aaaaaa', { t: laptop.clock }]]));
    expect((await laptop.sync()).status).toBe('synced');
    const after = meta(drive, 'groups.json');
    expect(after['future']).toBe(true);
    expect(after['groups']).toEqual([{ id: 'g1', name: 'Home', lists: ['groc'], colour: 'blue' }]);
    const task = (meta(drive, 'items.json') as typeof items).items['groc']?.tasks['aaaaaa'];
    expect(task).toMatchObject({ weight: 3, t: laptop.clock });
    const compat = meta(drive, 'compat.json');
    expect(compat['future']).toEqual({ a: 1 });
    expect((compat['devices'] as Record<string, { seen: string }>)['DAVIT-LAPTOP']?.seen).toBe(
      new Date(laptop.clock).toISOString(),
    );
  });

  it('a file from a newer Flint is copied byte for byte, never merged', async () => {
    const { drive, laptop, work } = await twoPcs();
    work.edit('trip', () => newerTrip);
    await work.sync();
    expect(drive.contents().get('Trip ideas')).toBe(newerTrip);
    await laptop.sync();
    expect(laptop.text('trip')).toBe(newerTrip);
  });

  it('a file from a newer Flint changed on both sides waits, untouched on both', async () => {
    const { drive, laptop, work } = await twoPcs();
    work.edit('trip', () => newerTrip);
    await work.sync();
    laptop.edit('trip', (text) => text + 'Pack the boots.\n');
    const mine = laptop.text('trip');
    const report = await laptop.sync();
    expect(report.status).toBe('synced');
    expect(report.newer).toEqual(['trip']);
    expect(laptop.text('trip')).toBe(mine);
    expect(drive.contents().get('Trip ideas')).toBe(newerTrip);
    // The rest keeps syncing.
    work.edit('groc', (text) => text + '- [ ] Bread [id:: cccccc]\n');
    await work.sync();
    await laptop.sync();
    expect(laptop.text('groc')).toContain('Bread');
  });
});

describe('a sync cut off once the merged text is written here (SYNC-01, 23 Dec 2026)', () => {
  const note = (...lines: string[]): string => head('trip', 'note') + lines.join('\n') + '\n';
  const two = async (start: string) => {
    const drive = new FakeDrive();
    const [a, b] = [new Pc('A-PC', drive), new Pc('B-PC', drive)];
    a.add('trip', 'Trip', start);
    await a.sync();
    await b.sync();
    return { drive, a, b };
  };
  /** The next upload of a list fails with `problem`, everything before it done. */
  const failUpload = (drive: FakeDrive, problem: 'offline' | 'quota' | 'auth'): void => {
    drive.gap = async (file) => {
      if (file.kind !== 'list') return;
      drive.gap = null;
      throw new DriveError(problem);
    };
  };
  const settle = async (...pcs: Pc[]): Promise<void> => {
    for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
  };

  it('what arrived isn’t taken for typed here: edited, added to or repeated, it is there once', async () => {
    for (const problem of ['offline', 'quota', 'auth'] as const) {
      const cases: [string[], (a: Pc, b: Pc) => Promise<void> | void, string[]][] = [
        [
          ['zebra 1', 'zebra 2'],
          (_a, b) => b.edit('trip', (text) => text.replace('zebra 1', 'zebra 1!')),
          ['one', 'zebra 1!', 'zebra 2', 'apple'],
        ],
        [
          ['zebra 1', 'zebra 2'],
          async (a) => {
            a.edit('trip', (text) => text.replace('zebra 1', 'new above\nzebra 1'));
            await a.sync();
          },
          ['one', 'new above', 'zebra 1', 'zebra 2', 'apple'],
        ],
        [
          ['Milan', '---', 'Rome', '---', 'Bari'],
          () => undefined,
          ['one', 'Milan', '---', 'Rome', '---', 'Bari', 'apple'],
        ],
      ];
      for (const [arrived, then, wanted] of cases) {
        const { drive, a, b } = await two(note('one'));
        a.edit('trip', (text) => `${text}${arrived.join('\n')}\n`);
        await a.sync();
        b.edit('trip', (text) => `${text}apple\n`);
        failUpload(drive, problem);
        expect((await b.sync()).status).toBe(problem);
        await then(a, b);
        await settle(b, a);
        for (const pc of [a, b]) expect(pc.text('trip')).toBe(note(...wanted));
      }
    }
  });

  it('a full Drive: every run leaves the note as it is', async () => {
    const { drive, a, b } = await two(note('one'));
    a.edit('trip', (text) => `${text}Milan\n---\nRome\n---\nBari\n`);
    await a.sync();
    b.edit('trip', (text) => `${text}apple\n`);
    drive.quota = 0;
    for (let run = 0; run < 4; run++) expect((await b.sync()).status).toBe('quota');
    expect(b.text('trip')).toBe(note('one', 'Milan', '---', 'Rome', '---', 'Bari', 'apple'));
  });

  it('a list deleted, renamed or moved from then on counts as ever', async () => {
    const cut = async () => {
      const { drive, a, b } = await two(note('one'));
      a.edit('trip', (text) => `${text}zebra\n`);
      await a.sync();
      b.edit('trip', (text) => `${text}apple\n`);
      failUpload(drive, 'offline');
      await b.sync();
      return { drive, a, b };
    };
    const deleted = await cut();
    // B has seen what A wrote, so its delete stands…
    deleted.b.lists.delete('trip');
    await settle(deleted.b, deleted.a);
    expect(deleted.drive.fileNamed('Trip')).toBeUndefined();
    expect(deleted.a.trash).toEqual(['trip']);
    // …but not over an edit it hasn't seen.
    const edited = await cut();
    edited.b.lists.delete('trip');
    edited.a.edit('trip', (text) => `${text}later\n`);
    await edited.a.sync();
    await settle(edited.b, edited.a);
    expect(edited.b.text('trip')).toContain('later');
    const renamed = await cut();
    const list = renamed.b.lists.get('trip');
    if (list) list.name = 'Kazbegi';
    await settle(renamed.b, renamed.a);
    expect(renamed.a.lists.get('trip')).toEqual({
      name: 'Kazbegi',
      text: note('one', 'zebra', 'apple'),
    });
  });

  /**
   * Stops a PC at its `at`-th step (a request, a file, a base or the state written), before or after
   * it: offline, or closed (what is on disk stays, and a new Flint starts from it).
   */
  const stopAt = (
    pc: Pc,
    drive: FakeDrive,
    at: number,
    after: boolean,
    how: 'offline' | 'closed',
  ): { now: () => Pc } => {
    let count = 0;
    let closed: Pc | null = null;
    const step = async <T>(call: () => Promise<T>): Promise<T> => {
      if (closed) throw new Error('closed');
      count++;
      const here = count === at;
      const stop = (): never => {
        if (how === 'offline') throw new DriveError('offline');
        closed = pc.restarted(drive);
        closed.saved = pc.saved;
        throw new Error('closed');
      };
      if (here && !after) stop();
      const answer = await call();
      if (here) stop();
      return answer;
    };
    const engine = pc.engine as unknown as {
      drive: Drive;
      local: LocalSide;
      bases: BaseStore;
      save: () => Promise<void>;
    };
    const { drive: real, bases, save } = engine;
    pc.intercept(step);
    const local = how === 'closed';
    // Only a crash stops between two files written here.
    if (local) {
      engine.local = Object.assign(Object.create(pc) as Pc, {
        write: (...args: Parameters<Pc['write']>) => step(() => pc.write(...args)),
      });
      engine.bases = {
        get: (id) => bases.get(id),
        set: (id, text) => step(() => bases.set(id, text)),
        delete: (id) => step(() => bases.delete(id)),
      };
      engine.save = () => step(save);
    }
    return {
      now: () => {
        Object.assign(engine, { drive: real, local: pc, bases, save });
        return closed ?? pc;
      },
    };
  };

  it('closed at any step, what was typed since included: nothing is there twice', async () => {
    for (let at = 1; at <= 30; at++)
      for (const after of [false, true])
        for (const then of ['nothing', 'edit', 'above'] as const) {
          const { drive, a, b } = await two(note('one'));
          a.edit('trip', (text) => `${text}zebra 1\nzebra 2\n`);
          await a.sync();
          b.edit('trip', (text) => `${text}apple\npear\n`);
          const stop = stopAt(b, drive, at, after, 'closed');
          await b.sync();
          const pc = stop.now();
          if (then === 'edit') pc.edit('trip', (text) => text.replace('pear', 'pears'));
          if (then === 'above') {
            a.edit('trip', (text) => text.replace('zebra 1', 'new above\nzebra 1'));
            await a.sync();
          }
          await settle(pc, a);
          const lines = ['one', ...(then === 'above' ? ['new above'] : []), 'zebra 1', 'zebra 2'];
          const where = `${then}, ${after ? 'after' : 'before'} step ${at}`;
          for (const each of [pc, a])
            expect(each.text('trip'), where).toBe(
              note(...lines, 'apple', then === 'edit' ? 'pears' : 'pear'),
            );
        }
  });

  const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 300);
  const turns = (edit: fc.Arbitrary<Edit>) =>
    fc.array(
      fc.record({
        pc: fc.nat({ max: 2 }),
        edits: fc.array(edit, { maxLength: 3 }),
        others: fc.array(edit, { maxLength: 2 }),
        stop: fc.option(
          fc.record({
            at: fc.integer({ min: 1, max: 14 }),
            after: fc.boolean(),
            how: fc.constantFrom('offline' as const, 'closed' as const),
          }),
          { nil: null },
        ),
      }),
      { minLength: 2, maxLength: 9 },
    );

  for (const [name, edit, mode] of [
    ['a note, only added to', additions, 'note'],
    ['a note, any edit', edits, 'note'],
    ['a task’s body, any edit', edits, 'tasks'],
  ] as const)
    it(`${name}, syncs cut off at any step: nothing lost, twice at most after a stop, every PC the same`, async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 2, max: 3 }), turns(edit), async (count, script) => {
          const top = head('trip', mode) + (mode === 'tasks' ? '- [ ] Pack [id:: aaaaaa]\n' : '');
          const indent = mode === 'tasks' ? '  ' : '';
          const join = (lines: readonly string[]): string =>
            top + lines.map((line) => (line === '' ? '\n' : `${indent}${line}\n`)).join('');
          const linesOf = (text: string): string[] =>
            text
              .slice(top.length)
              .split('\n')
              .slice(0, -1)
              .map((line) => line.slice(line === '' ? 0 : indent.length));
          const drive = new FakeDrive();
          const pcs = Array.from({ length: count }, (_, n) => new Pc(`PC-${n}`, drive));
          pcs[0]?.add('trip', 'Trip', join(START));
          for (const pc of pcs) await pc.sync();
          const typing = new Typing();
          const type = (who: number, some: readonly Edit[]): void => {
            for (const each of some)
              pcs[who]?.edit('trip', (text) => join(typing.apply(linesOf(text), each, who)));
          };
          for (const { pc, edits: some, others, stop } of script) {
            const who = pc % count;
            type(who, some);
            type((who + 1) % count, others);
            drive.clock += 200_000;
            const here = pcs[who] as Pc;
            const cut = stop ? stopAt(here, drive, stop.at, stop.after, stop.how) : null;
            await here.sync();
            if (cut) pcs[who] = cut.now();
          }
          for (let round = 0; round < 3; round++)
            for (const pc of pcs) {
              drive.clock += 200_000;
              await pc.sync();
            }
          const text = pcs[0]?.text('trip') ?? '';
          const conflicts = text.split('[!conflict]').length - 1;
          for (const pc of pcs) expect(pc.text('trip')).toBe(text);
          expect(drive.contents().get('Trip')).toBe(text);
          typing.check(
            linesOf(text),
            conflicts,
            script.filter(({ stop }) => stop?.how === 'closed').length,
          );
          // Closed before a list was written, and typed in since: what arrived may get its callout.
          if (edit === additions && !script.some(({ stop }) => stop?.how === 'closed'))
            expect(conflicts).toBe(0);
        }),
        { numRuns: RUNS, ...SAME_RUNS },
      );
    }, 120_000);
});
