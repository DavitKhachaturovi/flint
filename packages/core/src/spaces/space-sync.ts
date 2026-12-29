/**
 * SPACE-02 (D-190, docs/04 §9, docs/05 §5): one sync round of a space's text with its provider.
 * 1. This side's lists and notes are read and split (`splitPersonal`: your pins, reminders and
 *    mutes stay here); with the space's bookkeeping they make this side's `.flintspace`. A round
 *    refuses to start (nothing uploaded) while two files claim one list ID (a copy made outside
 *    Flint) or a task list's pinned, reminded or muted task has no ID (not saved by Flint yet).
 *    After a round that stopped half-way through renames (a file named `~flint-moving …` is left),
 *    every list goes up under the name the base has for it, so the interrupted renames, which were
 *    the other side's, are simply applied again.
 * 2. It is written safely (`writeSafely`, Q9), merged with whatever the provider holds
 *    (`spaceMerge3`: lists by ID, deletes against edits, renames; the other side's file checked).
 * 3. The merged space comes back to the local files **by list ID**, never by name alone, and no
 *    file is ever replaced: lists the merge dropped go to Trash, except a list a member took out
 *    of the space (D-190 Q15: `removed.json`), which stays here detached; renames go where the name is free
 *    (names compared as Windows does), a cycle (a swap) through a temporary name, and one waiting
 *    on a list left alone waits a round; changed lists are written, new ones created; tasks another
 *    member deleted go to Trash; the bookkeeping is written. A list or bookkeeping file changed
 *    here during the round (`changedSince`, checked again right before each write) is left for the
 *    next round.
 * 4. The next base, per list ID: the merged space, except what was left alone this round, whose
 *    base stays what its local text was made from. Your fields on tasks that couldn't be put in
 *    place this round (moved into a list left alone) are kept for the next (`carried`).
 * A round may stop anywhere (an error, a crash): what was sent and what is being put in place is
 * noted first (`RoundStage`), so the next one starts from the right base, list by list.
 * Nothing is written locally before the provider has the merged space. The app runs each local
 * check and write in the workspace's queue (none of its own saves lands between them), and a note
 * being typed in with nothing saved yet counts as changed (`changedSince`), so it waits a round.
 */
import {
  allTasks,
  isProvisionalKey,
  parseDocument,
  serializeDocument,
  type FlintDocument,
} from '../format/document.js';
import { ID_PATTERN } from '../format/fields.js';
import { attachmentNames } from '../sync/engine.js';
import { madeFrom } from '../sync/diff.js';
import type { ListsMergeContext } from '../sync/merge.js';
import { applyPersonal, splitPersonal, type PersonalFields } from './personal.js';
import {
  MOVING_PREFIX,
  SpaceArchiveError,
  readSpaceArchive,
  writeSpaceArchive,
  type SpaceArchive,
  type SpaceMetaName,
} from './space-archive.js';
import { withSpaceDevice, type SpaceDevice } from './space-compat.js';
import { readSpaceRemoved, type SpaceRemoval } from './space-removed.js';
import { withDeletedLists } from './space-revive.js';
import { sha256 } from './sha256.js';
import { inOwnOrder } from './space-groups.js';
import { listIdOf, spaceMerge3 } from './space-merge.js';
import { SpaceStoreError, type SpaceStore } from './store.js';
import { windowsKeys } from './untrusted-names.js';
import { readPendingWrite, writeSafely, type PendingWrite } from './write-safely.js';
import { ZipError, type ZipCodec } from './zip.js';

export { MOVING_PREFIX } from './space-archive.js';

/** A space's folder on this device, as the round sees it. */
export interface LocalSpace {
  /** Its lists and notes now: file name (without `.md`) → text, as saved by Flint. */
  lists(): Promise<ReadonlyMap<string, string>>;
  /** Its bookkeeping files now (`space.json` and the rest). */
  meta(): Promise<ReadonlyMap<SpaceMetaName, string>>;
  /**
   * Whether the file `name` no longer holds exactly `text` (edited, renamed away or deleted since
   * `lists()`): the round then leaves that list for the next one.
   */
  changedSince(name: string, text: string): Promise<boolean>;
  /**
   * Writes a list `lists()` returned under this name (and that `changedSince` says is unchanged).
   * False when it changed here meanwhile after all: it is left as it is, for the next round.
   */
  write(name: string, text: string): Promise<boolean>;
  /** Makes a new list; throws when a file of that name exists (never replaces one). */
  create(name: string, text: string): Promise<void>;
  /**
   * Renames a list; throws when another file is named `to` (never replaces one). A rename that
   * changes only the case of the name is allowed.
   */
  rename(from: string, to: string): Promise<void>;
  /** Into the space's Trash (Undo-able, never deleted outright). */
  trash(name: string): Promise<void>;
  /**
   * D-190 Q15: a list a member took out of the space: the file stays as it is and leaves the
   * space's sync (`lists()` no longer returns it). Without this, such a list goes to Trash.
   */
  detach?(name: string, id: string, removal: SpaceRemoval): Promise<void>;
  /** A task another member deleted, into the space's Trash (`block`: its text, as in the list). */
  trashTask(name: string, block: string): Promise<void>;
  writeMeta(name: SpaceMetaName, text: string): Promise<void>;
}

/** What a round keeps between rounds (local only): the merge base and the round's state. */
export interface SpaceBase {
  read(): Promise<Uint8Array | null>;
  write(content: Uint8Array): Promise<void>;
  /**
   * The round's state as JSON: your fields on tasks it couldn't put in place yet, whether a round
   * stopped half-way through renames, a write whose gap check didn't run, and how far a round that
   * stopped had come (`RoundStage`).
   */
  readState(): Promise<string | null>;
  writeState(text: string): Promise<void>;
}

/** Lists by ID as a round had them; null: not there any more. */
type Lists = Record<string, { readonly name: string; readonly text: string } | null>;

/**
 * How far a round has come, kept until its base is written: whatever stops it (an error, a crash),
 * the next one knows what each list here was made from, and never takes what this side sent, or
 * what arrived, for typed since.
 */
interface RoundStage {
  /** The base it started from (its hash): of any other, this says nothing. */
  readonly base: string;
  /** The lists sent up that differ from that base. */
  readonly sent: Lists;
  /** Whether the provider surely has them. */
  readonly up: boolean;
  /** The merged lists being put in place here, where they differ from what was sent. */
  readonly here: Lists;
  /** Lists sent as deleted that are here again: as the base had them before it became what was sent. */
  readonly was?: Lists;
}

interface RoundState {
  stage: RoundStage | null;
  carried: Map<string, PersonalFields>;
  /** A round set lists aside under temporary names and may not have finished. */
  moving: boolean;
  pending: PendingWrite | null;
  /** The tasks of which an old copy came back here since a write in `pending` (D-211). */
  readonly old: Set<string>;
  /** Rounds in a row that couldn't read the space's older versions, for a list deleted there. */
  refused: number;
}

/** Rounds that may fail because the provider refuses the space's older versions. */
const REFUSED_ROUNDS = 5;

export interface SpaceRoundReport {
  /** Whether this side's changes went up. */
  readonly uploaded: boolean;
  readonly written: readonly string[];
  readonly created: readonly string[];
  readonly renamed: readonly (readonly [string, string])[];
  readonly trashed: readonly string[];
  /** Lists another member took out of the space, kept here detached (D-190 Q15). */
  readonly detached: readonly string[];
  /** Tasks another member deleted, put in Trash: `list name` and task ID. */
  readonly trashedTasks: readonly (readonly [string, string])[];
  /** Lists left for the next round (changed here meanwhile, or their name held). */
  readonly skipped: readonly string[];
  /**
   * What this side's lists hold besides the shared text, as a key: your pins, reminders and mutes,
   * and the attachments linked. When it changes, the app syncs your `.flintmine` and the
   * attachments at once rather than at their next turn (the quick rounds send only the text).
   */
  readonly beside: string;
}

export class SpaceRoundError extends Error {
  readonly problem: 'duplicate-id' | 'unsaved';

  constructor(problem: SpaceRoundError['problem'], message: string) {
    super(message);
    this.name = 'SpaceRoundError';
    this.problem = problem;
  }
}

export interface SpaceRoundOptions {
  readonly store: SpaceStore;
  /** The space's `.flintspace` at the provider. */
  readonly fileId: string;
  readonly local: LocalSpace;
  readonly base: SpaceBase;
  readonly codec: ZipCodec;
  readonly context: ListsMergeContext;
  /** SYNC-02: this device, entered in the space's `compat.json` each round. */
  readonly device?: SpaceDevice;
  readonly now?: () => Date;
  /** This member (their account's address): named in `items.json` for what changed here. */
  readonly member?: string;
}

/** One key per file name as Windows sees it. */
const nameKey = (name: string): string => windowsKeys(name)[0] ?? name;

interface Named {
  readonly name: string;
  readonly text: string;
}

/** Lists by name for a base, the names told apart where two are one to Windows. */
function listsOf(lists: readonly Named[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const { name, text } of lists) {
    let key = name;
    for (let n = 2; taken.has(nameKey(key)); n++) key = `${name} (${n})`;
    taken.add(nameKey(key));
    out.set(key, text);
  }
  return out;
}

/** A task's own text (its line, body and subtasks), as Trash keeps it. */
function taskBlock(document: FlintDocument, key: string): string | null {
  for (const { task } of allTasks(document))
    if (task.key === key)
      return serializeDocument({ ...document, frontmatter: null, blocks: [task] }).trimEnd();
  return null;
}

/** The round's state as kept: your fields as their text, put back as written. */
function writeState(state: RoundState): string {
  const out: Record<string, Record<string, string>> = {};
  for (const [id, each] of state.carried) {
    const entry: Record<string, string> = {};
    if (each.reminder) entry['reminder'] = each.reminder.raw?.value ?? '';
    if (each.muted) entry['muted'] = each.muted.raw?.value ?? 'true';
    if (each.pinned) entry['pinned'] = each.pinned.raw?.value ?? 'true';
    out[id] = entry;
  }
  return JSON.stringify({
    carried: out,
    moving: state.moving,
    pending: state.pending,
    ...(state.old.size > 0 && { old: [...state.old] }),
    ...(state.stage && { stage: state.stage }),
    ...(state.refused > 0 && { refused: state.refused }),
  });
}

function readLists(value: unknown): Lists | null {
  if (typeof value !== 'object' || value === null) return null;
  const out: Lists = {};
  for (const [id, each] of Object.entries(value as Record<string, unknown>)) {
    const { name, text } = (each ?? {}) as Record<string, unknown>;
    if (each === null) out[id] = null;
    else if (typeof name === 'string' && typeof text === 'string') out[id] = { name, text };
    else return null;
  }
  return out;
}

function readStage(value: unknown): RoundStage | null {
  if (typeof value !== 'object' || value === null) return null;
  const { base, sent, up, here, was } = value as Record<string, unknown>;
  const [sentLists, hereLists, wasLists] = [readLists(sent), readLists(here), readLists(was)];
  if (typeof base !== 'string' || !sentLists || !hereLists) return null;
  return {
    base,
    sent: sentLists,
    up: up === true,
    here: hereLists,
    ...(wasLists && { was: wasLists }),
  };
}

/** The lists of `to` that differ from `from`, by ID; those `to` lacks as null. */
function differing(from: ReadonlyMap<string, Named>, to: ReadonlyMap<string, Named>): Lists {
  const out: Lists = {};
  for (const [id, { name, text }] of to) {
    const was = from.get(id);
    if (was?.name !== name || was.text !== text) out[id] = { name, text };
  }
  for (const id of from.keys()) if (!to.has(id)) out[id] = null;
  return out;
}

function readState(text: string | null): RoundState {
  const out = new Map<string, PersonalFields>();
  const state: RoundState = {
    carried: out,
    moving: false,
    pending: null,
    old: new Set(),
    stage: null,
    refused: 0,
  };
  if (text === null) return state;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return state;
  }
  if (typeof data !== 'object' || data === null) return state;
  const record = data as Record<string, unknown>;
  state.moving = record['moving'] === true;
  state.pending = readPendingWrite(record['pending']);
  if (state.pending && Array.isArray(record['old']))
    for (const id of record['old'] as unknown[]) if (typeof id === 'string') state.old.add(id);
  state.stage = readStage(record['stage']);
  if (typeof record['refused'] === 'number') state.refused = record['refused'];
  const carried = record['carried'];
  if (typeof carried !== 'object' || carried === null) return state;
  for (const [id, value] of Object.entries(carried as Record<string, unknown>)) {
    if (!ID_PATTERN.test(id) || typeof value !== 'object' || value === null) continue;
    // Read back through the format's own reader, so the fields are exactly what a line holds.
    const entry = value as Record<string, unknown>;
    const parts = ['reminder', 'muted', 'pinned']
      .filter((key) => typeof entry[key] === 'string')
      .map((key) => `[${key}:: ${String(entry[key])}]`);
    const line = parseDocument(`- [ ] x ${parts.join(' ')} [id:: ${id}]\n`);
    const fields = [...allTasks(line)][0]?.task.line.fields;
    if (!fields) continue;
    const { reminder, muted, pinned } = fields;
    if (reminder || muted || pinned)
      out.set(id, {
        ...(reminder && { reminder }),
        ...(muted && { muted }),
        ...(pinned && { pinned }),
      });
  }
  return state;
}

export async function spaceRound(options: SpaceRoundOptions): Promise<SpaceRoundReport> {
  const { store, fileId, local, base, codec, context } = options;
  const lists = await local.lists();
  const metaBefore = await local.meta();
  let before = await base.read();
  const baseArchive: SpaceArchive | null = before ? readSpaceArchive(before, codec) : null;
  let baseById = new Map<string, Named>();
  for (const [name, text] of baseArchive?.lists ?? [])
    baseById.set(listIdOf(name, text), { name, text });

  // 1. This side's space, your fields kept apart; refused while IDs are doubled or unsaved.
  const localById = new Map<string, Named>();
  const sharedById = new Map<string, string>();
  const state = readState(await base.readState());
  const saveState = (): Promise<void> => base.writeState(writeState(state));
  // Carried fields only for tasks no local list holds: a local file is the truth for its tasks
  // (a pin cleared there stays cleared).
  const mine = new Map<string, PersonalFields>();
  const localTasks = new Set<string>();
  for (const text of lists.values())
    for (const { task } of allTasks(parseDocument(text))) localTasks.add(task.key);
  for (const [task, fields] of state.carried) if (!localTasks.has(task)) mine.set(task, fields);
  for (const [name, text] of lists) {
    const id = listIdOf(name, text);
    if (localById.has(id))
      throw new SpaceRoundError(
        'duplicate-id',
        `${name} and ${localById.get(id)?.name} share ${id}`,
      );
    localById.set(id, { name, text });
    const split = splitPersonal(parseDocument(text));
    if (split.unkeyed > 0)
      throw new SpaceRoundError('unsaved', `${name} has tasks without IDs (not saved by Flint)`);
    for (const [task, fields] of split.mine) mine.set(task, fields);
    sharedById.set(id, serializeDocument(split.shared));
  }
  // A round that stopped: what the lists here were made from by then is the base now.
  const baseHash = (): string => (before ? sha256(before) : '');
  const { stage } = state;
  const stopped = stage !== null && stage.base === baseHash() ? stage : null;
  const withLists = (by: ReadonlyMap<string, Named>, changed: Lists): Map<string, Named> => {
    const out = new Map(by);
    for (const [id, each] of Object.entries(changed))
      if (each) out.set(id, each);
      else out.delete(id);
    return out;
  };
  const baseOf = (by: ReadonlyMap<string, Named>): Uint8Array =>
    writeSpaceArchive(
      { lists: listsOf([...by.values()]), meta: baseArchive?.meta ?? metaBefore },
      codec,
    );
  const rebase = async (by: Map<string, Named>): Promise<void> => {
    const content = baseOf(by);
    await base.write(content);
    [before, baseById] = [content, by];
  };
  if (stopped?.up) {
    const now = withLists(baseById, stopped.sent);
    for (const [id, each] of Object.entries(stopped.here)) {
      const here = localById.get(id);
      if (!each && !here) now.delete(id);
      if (!each || !here) continue;
      // Of a list sent as deleted, and here again: the base from before that.
      const was = now.get(id) ?? baseById.get(id);
      // Where it isn't known, the older base: a line may be there twice, none is lost.
      const landed = madeFrom(sharedById.get(id) ?? '', each.text, was?.text ?? '');
      if (!landed && !was) continue;
      now.set(id, {
        // Renames that stopped half-way are all done again (below).
        name: !was || (here.name === each.name && !state.moving) ? each.name : was.name,
        text: landed || !was ? each.text : was.text,
      });
    }
    await rebase(now);
  }
  // The names going up: after a round stopped half-way through renames (its state says so, not
  // a file's name), the base's.
  const recovering = state.moving;
  const upNames = new Map<string, string>();
  const upTaken = new Set<string>();
  const order = [...localById].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const claim = (id: string, wanted: string): void => {
    let name = wanted;
    for (let n = 2; upTaken.has(nameKey(name)); n++) name = `${wanted} ${n}`;
    upTaken.add(nameKey(name));
    upNames.set(id, name);
  };
  // Names from the base first (they are unique), then the rest.
  if (recovering)
    for (const [id] of order) {
      const was = baseById.get(id)?.name;
      if (was !== undefined) claim(id, was);
    }
  for (const [id, here] of order)
    if (!upNames.has(id))
      claim(
        id,
        here.name.startsWith(MOVING_PREFIX) ? here.name.slice(MOVING_PREFIX.length) : here.name,
      );
  const shared = new Map<string, string>();
  for (const [id, text] of sharedById) shared.set(upNames.get(id) ?? '', text);
  const metaUp = new Map(metaBefore);
  if (options.device)
    metaUp.set(
      'compat.json',
      withSpaceDevice(
        metaBefore.get('compat.json'),
        options.member !== undefined
          ? { ...options.device, person: options.member }
          : options.device,
        options.now?.() ?? new Date(),
      ),
    );
  const ours = writeSpaceArchive({ lists: shared, meta: metaUp }, codec);
  const sentById = new Map<string, Named>();
  for (const [id, text] of sharedById) sentById.set(id, { name: upNames.get(id) ?? '', text });
  // What the last round had when its write, still in the journal, was made: noted beside the base it
  // started from, or that base already (it stopped again once the write was found).
  const holdsSent = (from: RoundStage): boolean =>
    Object.entries(from.sent).every(([id, each]) => {
      const was = baseById.get(id);
      return each === null ? !was : was?.name === each.name && was.text === each.text;
    });
  const sentBefore =
    stage === null || stage.up
      ? null
      : stopped
        ? withLists(baseById, stopped.sent)
        : holdsSent(stage)
          ? baseById
          : null;
  // One of them sent as deleted and here again is made from the copy before that: noted until this
  // round's own write, as the base is without it from then on, and the round may stop right there.
  const wasBefore: Lists = { ...(sentBefore === baseById && stage?.was) };
  if (stage && sentBefore && sentBefore !== baseById)
    for (const [id, each] of Object.entries(stage.sent)) {
      const was = baseById.get(id);
      if (!each && was && localById.has(id)) wasBefore[id] = was;
    }
  const olderCopies = Object.keys(wasBefore).length > 0;
  const landedBefore = async (by: Map<string, Named>): Promise<void> => {
    if (stage && olderCopies && by !== baseById) {
      state.stage = { ...stage, was: wasBefore };
      await saveState();
    }
    await rebase(by);
  };
  /** Notes how far the round is (saved by the caller); nothing while all is as in the base. */
  const reached = (up: boolean, here: Lists = {}): void => {
    const sent = differing(baseById, sentById);
    state.stage =
      Object.keys(sent).length + Object.keys(here).length > 0
        ? { base: baseHash(), sent, up, here }
        : null;
  };

  // 2. Up, merged with the provider's.
  const written = await writeSafely(
    store,
    fileId,
    before,
    ours,
    spaceMerge3(codec, context, options.member, state.old),
    {
      journal: {
        read: () => Promise.resolve(state.pending),
        write: (pending) => {
          state.pending = pending;
          if (pending === null) state.old.clear();
          reached(pending === null);
          return saveState();
        },
      },
      restore: async (from, own, theirs, past) => {
        try {
          const restored = await withDeletedLists(from, own, theirs, past, codec);
          state.refused = 0;
          return restored;
        } catch (error) {
          if (!(error instanceof SpaceStoreError) || error.problem !== 'other') throw error;
          // Refused again and again: the list comes back as it is here, and the space goes on.
          state.refused = state.refused + 1 < REFUSED_ROUNDS ? state.refused + 1 : 0;
          await saveState();
          if (state.refused > 0) throw error;
          return theirs;
        }
      },
      // A replaced copy that is no space file at all has nothing to give back.
      unreadable: (error) => error instanceof ZipError || error instanceof SpaceArchiveError,
      ...(sentBefore && {
        sent: {
          content: baseOf(sentBefore),
          ...(olderCopies && { older: baseOf(withLists(baseById, wasBefore)) }),
          landed: () => landedBefore(sentBefore),
        },
      }),
    },
  );
  const merged = readSpaceArchive(written.content, codec);
  const mergedById = new Map<string, Named>();
  for (const [name, text] of merged.lists) mergedById.set(listIdOf(name, text), { name, text });
  // Before anything here changes: what was sent is up, and what is about to be written.
  const landing = differing(sentById, mergedById);
  if (Object.keys(landing).length > 0 || state.pending !== null) {
    reached(true, landing);
    // Your fields on every task: one on its way to another list is in no file here for a moment.
    // (A file that holds the task goes before this, so a pin cleared there stays cleared.)
    state.carried = new Map(mine);
    await saveState();
  }

  // 3. Back to the local files, by ID.
  const report = {
    written: [] as string[],
    created: [] as string[],
    renamed: [] as [string, string][],
    trashed: [] as string[],
    detached: [] as string[],
    trashedTasks: [] as [string, string][],
    skipped: [] as string[],
  };
  const skipped = new Set<string>();
  const skip = (id: string, name: string): void => {
    skipped.add(id);
    if (!report.skipped.includes(name)) report.skipped.push(name);
  };
  const failed: unknown[] = [];
  /**
   * Puts one list in place. One that can't be written now (held by another program) waits for the
   * next round and never stops the lists after it; the round says so once it is done.
   */
  const place = async (id: string, name: string, put: () => Promise<void>): Promise<void> => {
    try {
      await put();
    } catch (error) {
      failed.push(error);
      skip(id, name);
    }
  };
  /** Which list holds each file name now (by Windows' key) and where each list is. */
  const holder = new Map<string, string>();
  const where = new Map<string, string>();
  for (const [id, here] of localById) {
    holder.set(nameKey(here.name), id);
    where.set(id, here.name);
  }
  const heldByOther = (name: string, id: string): boolean => {
    const owner = holder.get(nameKey(name));
    return owner !== undefined && owner !== id;
  };
  // Lists changed during the round are left alone, whatever the merge did to them.
  for (const [id, here] of localById)
    if (await local.changedSince(here.name, here.text)) skip(id, here.name);
  // Lists another member took out of the space (D-190 Q15): kept here, detached, even when changed
  // during the round (only the bookkeeping changes; the file keeps its name, still held).
  const unshared = readSpaceRemoved(merged.meta.get('removed.json'));
  const detached = new Set<string>();
  for (const [id, here] of localById) {
    const removal = unshared.get(id);
    if (mergedById.has(id) || !removal || !local.detach) continue;
    await local.detach(here.name, id, removal);
    detached.add(id);
    report.detached.push(here.name);
  }
  // Lists the merge dropped: to Trash.
  for (const [id, here] of localById) {
    if (mergedById.has(id) || skipped.has(id) || detached.has(id)) continue;
    await place(id, here.name, async () => {
      await local.trash(here.name);
      holder.delete(nameKey(here.name));
      where.delete(id);
      report.trashed.push(here.name);
    });
  }
  // Renames, never onto a name another list holds.
  const pending = [...mergedById]
    .filter(([id, target]) => where.has(id) && !skipped.has(id) && where.get(id) !== target.name)
    .map(([id, target]) => ({ id, to: target.name }));
  const move = async (id: string, to: string): Promise<boolean> => {
    const from = where.get(id);
    if (from === undefined) return false;
    try {
      await local.rename(from, to);
    } catch {
      return false;
    }
    holder.delete(nameKey(from));
    holder.set(nameKey(to), id);
    where.set(id, to);
    return true;
  };
  /** Whether following the holders from this rename comes back to it (a cycle, not a chain). */
  const inCycle = (start: { id: string; to: string }): boolean => {
    const seen = new Set<string>();
    let at: { id: string; to: string } | undefined = start;
    while (at) {
      const owner = holder.get(nameKey(at.to));
      if (owner === undefined || owner === at.id) return false;
      if (owner === start.id) return true;
      if (seen.has(owner)) return false;
      seen.add(owner);
      at = pending.find((p) => p.id === owner);
    }
    return false;
  };
  while (pending.length > 0) {
    const free = pending.findIndex((p) => !heldByOther(p.to, p.id));
    if (free >= 0) {
      const [p] = pending.splice(free, 1);
      if (!p) break;
      const from = where.get(p.id) ?? '';
      if (await move(p.id, p.to)) report.renamed.push([from, p.to]);
      else skip(p.id, from);
      continue;
    }
    const cycle = pending.find(inCycle);
    if (cycle) {
      // A swap: one list aside under a temporary name made from its own (checked) name.
      const aside = holder.get(nameKey(cycle.to)) ?? '';
      const from = where.get(aside) ?? '';
      const temporary = `${MOVING_PREFIX}${from}`.slice(0, 200);
      if (!state.moving) {
        state.moving = true;
        await saveState();
      }
      if (heldByOther(temporary, aside) || !(await move(aside, temporary))) {
        skip(aside, from);
        pending.splice(
          pending.findIndex((p) => p.id === aside),
          1,
        );
      }
      continue;
    }
    // A chain ending at a list left alone: it waits for the next round.
    for (const p of pending.splice(0)) skip(p.id, where.get(p.id) ?? p.to);
  }
  // Who created and changed what (`items.json`), before the lists: a task arriving then already has
  // its times, so its arrival isn't taken for a change here. Merged per entry by time, so it is
  // put in place even when the bookkeeping changed here meanwhile (nothing of it is lost).
  const mergedItems = merged.meta.get('items.json');
  if (mergedItems !== undefined) await local.writeMeta('items.json', mergedItems);
  // Changed lists written, new ones created (never over a file), tasks others deleted to Trash.
  const mergedTasks = new Set<string>();
  for (const target of mergedById.values())
    for (const { task } of allTasks(parseDocument(target.text))) mergedTasks.add(task.key);
  const placed = new Set<string>();
  for (const [id, target] of mergedById) {
    if (skipped.has(id)) continue;
    const text = serializeDocument(applyPersonal(parseDocument(target.text), mine));
    const here = localById.get(id);
    if (here) {
      if (where.get(id) !== target.name) continue;
      // Changed meanwhile (an editor's save during the renames): left for the next round.
      if (await local.changedSince(target.name, here.text)) {
        skip(id, target.name);
        continue;
      }
      await place(id, target.name, async () => {
        const document = parseDocument(here.text);
        const gone = new Set(
          [...allTasks(document)]
            .map(({ task }) => task.key)
            .filter((key) => !isProvisionalKey(key) && !mergedTasks.has(key)),
        );
        for (const { task, parent } of allTasks(document)) {
          // A deleted parent takes its subtasks with it (in Trash once).
          if (!gone.has(task.key) || (parent && gone.has(parent.key))) continue;
          const block = taskBlock(document, task.key);
          if (block === null) continue;
          await local.trashTask(target.name, block);
          report.trashedTasks.push([target.name, task.key]);
        }
        if (here.text === text) return;
        const wrote = await local.write(target.name, text).catch(async (error: unknown) => {
          // It may be in place all the same.
          if (await local.changedSince(target.name, text)) throw error;
          return true;
        });
        if (wrote) report.written.push(target.name);
        else skip(id, target.name);
      });
      if (skipped.has(id)) continue;
    } else if (holder.has(nameKey(target.name))) {
      skip(id, target.name);
      continue;
    } else {
      try {
        await local.create(target.name, text);
        holder.set(nameKey(target.name), id);
        report.created.push(target.name);
      } catch {
        skip(id, target.name);
        continue;
      }
    }
    for (const { task } of allTasks(parseDocument(target.text))) placed.add(task.key);
  }
  // The bookkeeping, as merged, unless changed here during the round.
  const metaNow = await local.meta();
  const metaKept = new Set<SpaceMetaName>();
  for (const [name, shared] of merged.meta) {
    if (name === 'items.json') continue;
    if (metaNow.get(name) !== metaBefore.get(name)) {
      metaKept.add(name);
      continue;
    }
    const text = name === 'groups.json' ? inOwnOrder(metaNow.get(name), shared) : shared;
    if (metaNow.get(name) !== text) await local.writeMeta(name, text);
  }

  // 4. The next base, per list ID; your fields still to place carried.
  const next = [...mergedById].filter(([id]) => !skipped.has(id)).map(([, target]) => target);
  for (const id of skipped) {
    if (detached.has(id)) continue;
    const text = sharedById.get(id);
    const name = upNames.get(id);
    // One that came back here during the round: made from the base before it.
    const was = baseById.get(id);
    if (text !== undefined && name !== undefined) next.push({ name, text });
    else if (was) next.push(was);
  }
  const baseLists = listsOf(next);
  const baseMeta = new Map(merged.meta);
  for (const name of metaKept) {
    const kept = metaBefore.get(name);
    if (kept !== undefined) baseMeta.set(name, kept);
  }
  await base.write(writeSpaceArchive({ lists: baseLists, meta: baseMeta }, codec));
  state.stage = null;
  const kept = new Set<string>();
  for (const id of skipped) {
    const here = localById.get(id);
    if (here) for (const { task } of allTasks(parseDocument(here.text))) kept.add(task.key);
  }
  state.carried = new Map();
  for (const [task, fields] of mine)
    if (mergedTasks.has(task) && !placed.has(task) && !kept.has(task))
      state.carried.set(task, fields);
  state.moving = [...where.values()].some((name) => name.startsWith(MOVING_PREFIX));
  await saveState();
  if (failed.length > 0) throw failed[0];
  const beside = JSON.stringify({
    fields: [...mine]
      .map(([task, fields]) => [
        task,
        fields.reminder?.raw?.value ?? '',
        fields.muted?.raw?.value ?? '',
        fields.pinned?.raw?.value ?? '',
      ])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    // As this side holds them after the round: an attachment another member just linked counts.
    files: [
      ...new Set([...mergedById.values()].flatMap((list) => attachmentNames(list.text))),
    ].sort(),
  });
  return { uploaded: written.wrote, ...report, beside };
}
