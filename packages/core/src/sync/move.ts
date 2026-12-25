/**
 * Your own lists from one place to another, Google Drive or OneDrive (SYNC-01, D-197): one device
 * moves them (`movePlace`), the others follow (`followMove`).
 *
 * Moving copies the whole folder, file by file: a device that syncs only chosen lists doesn't have
 * the others. The old place is marked only once every copy was checked; until then nothing has
 * changed. From the mark on, every device pauses there. What another one wrote in that moment is
 * copied after it; what it wrote later still is its own to bring (`followMove`: its merge base then
 * goes back to what was copied, or its own edit would read as deleted in the new place).
 *
 * Every step can be done again: `state.moving` says what was copied, and a stop at any point goes on
 * from there.
 */
import { sha256 } from '../spaces/sha256.js';
import {
  readMoved,
  SYNC_VERSION,
  type CompatFile,
  type MovePlace,
  type Moved,
  type SyncApp,
} from './compat.js';
import { DriveError, type BaseStore, type Drive, type RemoteFile } from './drive.js';
import { JUST_MOVED, type Moving, type SyncedItem, type SyncState } from './state.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

const COMPAT = 'compat.json';
const MOVES = 'moved.json';
const REMOVED = 'removed.json';
/** A copy another device began and left: after this long, any device may start it over. */
export const LEFT_AFTER_MS = 60 * 60_000;
/** Moves remembered in a place, for devices that were away meanwhile. */
const MOVES_MAX = 12;
const TRIES = 5;

/** What was copied of a list: its revision in the old place, and its content's hash. */
interface CopiedList {
  /** The file it was copied from. */
  readonly was: string;
  readonly revision: string;
  readonly hash: string;
  /** Its file in the new place. */
  readonly file: string;
}

/** One move, as the new place remembers it: devices still at the old one go by it. */
interface Move {
  /** The old folder's ID. */
  readonly from: string;
  readonly at: number;
  readonly device: string;
  readonly lists: Readonly<Record<string, CopiedList>>;
  /** The groups there were. */
  readonly groups: readonly string[];
}

export type MoveProblem =
  /** Cancelled: everything is as it was. */
  | 'cancelled'
  /** Another device is copying lists there right now. */
  | 'busy'
  /** Your lists were moved by another device meanwhile. */
  | 'moved'
  /** They aren't in this account (following). */
  | 'not-there'
  /** What is there needs a newer Flint. */
  | 'update'
  /** This device has changes that must be synced or written first: again in a moment. */
  | 'unsettled'
  /** A copy doesn't match, again and again. */
  | 'mismatch';

export class MoveError extends Error {
  readonly problem: MoveProblem;
  constructor(problem: MoveProblem, message: string = problem) {
    super(message);
    this.name = 'MoveError';
    this.problem = problem;
  }
}

/** Which of the two places a request to it failed in. */
export type Side = 'from' | 'to';
const sides = new WeakMap<Error, Side>();
export const sideOf = (error: unknown): Side | null =>
  error instanceof Error ? (sides.get(error) ?? null) : null;

function told(drive: Drive, side: Side): Drive {
  return new Proxy(drive, {
    get(of, key) {
      const value: unknown = Reflect.get(of, key, of);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]): Promise<unknown> => {
        try {
          return await (Reflect.apply(value, of, args) as Promise<unknown>);
        } catch (error) {
          if (error instanceof Error) sides.set(error, side);
          throw error;
        }
      };
    },
  });
}

function json<T>(content: Uint8Array | null): T | null {
  if (!content) return null;
  try {
    const value = JSON.parse(decodeUtf8(content)) as T | null;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

const print = (value: object): Uint8Array => encodeUtf8(JSON.stringify(value, null, 2));

/** Where the last of them is; -1: nowhere. */
function lastIndex<T>(list: readonly T[], is: (each: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index--) if (is(list[index] as T)) return index;
  return -1;
}

const isGone = (error: unknown): boolean =>
  error instanceof DriveError && error.problem === 'other' && /\b404\b/.test(error.message);

/** A place's bookkeeping file, found in its listing. */
const metaOf = (files: readonly RemoteFile[], name: string): RemoteFile | undefined =>
  files.find((file) => file.kind === 'meta' && file.flintId === name);

async function readMeta<T>(
  drive: Drive,
  files: readonly RemoteFile[],
  name: string,
): Promise<T | null> {
  const file = metaOf(files, name);
  return file ? json<T>(await drive.read(file)) : null;
}

interface Place {
  readonly drive: Drive;
  /** The place's folder; null until it was found or made. */
  folder: string | null;
}

/**
 * Changes a place's bookkeeping file by what it says now, again when another device writes it at
 * that moment. `change` answers null to leave it.
 */
async function rewrite<T extends object>(
  { drive, folder }: Place,
  name: string,
  device: string,
  change: (value: T | null) => object | null,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const file = metaOf(await drive.list(folder ?? ''), name);
    const next = change(file ? json<T>(await drive.read(file)) : null);
    if (next === null) return;
    try {
      if (file) await drive.update(file, print(next), { device, expect: file.revision });
      else await drive.create(folder ?? '', 'meta', name, name, print(next), device);
      return;
    } catch (error) {
      if (!(error instanceof DriveError) || error.problem !== 'changed' || attempt >= TRIES)
        throw error;
    }
  }
}

export interface MoveOptions {
  /** Where they are, and where they go. */
  readonly from: Drive;
  readonly to: Drive;
  readonly place: MovePlace;
  /** This device's sync state (at the old place); `moving` in it is kept up to date. */
  readonly state: SyncState;
  readonly save: () => Promise<void>;
  readonly bases: BaseStore;
  /** A list's text on this device. */
  readonly read: (listId: string) => Promise<string | null>;
  readonly device: string;
  readonly app: SyncApp;
  readonly now: () => number;
  /** The new place's folder: `Flint`, or `Flint (development)`. */
  readonly folderName: string;
  /** Syncs this device with the old place, all of it: true once nothing is left to do there. */
  readonly settled: () => Promise<boolean>;
  readonly progress?: (done: number, total: number) => void;
  /** Whether it was cancelled (asked for until the old place is marked). */
  readonly cancelled?: () => boolean;
}

/**
 * Moves your own lists. Answers this device's state at the new place, to be used from then on. A
 * `DriveError` (`sideOf` says whose) or a `MoveError` leaves everything as it was, until the old
 * place is marked; after that the same call goes on where it stopped (`state.moving.marked`).
 */
export async function movePlace(options: MoveOptions): Promise<SyncState> {
  const { state, save, device, place } = options;
  const from: Place = { drive: told(options.from, 'from'), folder: state.folderId };
  const to: Place = { drive: told(options.to, 'to'), folder: null };
  if (from.folder === null) throw new MoveError('unsettled');
  if (state.moving && !samePlace(state.moving.to, place)) await undo(options, from, to);
  state.moving ??= { to: place, folderId: null, mine: null, copied: {}, marked: false };
  const { moving } = state;
  await save();

  const compatHere = await readMeta<CompatFile>(
    from.drive,
    await from.drive.list(from.folder),
    COMPAT,
  );
  const mark = readMoved(compatHere);
  if (!mark && !(await options.settled())) throw new MoveError('unsettled');

  to.folder = (await to.drive.folder(moving.folderId, options.folderName)).id;
  if (to.folder === from.folder) throw new MoveError('not-there', 'it is the same folder');
  if (mark) {
    // All of it was done already: by this device, that stopped before it went over (others may be
    // there by now), or by another one, that brought to an end what this one had begun.
    const done = moving.marked ? await latestMove(to, from.folder, mark.at) : null;
    if (done && mark.folder === to.folder && !(await compatOf(to))?.filling)
      return relocate(from, to, options, done);
    // Marked, and stopped before it was noted here; or another device's copying was left half-way,
    // and this one starts it over.
    if (mark.device !== device && !(await leftOver(to, mark, options))) {
      // (Marked by this device before, and finished by another: nothing here to undo.)
      moving.marked = false;
      await undo(options, from, to);
      throw new MoveError('moved');
    }
    moving.marked = true;
  }
  moving.folderId = to.folder;
  await save();
  await claim(to, options, moving);
  if (mark && mark.device !== device) await markMoved(from, to, options);

  const stop = (): boolean => !moving.marked && options.cancelled?.() === true;
  try {
    await copyAll(from, to, options, moving, stop);
    if (stop()) throw new MoveError('cancelled');
    if (!moving.marked) {
      await markMoved(from, to, options);
      moving.marked = true;
      await save();
    }
  } catch (error) {
    // Nothing is marked: what was copied goes, and all is as it was.
    if (!moving.marked && error instanceof MoveError) await undo(options, from, to);
    throw error;
  }
  // What others still wrote before they saw the mark. (Google has no conditional write: one of them
  // may have written over the mark in that moment.)
  for (let attempt = 1; ; attempt++) {
    await copyAll(from, to, options, moving, stop);
    const compat = await compatOf(from);
    const mark = readMoved(compat);
    if (mark?.device === device && mark.folder === to.folder) break;
    if (mark && mark.device !== device && attempt === 1) {
      // Two devices moved them at once, and the other one's mark is there: this one follows it.
      moving.marked = false;
      await undo(options, from, to);
      throw new MoveError('moved');
    }
    if (attempt >= TRIES) throw new MoveError('mismatch', 'the old place can’t be marked');
    await markMoved(from, to, options);
  }
  await finish(from, to, options, moving);
  return relocate(from, to, options, await latestMove(to, from.folder, 0));
}

function markMoved(from: Place, to: Place, options: MoveOptions): Promise<void> {
  const { device, app, now, place } = options;
  const moved: Moved = { ...place, folder: to.folder ?? '', at: now(), device };
  return rewrite<CompatFile>(from, COMPAT, device, (compat) => {
    const other = readMoved(compat);
    if (other && other.device !== device && !samePlace(other, place)) throw new MoveError('moved');
    return {
      devices: {},
      ...compat,
      flint: 1,
      sync: SYNC_VERSION,
      raisedBy: { device, app: app.name, version: app.version },
      moved,
    };
  });
}

const compatOf = async ({ drive, folder }: Place): Promise<CompatFile | null> =>
  readMeta<CompatFile>(drive, await drive.list(folder ?? ''), COMPAT);

export const samePlace = (one: MovePlace, other: MovePlace): boolean =>
  one.provider === other.provider &&
  one.account.trim().toLowerCase() === other.account.trim().toLowerCase();

/** Whether the copying a mark tells of was begun by a device that is gone since. */
async function leftOver(to: Place, mark: Moved, options: MoveOptions): Promise<boolean> {
  if (!samePlace(mark, options.place)) return false;
  const folder = await to.drive.folder(null, options.folderName);
  const compat = await readMeta<CompatFile>(to.drive, await to.drive.list(folder.id), COMPAT);
  const filling = compat?.filling;
  return !compat || (!!filling && options.now() - filling.at > LEFT_AFTER_MS);
}

/**
 * Looks at the new place and, when nobody uses it (new, left before, or a copy begun and not
 * finished), claims it: whoever looks there waits. What a place left before still has goes to its
 * trash: it is out of date, and would come back as if it were new (D-197 Q2).
 */
async function claim(to: Place, { device, now }: MoveOptions, moving: Moving): Promise<void> {
  const folder = to.folder ?? '';
  let files = await to.drive.list(folder);
  const compat = await readMeta<CompatFile>(to.drive, files, COMPAT);
  if (compat && Number(compat.sync) > SYNC_VERSION) throw new MoveError('update');
  const filling = compat?.filling;
  if (filling && filling.device !== device && now() - filling.at <= LEFT_AFTER_MS)
    throw new MoveError('busy', filling.device);
  if (moving.mine === null) {
    const used =
      compat !== null &&
      !filling &&
      readMoved(compat) === null &&
      files.some((file) => file.kind === 'list');
    moving.mine = !used;
  }
  if (!moving.mine) return;
  await rewrite<CompatFile>(to, COMPAT, device, (known) => ({
    flint: 1,
    sync: SYNC_VERSION,
    devices: known?.devices ?? {},
    // (What it was marked with is kept, for a move that is cancelled.)
    filling: { device, at: now(), was: known?.filling?.was ?? readMoved(known) },
  }));
  files = await to.drive.list(folder);
  const ours = new Set(Object.values(moving.copied).map((each) => each.to));
  for (const file of files)
    if (!ours.has(file.id) && !(file.kind === 'meta' && file.flintId === COMPAT))
      await to.drive.trash(file);
}

const isText = (file: Pick<RemoteFile, 'kind'>): boolean => file.kind !== 'attachment';

/** Copies what isn't there yet, or is another by now; every copy is looked at once. */
async function copyAll(
  from: Place,
  to: Place,
  { device, save, progress }: MoveOptions,
  moving: Moving,
  stop: () => boolean,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const files = (await from.drive.list(from.folder ?? '')).filter(
      // In a place that is in use, only what it lacks: the rest is merged by each device's sync.
      (file) =>
        file.kind !== 'meta' || (moving.mine === true && ![COMPAT, MOVES].includes(file.flintId)),
    );
    const there = await to.drive.list(to.folder ?? '');
    const byId = new Map(there.map((file) => [file.id, file]));
    const taken = new Set(there.map((file) => `${file.kind} ${file.flintId}`));
    // The newest file per list, as sync takes it (two only come from a race).
    const newest = new Map<string, RemoteFile>();
    for (const file of files) {
      const key = `${file.kind} ${file.flintId}`;
      const known = newest.get(key);
      if (!known || file.modifiedTime > known.modifiedTime) newest.set(key, file);
    }
    const wanted = new Set([...newest.values()].map((file) => file.id));
    for (const [id, copy] of Object.entries(moving.copied)) {
      if (wanted.has(id) && byId.has(copy.to)) continue;
      // Deleted at the old place meanwhile (or its copy by hand).
      const file = byId.get(copy.to);
      if (file) await to.drive.trash(file);
      delete moving.copied[id];
      taken.delete(`${copy.kind} ${copy.flintId}`);
    }
    let done = 0;
    let copies = 0;
    for (const file of newest.values()) {
      if (stop()) throw new MoveError('cancelled');
      const known = moving.copied[file.id];
      const copy = known && byId.get(known.to);
      if (known && copy && known.revision === file.revision) {
        // Written there since by nobody but this move.
        if (copy.name !== file.name && known.name !== file.name) {
          await to.drive.update(copy, null, { name: file.name, device });
          moving.copied[file.id] = { ...known, name: file.name };
        }
      } else if (known || !taken.has(`${file.kind} ${file.flintId}`)) {
        const content = await from.drive.read(file);
        const written = copy
          ? await to.drive.update(copy, content, { device, name: file.name })
          : await to.drive.create(
              to.folder ?? '',
              file.kind,
              file.name,
              file.flintId,
              content,
              device,
            );
        copies++;
        // It arrived: a text is read back, anything else has its size.
        const arrived = isText(file)
          ? sha256(await to.drive.read(written)) === sha256(content)
          : written.size === content.length;
        if (!arrived) {
          await to.drive.trash(written);
          delete moving.copied[file.id];
          if (attempt >= TRIES) throw new MoveError('mismatch', file.name);
          continue;
        }
        moving.copied[file.id] = {
          kind: file.kind,
          flintId: file.flintId,
          name: file.name,
          revision: file.revision,
          hash: isText(file) ? sha256(content) : null,
          to: written.id,
        };
      }
      await save();
      progress?.(++done, newest.size);
    }
    // Once more, as long as something was copied: the old place may have changed meanwhile, and a
    // copy is only counted when the place lists it.
    if (copies === 0) return;
    if (attempt > TRIES * 4) return;
  }
}

/** The new place is whole: it remembers the move, and is open to every device. */
async function finish(
  from: Place,
  to: Place,
  { device, now }: MoveOptions,
  moving: Moving,
): Promise<void> {
  const folder = from.folder ?? '';
  const files = await from.drive.list(folder);
  const before = (await readMeta<{ moves?: Move[] }>(from.drive, files, MOVES))?.moves;
  const groups = (await readMeta<{ groups?: { id?: unknown }[] }>(from.drive, files, 'groups.json'))
    ?.groups;
  const move: Move = {
    from: folder,
    at: now(),
    device,
    lists: Object.fromEntries(
      Object.entries(moving.copied)
        .filter(([, each]) => each.kind === 'list')
        .map(([was, { flintId, revision, hash, to: file }]) => [
          flintId,
          { was, revision, hash: hash ?? '', file },
        ]),
    ),
    // (In a place in use each device brings its groups itself, as new ones.)
    groups: moving.mine && Array.isArray(groups) ? groups.map((group) => String(group.id)) : [],
  };
  await rewrite<{ moves?: Move[] }>(to, MOVES, device, (value) => ({
    flint: 1,
    moves: [
      ...(Array.isArray(value?.moves) ? value.moves : []),
      ...(Array.isArray(before) ? before : []),
      move,
    ]
      .filter((each, index, all) => lastIndex(all, (other) => other.from === each.from) === index)
      .slice(-MOVES_MAX),
  }));
  if (!moving.mine) {
    // Lists deleted before the move, for a device that hasn't seen that yet.
    const removed = (await readMeta<RemovedFile>(from.drive, files, REMOVED))?.removed;
    const there = new Set((await to.drive.list(to.folder ?? '')).map((file) => file.flintId));
    const gone = Object.entries(removed ?? {}).filter(([id]) => !there.has(id));
    if (gone.length > 0)
      await rewrite<RemovedFile>(to, REMOVED, device, (value) => ({
        flint: 1,
        ...value,
        removed: { ...Object.fromEntries(gone), ...value?.removed },
      }));
    return;
  }
  await rewrite<CompatFile>(to, COMPAT, device, () => ({ flint: 1, sync: 1, devices: {} }));
}

interface RemovedFile {
  readonly removed?: Record<string, { readonly how?: string; readonly file?: string }>;
}

/** The last move from that folder, not one from before `since`. */
async function latestMove(to: Place, from: string, since: number): Promise<Move | null> {
  const files = await to.drive.list(to.folder ?? '');
  const moves = (await readMeta<{ moves?: Move[] }>(to.drive, files, MOVES))?.moves;
  const all = Array.isArray(moves) ? moves : [];
  const last = all[lastIndex(all, (each) => each.from === from)];
  return last && last.at >= since ? last : null;
}

/** Nothing was marked: what was copied goes to the trash, and the new place is as it was. */
async function undo(options: MoveOptions, from: Place, to: Place): Promise<void> {
  const { state, save, device } = options;
  const { moving } = state;
  if (!moving) return;
  // The mark may have landed, though its answer never came.
  const mark = moving.marked ? null : readMoved(await compatOf(from));
  if (mark?.device === device && mark.folder === moving.folderId) {
    moving.marked = true;
    await save();
  }
  if (moving.marked) throw new MoveError('moved');
  if (moving.folderId !== null) {
    to.folder = moving.folderId;
    const files = await to.drive.list(moving.folderId);
    const ours = new Set(Object.values(moving.copied).map((each) => each.to));
    for (const file of files) if (ours.has(file.id)) await to.drive.trash(file);
    const compat = metaOf(files, COMPAT);
    const filling = (await readMeta<CompatFile>(to.drive, files, COMPAT))?.filling;
    if (compat && filling?.device === device) {
      const { was } = filling;
      if (was)
        await rewrite<CompatFile>(to, COMPAT, device, (known) => {
          return { flint: 1, sync: SYNC_VERSION, devices: known?.devices ?? {}, moved: was };
        });
      else await to.drive.trash(compat);
    }
  }
  state.moving = null;
  await save();
}

/** Gives a move up that didn't get as far as the mark (cancelled while Flint was closed). */
export async function cancelMove(options: MoveOptions): Promise<void> {
  await undo(
    options,
    { drive: told(options.from, 'from'), folder: options.state.folderId },
    { drive: told(options.to, 'to'), folder: null },
  );
}

export interface FollowOptions extends Omit<
  MoveOptions,
  'place' | 'app' | 'settled' | 'progress' | 'cancelled' | 'save'
> {
  /** Brings what this device's last writes replaced at the old place into its own lists. */
  readonly gathered: () => Promise<boolean>;
}

/**
 * This device goes along with a move another one made: its state at the new place, to be used from
 * then on. `not-there`: your lists aren't in this account; `busy`: they aren't all there yet.
 */
export async function followMove(options: FollowOptions): Promise<SyncState> {
  const { state } = options;
  const from: Place = { drive: told(options.from, 'from'), folder: state.folderId };
  const to: Place = { drive: told(options.to, 'to'), folder: null };
  if (from.folder === null) throw new MoveError('unsettled');
  const mark = readMoved(await compatOf(from));
  if (!mark) throw new MoveError('unsettled', 'the lists are where they were');
  to.folder = (await to.drive.folder(null, options.folderName)).id;
  if (to.folder !== mark.folder) throw new MoveError('not-there');
  const compat = await compatOf(to);
  if (compat && Number(compat.sync) > SYNC_VERSION) throw new MoveError('update');
  const move = await latestMove(to, from.folder, mark.at);
  if (!move || compat?.filling) throw new MoveError('busy', mark.device);
  if (!(await options.gathered())) throw new MoveError('unsettled');
  return relocate(from, to, options, move);
}

/**
 * This device's state, at the new place. A list copied there keeps its merge base, so that what
 * changed here and there since is merged as ever; the next sync finds out which. Two cases differ:
 * a list that wasn't copied (made here too late, or in use there before) is met for the first time;
 * and one this device wrote after it was copied gets what was copied as its base.
 */
async function relocate(
  from: Place,
  to: Place,
  {
    state,
    bases,
    device,
    read,
  }: Pick<MoveOptions, 'state' | 'bases' | 'device'> & {
    readonly read: (listId: string) => Promise<string | null>;
  },
  move: Move | null,
): Promise<SyncState> {
  if (!move) throw new MoveError('not-there');
  const files = await to.drive.list(to.folder ?? '');
  const removed = (await readMeta<RemovedFile>(to.drive, files, REMOVED))?.removed ?? {};
  const items: Record<string, SyncedItem> = {};
  for (const [id, item] of Object.entries(state.items)) {
    const copied = move.lists[id];
    const base = await bases.get(id);
    if (!copied) {
      const record = removed[id];
      // Made here too late to be copied, or in use there before: met for the first time.
      if (!record || files.some((file) => file.kind === 'list' && file.flintId === id)) continue;
      // Gone before the move, which this device hasn't seen: its next sync says so.
      items[id] = item;
      const mine = await read(id);
      if (record.how !== 'deleted' || base === null || mine === null || mine === base) continue;
      // Deleted there and edited here: it goes back up with what it last said, as in one place.
      const text = await lastText(from, [record.file, item.fileId], id);
      if (text === null) continue;
      const file = await to.drive.create(to.folder ?? '', 'list', item.name, id, text, device);
      items[id] = { ...item, fileId: file.id, revision: JUST_MOVED };
      continue;
    }
    if (base === null) continue;
    if (sha256(encodeUtf8(base)) !== copied.hash) {
      const text = await copiedText(from, to, id, item, base, copied);
      if (text === undefined) continue;
      if (text !== null) await bases.set(id, text);
    }
    items[id] = { ...item, fileId: copied.file, revision: JUST_MOVED };
  }
  return {
    ...state,
    folderId: to.folder,
    folderPath: (await to.drive.folder(to.folder, '')).path,
    items,
    attachments: {},
    // (A group made here too late isn't in what was copied: it is new there, not deleted.)
    groups: state.groups.filter((group) => move.groups.includes(group.id)),
    writes: {},
    replaced: {},
    landing: [],
    moving: null,
  };
}

/** What a list deleted at the old place last said, from its trash; null when it is gone for good. */
async function lastText(
  { drive }: Place,
  files: readonly (string | undefined)[],
  flintId: string,
): Promise<Uint8Array | null> {
  for (const id of new Set(files)) {
    if (id === undefined) continue;
    try {
      // (OneDrive's can't be read there: out of the trash, and back into it.)
      const file = await drive.restore?.({ id, kind: 'list', flintId });
      if (drive.restore && !file) continue;
      const text = await drive.read({ id });
      if (file) await drive.trash(file);
      return text;
    } catch (error) {
      if (!isGone(error)) throw error;
    }
  }
  return null;
}

/**
 * For a list whose base here isn't what was copied: null when this device was behind (its base is
 * from before the copy, and right); else the copied text, its base from now on. `undefined`: that
 * can't be told, or the text is gone.
 */
async function copiedText(
  from: Place,
  to: Place,
  id: string,
  item: SyncedItem,
  base: string,
  copied: CopiedList,
): Promise<string | null | undefined> {
  // Not synced at the old place yet: its base is older than all there.
  if (item.revision === JUST_MOVED) return null;
  const file = (fileId: string): RemoteFile => ({
    id: fileId,
    name: item.name,
    kind: 'list',
    flintId: id,
    revision: '',
    size: 0,
    modifiedTime: 0,
    device: null,
  });
  try {
    if (item.fileId !== copied.was) {
      // Another file than the one that was copied. Gone by now: it is from an earlier time your
      // lists were at the old place, and so is the base. There still: made after the copy.
      const there = await from.drive.list(from.folder ?? '');
      if (!there.some((each) => each.id === item.fileId)) return null;
    }
    const old = file(item.fileId);
    const versions = await from.drive.versions(old);
    const at = lastIndex(versions, (each) => each.revision === copied.revision);
    let mine = lastIndex(versions, (each) => each.revision === item.revision);
    // The last write here wasn't found yet when it was last looked for: it may be by now.
    const hash = sha256(encodeUtf8(base));
    for (let index = versions.length - 1; item.revision === '' && mine < 0 && index >= 0; index--)
      if (sha256(await from.drive.readVersion(old, versions[index]?.id ?? '')) === hash)
        mine = index;
    if (at >= 0 && mine >= 0 && mine < at) return null;
    if (at >= 0) {
      const content = await from.drive.readVersion(old, versions[at]?.id ?? '');
      if (sha256(content) === copied.hash) return decodeUtf8(content);
    }
  } catch (error) {
    if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
  }
  try {
    const now = file(copied.file);
    for (const { id: version } of await to.drive.versions(now)) {
      const content = await to.drive.readVersion(now, version);
      if (sha256(content) === copied.hash) return decodeUtf8(content);
    }
  } catch (error) {
    if (!isGone(error)) throw error;
  }
  return undefined;
}
