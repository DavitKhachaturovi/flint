/**
 * PCs whose personal sync (SYNC-01) can be stopped at any step: a request, or a file, a base or the
 * state written. What is on disk stays, as when Flint is closed.
 */
import {
  DriveError,
  type AgentFlag,
  type Drive,
  type LocalGroup,
  type LocalItem,
  type LocalSide,
} from '../src/sync/drive.js';
import { SyncEngine, type SyncReport } from '../src/sync/engine.js';
import {
  cancelMove,
  followMove,
  leftHalfWay,
  movePlace,
  type MoveOptions,
} from '../src/sync/move.js';
import { FakeDrive } from '../src/sync/fake-drive.js';
import { readState, type SyncState } from '../src/sync/state.js';
import { numbers, People, START, TASKS, type Outcome } from './several-lists.js';

/** `offline`: that request fails; `closed`: nothing after it happens; `locked`: a list can't be written. */
export type Stop =
  | { readonly how: 'offline' | 'closed'; readonly at: number | string; readonly after?: boolean }
  | { readonly how: 'locked'; readonly list: string };

export class CutPc {
  readonly device: string;
  drive: FakeDrive;
  /** Both places your lists can be in (D-197). */
  places: { readonly google: FakeDrive; readonly microsoft: FakeDrive } | null = null;
  readonly lists = new Map<string, { name: string; text: string }>();
  readonly bases = new Map<string, string>();
  readonly trash: string[] = [];
  /** Lists deleted or moved to a space, as they were: an Undo or a restore brings them back. */
  private readonly gone = new Map<string, { name: string; text: string }>();
  private readonly away = new Set<string>();
  /** `state.json` as on disk. */
  saved: string | null = null;
  state: SyncState;
  /** The Flint installed: its engine and how it reads the state. */
  flint = { SyncEngine, readState };
  private engine: SyncEngine;
  private stop: Stop | null = null;
  private steps = 0;
  private closed = false;
  /** Called before each step: another PC may do something there. */
  before: ((step: string) => Promise<void>) | null = null;
  readonly busy = new Set<string>();
  /** D-199: how long each step takes, so that those side by side end in any order. */
  turns: (() => number) | null = null;
  /** How far this PC's clock is off (ms). */
  skew = 0;
  /** Its marks of Hidden from agents (AGENT-06); null: it has none to do with. */
  marks: Record<string, AgentFlag> | null = null;
  /** Its groups; those that arrive aren't taken over. */
  groups: LocalGroup[] = [];
  /** Lists sent to Drive. */
  uploads = 0;

  constructor(device: string, drive: FakeDrive) {
    this.device = device;
    this.drive = drive;
    this.state = this.flint.readState(null);
    this.state.mode = 'everything';
    this.engine = this.started();
  }

  /** Flint starts again, from what is on disk. */
  restart(flint = this.flint): void {
    this.flint = flint;
    this.state = flint.readState(this.saved);
    if (this.places) this.drive = this.places[this.state.provider];
    this.state.mode = 'everything';
    this.closed = false;
    this.engine = this.started();
  }

  private async step<T>(name: string, call: () => T | Promise<T>): Promise<T> {
    if (this.closed) throw new Error('closed');
    this.steps++;
    await this.before?.(name);
    for (let left = this.turns?.() ?? 0; left > 0; left--) await Promise.resolve();
    if (this.closed) throw new Error('closed');
    const { stop } = this;
    if (stop?.how === 'locked') {
      if (name === `write ${stop.list}`) throw new Error('EBUSY');
      return call();
    }
    const here =
      stop !== null &&
      (stop.how === 'closed' || name.startsWith('drive')) &&
      (typeof stop.at === 'number' ? this.steps >= stop.at : stop.at === name);
    if (!here) return call();
    if (stop.after) await call();
    this.stop = null;
    if (stop.how === 'offline') throw new DriveError('offline');
    this.closed = true;
    throw new Error('closed');
  }

  private through(drive: FakeDrive): Drive {
    const real = drive.as();
    return {
      folder: (...args) => this.step('drive folder', () => real.folder(...args)),
      list: (...args) => this.step('drive list', () => real.list(...args)),
      read: (file) =>
        this.step(drive.isTrashed(file.id) ? 'drive read trashed' : 'drive read', () =>
          real.read(file),
        ),
      ...(real.holds && { holds: real.holds }),
      create: (...args) => this.step('drive create', () => real.create(...args)),
      update: (file, ...rest) =>
        this.step(`drive update ${file.flintId}`, () => {
          if (file.kind === 'list') this.uploads++;
          return real.update(file, ...rest);
        }),
      versions: (...args) => this.step('drive versions', () => real.versions(...args)),
      readVersion: (...args) => this.step('drive readVersion', () => real.readVersion(...args)),
      trash: (...args) => this.step('drive trash', () => real.trash(...args)),
      ...(real.restore && {
        restore: (file) => this.step('drive restore', () => real.restore?.(file) ?? null),
      }),
    };
  }

  private started(): SyncEngine {
    const { state, lists, bases, drive } = this;
    const local: LocalSide = {
      device: this.device,
      now: () => drive.clock + this.skew,
      busy: (id) => this.busy.has(id),
      elsewhere: (id) => this.away.has(id),
      items: () =>
        Promise.resolve(
          [...lists].map(([listId, { name, text }]): LocalItem => ({
            listId,
            name,
            group: null,
            skip: text === '',
          })),
        ),
      read: (id) => Promise.resolve(lists.get(id)?.text ?? null),
      write: (id, text, name) =>
        this.step(`write ${id}`, () => {
          const used = lists.get(id)?.name ?? name;
          lists.set(id, { name: used, text });
          return used;
        }),
      rename: (id, name) =>
        this.step('rename', () => {
          const list = lists.get(id);
          if (list) list.name = name;
          return name;
        }),
      trashList: (id) =>
        this.step('trash', () => {
          this.trash.push(lists.get(id)?.text ?? '');
          lists.delete(id);
        }),
      trashTask: (_id, block) => Promise.resolve(void this.trash.push(block)),
      groups: () => Promise.resolve(this.groups),
      applyGroups: () => Promise.resolve(),
      taskTimes: () => Promise.resolve(new Map()),
      applyTaskTimes: () => Promise.resolve(),
      renamedTasks: () => Promise.resolve(),
      readAttachment: () => Promise.resolve(null),
      attachmentSize: () => Promise.resolve(null),
      writeAttachment: () => Promise.resolve(),
      linkedFileSize: () => Promise.resolve(null),
      ...(this.marks && {
        agentFlags: () => Promise.resolve({ ...this.marks }),
        applyAgentFlags: (more) => Promise.resolve(void Object.assign(this.marks ?? {}, more)),
      }),
    };
    return new this.flint.SyncEngine({
      drive: this.through(drive),
      local,
      state,
      bases: {
        get: (id) => Promise.resolve(bases.get(id) ?? null),
        set: (id, text) => this.step(`base ${id}`, () => void bases.set(id, text)),
        delete: (id) => this.step(`base ${id}`, () => void bases.delete(id)),
      },
      folderName: 'Flint',
      app: { name: 'Flint', version: '1.9.2' },
      save: () => this.step('save', () => void (this.saved = JSON.stringify(state))),
    });
  }

  /** A sync, stopped or not; a closed Flint has started again after it. */
  async sync(stop: Stop | null = null): Promise<SyncReport['status']> {
    this.stop = stop;
    this.steps = 0;
    const { status } = await this.engine.run();
    this.stop = null;
    if (this.closed) {
      this.restart();
      // The first thing it does, before anyone can type in it. (Not before D-202.)
      await (this.engine as Partial<SyncEngine>).look?.();
    } else this.saved = JSON.stringify(this.state);
    return status;
  }

  private goesTo(provider: 'google' | 'microsoft'): MoveOptions {
    if (!this.places) throw new Error('one place only');
    const { device, state, bases } = this;
    return {
      from: this.through(this.drive),
      to: this.through(this.places[provider]),
      place: { provider, account: 'you@example.com' },
      state,
      save: () => this.step('state', () => void (this.saved = JSON.stringify(state))),
      bases: {
        get: (id) => Promise.resolve(bases.get(id) ?? null),
        set: (id, text) => this.step(`base ${id}`, () => void bases.set(id, text)),
        delete: (id) => this.step(`base ${id}`, () => void bases.delete(id)),
      },
      read: (id) => Promise.resolve(this.lists.get(id)?.text ?? null),
      device,
      app: { name: 'Flint', version: '1.11.0' },
      now: () => this.drive.clock + this.skew,
      folderName: 'Flint',
      cancelled: () => this.giveUp,
      gathered: () => this.engine.gather(),
      settled: async () => {
        for (let run = 0; run < 4; run++) {
          const { status, again } = await this.engine.run();
          if (this.closed) throw new Error('closed');
          if (status !== 'synced') return false;
          const left = [state.writes, state.replaced, state.landing].flatMap(Object.keys);
          if (!again && left.length === 0) return true;
        }
        return false;
      },
    };
  }

  /** The user cancels, when a move asks. */
  giveUp = false;

  /** This PC is at the other place from here on. */
  private async arrive(provider: 'google' | 'microsoft', next: SyncState): Promise<void> {
    const state: SyncState = { ...next, provider };
    await this.step('state', () => void (this.saved = JSON.stringify(state)));
    this.restart();
  }

  /** Moves your lists (or goes on with it). Throws as `movePlace` does, and 'closed'. */
  async move(provider: 'google' | 'microsoft', stop: Stop | null = null): Promise<void> {
    this.stop = stop;
    this.steps = 0;
    try {
      await this.arrive(provider, await movePlace(this.goesTo(provider)));
    } finally {
      this.stop = null;
    }
  }

  async cancel(provider: 'google' | 'microsoft'): Promise<void> {
    await cancelMove(this.goesTo(provider));
  }

  /** Goes along with a move another PC made. */
  async follow(provider: 'google' | 'microsoft', stop: Stop | null = null): Promise<void> {
    this.stop = stop;
    this.steps = 0;
    try {
      const options = this.goesTo(provider);
      const next = await followMove(options).catch(async (error: unknown) => {
        // Left half-way by a PC that is gone: brought to an end here, as the app does.
        const left = !this.closed && (await leftHalfWay(options).catch(() => false));
        if (!left) throw error;
        return movePlace(options);
      });
      await this.arrive(provider, next);
    } finally {
      this.stop = null;
    }
  }

  leave(id: string, how: 'deleted' | 'away'): void {
    const list = this.lists.get(id);
    if (!list) return;
    this.gone.set(id, list);
    this.lists.delete(id);
    if (how === 'away') this.away.add(id);
  }

  /** The copy, when it stays in Trash: the list is there again already. */
  back(id: string): string | null {
    const list = this.gone.get(id);
    this.away.delete(id);
    this.gone.delete(id);
    if (list && this.lists.has(id)) return list.text;
    if (list) this.lists.set(id, list);
    return null;
  }

  text(id: string): string {
    return this.lists.get(id)?.text ?? '';
  }

  set(id: string, text: string): void {
    this.lists.set(id, { name: this.lists.get(id)?.name ?? id, text });
  }

  edit(id: string, change: (text: string) => string): void {
    this.set(id, change(this.text(id)));
  }
}

export async function settle(...pcs: CutPc[]): Promise<void> {
  for (let round = 0; round < 4; round++)
    for (const pc of pcs) {
      pc.drive.clock += 200_000;
      await pc.sync();
    }
}

/** PCs that all have these lists, synced a while ago. */
export async function synced(
  lists: Readonly<Record<string, string>>,
  count = 2,
  prepare: (pc: CutPc, index: number) => void = () => undefined,
): Promise<CutPc[]> {
  const drive = new FakeDrive();
  const pcs = Array.from({ length: count }, (_, index) => new CutPc(`PC-${index}`, drive));
  pcs.forEach(prepare);
  for (const [id, text] of Object.entries(lists)) pcs[0]?.set(id, text);
  await settle(...pcs);
  drive.clock += 600_000;
  return pcs;
}

export interface Scene {
  readonly count?: number;
  /** Another PC also syncs in the middle of a sync. */
  readonly races?: boolean;
  /** Lists are also deleted or moved to a space, and come back as they were. */
  readonly leaving?: boolean;
  readonly prepare?: (pc: CutPc, index: number) => void;
  /** D-199: requests side by side are answered in any order. */
  readonly uneven?: boolean;
  /** After a stop, before the next edit. */
  readonly stopped?: (pc: CutPc) => void;
}

/** People edit on every PC while syncs are cut off; what became of it once all is synced. */
export async function cutOffPcs(
  seed: number,
  { count = 2, races = false, leaving = false, uneven = false, prepare, stopped }: Scene = {},
): Promise<Outcome & { readonly agree: boolean; readonly quiet: boolean }> {
  const next = numbers(seed);
  const people = new People(next);
  const pcs = await synced(START, count, prepare);
  const [first] = pcs as [CutPc];
  if (uneven) {
    const draw = numbers(seed + 1);
    for (const pc of pcs) pc.turns = () => Math.floor(draw() * 6);
  }
  const lists = (pc: CutPc) => ({
    get: (id: string) => pc.lists.get(id)?.text,
    set: (id: string, text: string) => pc.set(id, text),
  });
  for (let turn = 2 + people.below(4); turn > 0; turn--) {
    // Closer together than two minutes, writes are repaired as made side by side (D-190 Q9).
    first.drive.clock += races && people.below(2) === 0 ? 20_000 : 200_000;
    const who = people.below(count);
    const pc = pcs[who] ?? first;
    const other = pcs[(who + 1) % count] ?? first;
    for (let left = people.below(4); left > 0; left--) people.act(lists(pc));
    for (let left = people.below(3); left > 0; left--) people.act(lists(other));
    if (leaving && people.below(3) === 0) {
      const list = [...TASKS, 'n1'][people.below(3)] ?? 'n1';
      people.act(lists(other));
      await other.sync();
      const cut = people.below(3);
      if (cut === 0) await pc.sync({ how: 'locked', list });
      if (cut === 1) await pc.sync({ how: 'closed', at: 1 + people.below(30) });
      // Typed in what was written of that sync already.
      if (people.below(2) === 0) people.act(lists(pc));
      const second = [...TASKS, 'n1'][people.below(6)] ?? list;
      const gone = [...new Set([list, second])];
      for (const id of gone) pc.leave(id, people.below(2) === 0 ? 'deleted' : 'away');
      const back = (): void => {
        for (const id of gone) people.leftInTrash(pc.back(id));
      };
      const when = people.below(4);
      const at = 1 + people.below(12);
      if (when === 0) {
        // Undone while a sync runs.
        let steps = 0;
        // (Not inside a write: only the file system sees that moment.)
        pc.before = (step) => {
          if (step.startsWith('write') || ++steps !== at) return Promise.resolve();
          back();
          return Promise.resolve();
        };
      }
      if (when < 3) await pc.sync(when === 1 ? { how: 'closed', at } : null);
      pc.before = null;
      if (people.below(2) === 0) await pc.sync({ how: 'offline', at: 1 });
      back();
      if (people.below(2) === 0) people.act(lists(pc));
      continue;
    }
    const kind = people.below(10);
    if (kind < 5) {
      const at = 1 + people.below(30);
      const list = [...TASKS, 'n1'][people.below(3)] ?? 'n1';
      const how = (['offline', 'closed', 'locked'] as const)[people.below(3)] ?? 'closed';
      await pc.sync(how === 'locked' ? { how, list } : { how, at, after: people.below(2) === 0 });
      stopped?.(pc);
      if (people.below(3) > 0) people.act(lists(pc));
    } else if (kind === 5 && races) {
      // The other PC's write is replaced: this one's lands right on it (Drive only checks before).
      // Drive's version list may lag, and Flint be closed before it was looked at.
      const { drive } = first;
      drive.gap = async (_file, device) => {
        if (device !== pc.device) return;
        drive.gap = null;
        await other.sync();
      };
      drive.behind = people.below(2);
      await pc.sync(people.below(2) === 0 ? { how: 'closed', at: 5 + people.below(12) } : null);
      drive.gap = null;
      if (people.below(2) === 0) await other.sync();
      drive.behind = 0;
    } else if (kind < 8 && races) {
      const at = ['drive update', 'write ', 'drive versions'][people.below(3)] ?? '';
      pc.before = async (step) => {
        if (!step.startsWith(at)) return;
        pc.before = null;
        await other.sync();
      };
      await pc.sync();
      pc.before = null;
    } else await pc.sync();
  }
  await settle(...pcs);
  // The order of a list's tasks may take a few more rounds to be the same everywhere.
  await settle(...pcs);
  const uploads = (): number => pcs.reduce((sum, pc) => sum + pc.uploads, 0);
  const before = uploads();
  for (const pc of pcs) await pc.sync();
  const texts = (pc: CutPc): string[] => Object.keys(START).map((id) => pc.text(id));
  // Closed between a delete in Drive and its record: every PC keeps its copy, stops syncing the list
  // and says so (D-161). Each may then have what the others don't.
  const apart = pcs.some((pc) => pc.state.notices.length > 0);
  // A delete undone while another PC syncs may still win: the list is in Trash, on every PC then
  // (in 1.9.1 too; docs/handoff.md §3).
  const deleted = Object.keys(START).some((id) => pcs.every((pc) => !pc.lists.has(id)));
  const outcome = people.outcome(
    apart ? pcs.flatMap(texts) : texts(first),
    pcs.flatMap((pc) => pc.trash),
  );
  return {
    ...outcome,
    trashed: leaving && deleted ? [] : outcome.trashed,
    doubled: apart ? [] : outcome.doubled,
    agree: apart || pcs.every((pc) => texts(pc).join('\n') === texts(first).join('\n')),
    quiet: uploads() === before,
  };
}
