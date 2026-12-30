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
 * from there. A move has an ID, which its claim on the new place, its mark on the old one and the
 * new place's record of it share: nothing hangs on devices' clocks but how long a claim is respected.
 *
 * Where it can't be told whether a device is ahead of what was copied or behind it, both texts are
 * kept (a first meeting): a line twice at worst, never one taken for deleted.
 */
import { sha256 } from '../spaces/sha256.js';
import { atOnce } from './at-once.js';
import {
  LEFT_AFTER_MS,
  readMoved,
  SYNC_VERSION,
  type CompatFile,
  type MovePlace,
  type Moved,
  type SyncApp,
} from './compat.js';
import { isNewerFormat, parseDocument } from '../format/document.js';
import { conflictTime } from './conflict.js';
import {
  DriveError,
  metaOf,
  type AgentFlag,
  type LockFlag,
  type BaseStore,
  type Drive,
  type RemoteFile,
  type RemoteVersion,
} from './drive.js';
import { mergeLists } from './merge.js';
import { oneCompat } from './one-compat.js';
import { SIDE_BY_SIDE_MS } from './replaced.js';
import {
  JUST_MOVED,
  type Moving,
  type SyncedGroup,
  type SyncedItem,
  type SyncState,
  timed,
} from './state.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

const COMPAT = 'compat.json';
const MOVES = 'moved.json';
const REMOVED = 'removed.json';
/** How long a claim goes without being looked at again while files are copied, and renewed. */
const CLAIM_LOOK_MS = 60_000;
const CLAIM_RENEW_MS = 10 * 60_000;
/** Moves remembered in a place, for devices that were away meanwhile. */
const MOVES_MAX = 12;
const TRIES = 5;
/** D-199: files copied side by side; one above that size goes alone (it is in memory as a whole). */
const COPIES_AT_ONCE = 4;
const LARGE_FILE = 5 * 1024 * 1024;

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
  readonly id: string;
  /** The old folder's ID. */
  readonly from: string;
  readonly at: number;
  readonly device: string;
  readonly lists: Readonly<Record<string, CopiedList>>;
  /** Lists the new place had already, another text: their revision in the old one then. */
  readonly passed?: Readonly<Record<string, string>>;
  /**
   * Written at the old place after the copy, by devices that brought it along themselves since: their
   * revisions there, by list. Not late any more, should your lists go back.
   */
  readonly brought?: Readonly<Record<string, readonly string[]>>;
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
      // (`holds` asks nobody.)
      if (typeof value !== 'function' || key === 'holds') return value;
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
  /** This device. */
  readonly device: string;
  /** The place's folder; null until it was found or made. */
  folder: string | null;
}

/** A place's files, with one `compat.json` (D-199). */
const filesOf = async ({ drive, folder, device }: Place): Promise<RemoteFile[]> =>
  oneCompat(drive, await drive.list(folder ?? ''), device);

/**
 * Changes a place's bookkeeping file by what it says now, again when another device writes it at
 * that moment. `change` answers null to leave it.
 */
async function rewrite<T extends object>(
  place: Place,
  name: string,
  device: string,
  change: (value: T | null) => object | null,
): Promise<void> {
  const { drive, folder } = place;
  for (let attempt = 1; ; attempt++) {
    const file = metaOf(await filesOf(place), name);
    const content = file ? await drive.read(file) : null;
    // (Written over between the two: looked at again.)
    if (file && content && drive.holds?.(file, content) === false && attempt < TRIES) continue;
    const next = change(json<T>(content));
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
  /** Brings what this device's last writes at the old place replaced into its own lists. */
  readonly gathered: () => Promise<boolean>;
  readonly progress?: (done: number, total: number) => void;
  /** Whether it was cancelled (asked for until the old place is marked). */
  readonly cancelled?: () => boolean;
}

/** Times as the provider has them, whatever this device's clock says: other devices compare them. */
const byTheirClock = (options: MoveOptions): MoveOptions => ({
  ...options,
  now: () => options.now() - options.state.ahead,
  from: timed(options.from, options.state, options.now),
  to: timed(options.to, options.state, options.now),
});

/**
 * Moves your own lists. Answers this device's state at the new place, to be used from then on. A
 * `DriveError` (`sideOf` says whose) or a `MoveError` leaves everything as it was, until the old
 * place is marked; after that the same call goes on where it stopped (`state.moving.marked`).
 */
export async function movePlace(given: MoveOptions): Promise<SyncState> {
  const options = byTheirClock(given);
  const { state, save, place, now } = options;
  const from: Place = {
    drive: told(options.from, 'from'),
    device: options.device,
    folder: state.folderId,
  };
  const to: Place = { drive: told(options.to, 'to'), device: options.device, folder: null };
  if (from.folder === null) throw new MoveError('unsettled');
  if (state.moving && !samePlace(state.moving.to, place)) await undo(options, from, to);
  state.moving ??= {
    id: `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    to: place,
    folderId: null,
    mine: null,
    copied: {},
    marked: false,
  };
  const { moving } = state;
  await save();

  const mark = readMoved(await compatOf(from));
  if (!mark && !moving.marked && !(await options.settled())) throw new MoveError('unsettled');
  // (Moved there by another device: its folder, however it is called by now.)
  if (mark && samePlace(mark, place)) moving.folderId ??= mark.folder;
  to.folder = await folderOf(to, options, moving);
  if (to.folder === from.folder) throw new MoveError('not-there', 'it is the same folder');
  const gone = mark && (await onePlace(from, to, options.device));
  if (gone === mark?.id && mark) {
    // This place stays in use: the other one's lists come here.
    moving.marked = false;
    await undo(options, from, to);
    throw new MoveError('moved');
  }
  const compat = await compatOf(to);
  if (mark) {
    // All of it was done already: by this device, that stopped before it went over (others may be
    // there by now), or by another one, that brought to an end what this one had begun.
    const done = moving.marked ? await moveOf(to, mark.id) : null;
    if (done && mark.folder === to.folder && !compat?.filling)
      return arrive(from, to, options, done);
    // Marked, and stopped before it was noted here; or another device's move was left half-way, and
    // this one starts it over (or goes on with that).
    const ours = mark.id === moving.id || compat?.filling?.id === moving.id;
    if (!ours && !(await leftOver(to, mark, options, compat))) {
      moving.marked = false;
      await undo(options, from, to);
      throw new MoveError('moved');
    }
    moving.marked = true;
  } else if (moving.marked && compat?.filling?.id !== moving.id) {
    // It was finished by another device, and your lists came back since: nothing is left of it.
    // (Into a place in use only what it lacked was taken along. The other lists' texts from here may
    // never have got there: this device meets them anew, or what it has more would read as deleted.)
    // (Not known yet whether it was in use, when it was cut off that early: as if it was.)
    if (moving.mine !== true)
      for (const [id, item] of Object.entries(state.items))
        if (!moving.copied[item.fileId]) delete state.items[id];
    state.moving = null;
    await save();
    throw new MoveError('moved');
  }
  moving.folderId = to.folder;
  await save();
  const held: Held = { looked: now() };
  await claim(from, to, options, moving, held);
  if (mark && mark.id !== moving.id) await markMoved(from, to, options, moving, mark.id);

  const stop = (): boolean => !moving.marked && options.cancelled?.() === true;
  try {
    if (!moving.marked) {
      // Another device may have marked them while this one looked.
      if (readMoved(await compatOf(from))) throw new MoveError('moved');
    }
    // (In a place in use nothing is done before the mark: until then all is as it was.)
    if (moving.mine || moving.marked) await copyAll(from, to, options, moving, held, stop);
    if (stop()) throw new MoveError('cancelled');
    if (!moving.marked) {
      await stillHeld(from, to, options, moving, held, true);
      await markMoved(from, to, options, moving, null);
      moving.marked = true;
      await save();
      await noteMarked(to, options, moving);
    }
  } catch (error) {
    // Nothing is marked: what was copied goes, and all is as it was.
    if (!moving.marked && error instanceof MoveError) await undo(options, from, to);
    throw error;
  }
  // What others still wrote before they saw the mark. (Google has no conditional write: one of them
  // may have written over the mark in that moment.)
  for (let attempt = 1; ; attempt++) {
    await copyAll(from, to, options, moving, held, stop);
    if ((await onePlace(from, to, options.device)) === moving.id) {
      moving.marked = false;
      await undo(options, from, to);
      throw new MoveError('moved');
    }
    const now = readMoved(await compatOf(from));
    if (now?.id === moving.id) break;
    if (now) {
      // Two devices moved them at once, and the other one's mark is there: this one follows it.
      moving.marked = false;
      await undo(options, from, to);
      throw new MoveError('moved');
    }
    if (attempt >= TRIES) throw new MoveError('mismatch', 'the old place can’t be marked');
    await markMoved(from, to, options, moving, null);
  }
  await finish(from, to, options, moving);
  const move = await moveOf(to, moving.id);
  if (!move) throw new MoveError('busy');
  return arrive(from, to, options, move);
}

/** The new place's folder: the one known, or when that is gone and nothing hangs on it, another. */
async function folderOf(to: Place, options: MoveOptions, moving: Moving): Promise<string> {
  try {
    return (await to.drive.folder(moving.folderId, options.folderName)).id;
  } catch (error) {
    const gone = error instanceof DriveError && error.problem === 'folder-gone';
    if (!gone || moving.folderId === null) throw error;
    // Deleted there: what was copied went with it.
    moving.folderId = null;
    moving.copied = {};
    moving.mine = null;
    return (await to.drive.folder(null, options.folderName)).id;
  }
}

/** Marks the old place; `over`: the ID of another device's move that is brought to an end. */
function markMoved(
  from: Place,
  to: Place,
  { device, app, now, place }: MoveOptions,
  { id }: Moving,
  over: string | null,
): Promise<void> {
  const moved: Moved = { ...place, id, folder: to.folder ?? '', at: now(), device };
  return rewrite<CompatFile>(from, COMPAT, device, (compat) => {
    const other = readMoved(compat);
    // (Being filled again: another device's lists are on their way back here.)
    if (compat?.filling || (other && other.id !== id && other.id !== over))
      throw new MoveError('moved');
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

const compatOf = async (place: Place): Promise<CompatFile | null> =>
  readMeta<CompatFile>(place.drive, await filesOf(place), COMPAT);

export const samePlace = (one: MovePlace, other: MovePlace): boolean =>
  one.provider === other.provider &&
  one.account.trim().toLowerCase() === other.account.trim().toLowerCase();

/**
 * Whether the move a mark tells of was left half-way by a device that is gone since: the place knows
 * nothing of its end, and nothing was heard of it for an hour.
 */
async function leftOver(
  to: Place,
  mark: Moved,
  { place, now }: MoveOptions,
  compat: CompatFile | null,
): Promise<boolean> {
  if (!samePlace(mark, place) || (await moveOf(to, mark.id))) return false;
  return now() - Math.max(mark.at, compat?.filling?.at ?? 0) > LEFT_AFTER_MS;
}

/** When this device last saw that the new place is still its own to fill. */
interface Held {
  looked: number;
  /** A look under way: copies made side by side share it. */
  looking?: Promise<void> | null;
}

/** Whether any device may use a place as it is: neither left nor being filled. */
const isOpen = (compat: CompatFile | null): boolean =>
  compat !== null && !compat.filling && readMoved(compat) === null;

/**
 * Both places in use, and a device of each moved its lists to the other one at the same time: both
 * are marked, and every device would be sent back and forth. One mark goes; the ID of that one.
 */
async function onePlace(from: Place, to: Place, device: string): Promise<string | null> {
  const [here, there] = [readMoved(await compatOf(from)), readMoved(await compatOf(to))];
  if (!here || !there || here.folder !== to.folder || there.folder !== from.folder) return null;
  // A whole move may have gone by between the two looks: both only count together.
  if (readMoved(await compatOf(from))?.id !== here.id) return null;
  // The same one for every device that looks.
  const [place, mark] = here.id < there.id ? [to, there] : [from, here];
  await unmark(place, mark.id, device);
  return mark.id;
}

/** Takes the mark of a move away: the place is in use again. */
const unmark = (place: Place, id: string, device: string): Promise<void> =>
  rewrite<CompatFile>(place, COMPAT, device, (known) =>
    readMoved(known)?.id === id
      ? { ...known, flint: 1, sync: 1, moved: null, raisedBy: null }
      : null,
  );

/**
 * Looks at the new place and, when nobody uses it (new, left before, or a copy begun and not
 * finished), claims it: whoever looks there waits. What a place left before still has goes to its
 * trash: it is out of date, and would come back as if it were new (D-197 Q2). What was written there
 * too late to be taken along is brought to where your lists are first.
 */
async function claim(
  from: Place,
  to: Place,
  options: MoveOptions,
  moving: Moving,
  held: Held,
): Promise<void> {
  const { device, now } = options;
  const folder = to.folder ?? '';
  for (let attempt = 1; ; attempt++) {
    let files = await filesOf(to);
    const compat = await readMeta<CompatFile>(to.drive, files, COMPAT);
    if (compat && Number(compat.sync) > SYNC_VERSION) throw new MoveError('update');
    const filling = compat?.filling;
    if (filling && filling.id !== moving.id && now() - filling.at <= LEFT_AFTER_MS)
      throw new MoveError('busy', filling.device);
    // (Lists with no `compat.json` beside them: another device's first sync there was cut off.)
    // An open place is in use whatever the list says: it was read before, and a move may have ended
    // in between.
    const used = isOpen(compat) || (compat === null && files.some((file) => file.kind === 'list'));
    moving.mine = !used;
    if (used) return;
    const ours = new Set(Object.values(moving.copied).map((each) => each.to));
    const known = await movesIn(from);
    const left = known[lastIndex(known, (each) => each.from === folder)];
    const mark = readMoved(compat);
    if (mark?.folder === from.folder && !known.some((each) => each.id === mark.id)) {
      // Its lists were to come here, and that isn't finished: they may be there only. The device that
      // moves them goes on; left half-way, the mark goes, and the place is one in use.
      if (now() - mark.at <= LEFT_AFTER_MS) throw new MoveError('busy', mark.device);
      await unmark(to, mark.id, device);
      if (attempt >= TRIES) throw new MoveError('busy', mark.device);
      continue;
    }
    const late = files.filter((file) => !ours.has(file.id) && isLate(file, left, mark));
    let taken = false;
    let wanted: readonly string[] = [];
    await rewrite<CompatFile>(to, COMPAT, device, (known) => {
      // Another device came to use it, or claimed it, in between.
      taken =
        (known !== null && isOpen(known) && !isOpen(compat)) ||
        (!!known?.filling && known.filling.id !== moving.id && known.filling.id !== filling?.id);
      if (taken) return null;
      // Told once, when it is first claimed: what a move left here half-way isn't late, but old.
      wanted = known?.filling ? (known.filling.rescue ?? []) : late.map((file) => file.id);
      return {
        flint: 1,
        sync: SYNC_VERSION,
        devices: known?.devices ?? {},
        filling: {
          id: moving.id,
          device,
          at: now(),
          // What it was marked with is kept, for a move that is cancelled.
          was: known?.filling?.was ?? readMoved(known),
          rescue: wanted,
          marked: moving.marked,
        },
      };
    });
    if (taken) {
      if (attempt >= TRIES) throw new MoveError('busy');
      continue;
    }
    // Two claims at once on a place without conditional writes: the last one holds.
    await stillHeld(from, to, options, moving, held, true);
    files = await to.drive.list(folder);
    const theirs = files.filter(
      (file) => !ours.has(file.id) && !(file.kind === 'meta' && file.flintId === COMPAT),
    );
    // Each goes as soon as it is brought along: stopped here, the others still are.
    // (Looked at the claim before each: this PC may have slept, and another one finished it.)
    for (const file of theirs.filter((each) => wanted.includes(each.id))) {
      await stillHeld(from, to, options, moving, held);
      await rescue(from, to, options, file, left?.lists[file.flintId]);
      await stillHeld(from, to, options, moving, held);
      await to.drive.trash(file);
    }
    for (const file of theirs) {
      if (wanted.includes(file.id)) continue;
      await stillHeld(from, to, options, moving, held);
      await to.drive.trash(file);
    }
    return;
  }
}

/** Whether a file of a place your lists left was written there after they were taken along. */
function isLate(file: RemoteFile, left: Move | undefined, mark: Moved | null): boolean {
  if (file.kind === 'meta') return false;
  // Nothing tells what was copied: by the provider's clock, written since it was left.
  if (file.kind !== 'list' || !left) return mark !== null && file.modifiedTime >= mark.at;
  if (left.brought?.[file.flintId]?.includes(file.revision)) return false;
  const copied = left.lists[file.flintId];
  return copied
    ? copied.was !== file.id || copied.revision !== file.revision
    : left.passed?.[file.flintId] !== file.revision;
}

/** The other devices know: whoever looks at the new place sees that it is only finished now. */
async function noteMarked(to: Place, { device }: MoveOptions, { id, mine }: Moving): Promise<void> {
  if (!mine) return;
  await rewrite<CompatFile>(to, COMPAT, device, (known) =>
    known?.filling?.id === id && !known.filling.marked
      ? { ...known, filling: { ...known.filling, marked: true } }
      : null,
  );
}

/**
 * Whether the new place is still this move's to fill: looked at now and then while files are copied,
 * as another device takes over a move that seems to be left. Throws `busy` when it isn't.
 */
async function stillHeld(
  from: Place,
  to: Place,
  options: MoveOptions,
  moving: Moving,
  held: Held,
  now = false,
): Promise<void> {
  held.looking ??= lookAtHold(from, to, options, moving, held, now).finally(
    () => (held.looking = null),
  );
  await held.looking;
}

async function lookAtHold(
  from: Place,
  to: Place,
  { device, now }: MoveOptions,
  { id, mine, marked }: Moving,
  held: Held,
  always: boolean,
): Promise<void> {
  // (In a place in use nothing is done before the mark, and no claim is on it: the mark tells.)
  if (!mine && !marked) return;
  // (A clock set back counts as time gone by.)
  const since = Math.abs(now() - held.looked);
  if (!always && since < CLAIM_LOOK_MS) return;
  const old = (at: number): boolean => Math.abs(now() - at) >= CLAIM_RENEW_MS;
  if (!mine) {
    const mark = readMoved(await compatOf(from));
    // (None: another device's write went over it; it is set again after the copying.)
    if (mark && mark.id !== id) throw new MoveError('busy', mark.device);
    held.looked = now();
    if (!mark || !old(mark.at)) return;
    await rewrite<CompatFile>(from, COMPAT, device, (known) => {
      const moved = readMoved(known);
      if (moved?.id !== id) throw new MoveError('busy', moved?.device ?? '');
      return { ...known, moved: { ...moved, at: now() } };
    });
    return;
  }
  const filling = (await compatOf(to))?.filling;
  if (filling?.id !== id) throw new MoveError('busy', filling?.device ?? '');
  held.looked = now();
  if (!old(filling.at)) return;
  await rewrite<CompatFile>(to, COMPAT, device, (known) => {
    if (known?.filling?.id !== id) throw new MoveError('busy', known?.filling?.device ?? '');
    return { ...known, filling: { ...known.filling, at: now() } };
  });
}

/**
 * Takes a copy back that was just made, unless another device has written in it since; in a place in
 * use also unless it is the only one of its list there, as devices may have it.
 */
async function takeBack(to: Place, written: RemoteFile, mine: boolean): Promise<void> {
  const files = await to.drive.list(to.folder ?? '');
  const now = files.find((file) => file.id === written.id);
  if (!now || now.revision !== written.revision) return;
  const twin = files.some(
    (file) =>
      file.id !== written.id && file.kind === written.kind && file.flintId === written.flintId,
  );
  if (mine || twin) await to.drive.trash(now);
}

/**
 * Before a place your lists left is emptied: what was written there after they were taken along (a
 * device that hadn't seen the mark, and hasn't followed) is brought to where they are now. That
 * device's own copy has it as its merge base, so it would read as deleted there.
 */
async function rescue(
  from: Place,
  to: Place,
  { device, now, place }: MoveOptions,
  file: RemoteFile,
  copied: CopiedList | undefined,
): Promise<void> {
  const content = await to.drive.read(file);
  if (copied && sha256(content) === copied.hash) return;
  const context = { device, now: now() };
  // Google has no conditional write (D-190 Q9): one that landed within two minutes of the copied
  // text may not have seen it, and what it lacks isn't deleted then.
  const beside =
    copied !== undefined &&
    place.provider === 'google' &&
    (await to.drive.versions(file)).some(
      ({ revision, modifiedTime }) =>
        revision === copied.revision && file.modifiedTime - modifiedTime < SIDE_BY_SIDE_MS,
    );
  for (let attempt = 1; ; attempt++) {
    const there = (await from.drive.list(from.folder ?? '')).filter(
      (each) => each.kind === file.kind && each.flintId === file.flintId,
    );
    const [live] = there.sort((a, b) => b.modifiedTime - a.modifiedTime);
    if (!live) {
      const { kind, name, flintId } = file;
      await from.drive.create(from.folder ?? '', kind, name, flintId, content, device);
      return;
    }
    if (file.kind === 'attachment') return;
    const now = await from.drive.read(live);
    if (from.drive.holds?.(live, now) === false && attempt < TRIES) continue;
    const mine = decodeUtf8(now);
    const base = copied && !beside ? await withHash(to.drive, file, copied) : null;
    const text = mergedTexts(file.flintId, base, mine, decodeUtf8(content), context);
    if (text === mine) return;
    try {
      await writeOver(from.drive, live, mine, text, context);
      return;
    } catch (error) {
      if (!(error instanceof DriveError) || error.problem !== 'changed' || attempt >= TRIES)
        throw error;
    }
  }
}

/**
 * Writes a list over what it held (`had`), and looks whether another device's write landed in
 * between and was replaced (Google has no conditional write, D-190 Q9): then that is merged in too.
 */
async function writeOver(
  drive: Drive,
  live: RemoteFile,
  had: string,
  text: string,
  context: { readonly device: string; readonly now: number },
): Promise<void> {
  let [file, before, next] = [live, had, text];
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const written = await drive.update(file, encodeUtf8(next), {
      device: context.device,
      expect: file.revision,
    });
    const hash = sha256(encodeUtf8(next));
    let versions: readonly RemoteVersion[] = [];
    let own = -1;
    // The list of versions may lag a moment behind the write.
    for (let look = 0; own < 0 && look < TRIES; look++) {
      versions = await drive.versions(written);
      for (let at = versions.length - 1; own < 0 && at >= Math.max(0, versions.length - 8); at--)
        if (sha256(await drive.readVersion(written, versions[at]?.id ?? '')) === hash) own = at;
    }
    const { revision } = file;
    const from = lastIndex(
      versions.slice(0, Math.max(0, own)),
      (each) => each.revision === revision,
    );
    if (own < 0 || from < 0) return;
    let merged = next;
    for (const { id } of versions.slice(from + 1, own)) {
      const theirs = decodeUtf8(await drive.readVersion(written, id));
      merged = mergedTexts(file.flintId, before, merged, theirs, context);
    }
    if (merged === next) return;
    [file, before, next] = [
      { ...written, revision: versions.at(-1)?.revision ?? written.revision },
      next,
      merged,
    ];
  }
}

/** Two copies of one list as one; without a base nothing of either is left out. */
function mergedTexts(
  listId: string,
  base: string | null,
  mine: string,
  theirs: string,
  { device, now }: { readonly device: string; readonly now: number },
): string {
  // A newer Flint's text is never merged (SYNC-02).
  if ([mine, theirs].some((text) => isNewerFormat(parseDocument(text))))
    throw new MoveError('update');
  const { texts } = mergeLists([{ listId, base, mine, theirs }], {
    mineDevice: device,
    theirsDevice: () => 'another PC',
    when: () => conflictTime(new Date(now)),
    touched: () => null,
    isTaken: () => false,
    combine: 'agreed',
  });
  return texts.get(listId) ?? mine;
}

/** The text that was copied, from a file's versions; null when none of them has it. */
async function withHash(
  drive: Drive,
  file: RemoteFile,
  copied: CopiedList,
): Promise<string | null> {
  try {
    const versions = await drive.versions(file);
    // The one with its revision first; else each, the newest first.
    const order = [...versions].reverse();
    order.sort(
      (a, b) => Number(b.revision === copied.revision) - Number(a.revision === copied.revision),
    );
    for (const { id } of order) {
      const content = await drive.readVersion(file, id);
      if (sha256(content) === copied.hash) return decodeUtf8(content);
    }
  } catch (error) {
    if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
  }
  return null;
}

const isText = (file: Pick<RemoteFile, 'kind'>): boolean => file.kind !== 'attachment';

/**
 * The old place's files. Throws `moved` when another device has moved the lists from there, or is
 * filling it again: what it lacks then isn't deleted.
 */
async function stillThere(place: Place, { id, copied }: Moving): Promise<RemoteFile[]> {
  const { drive } = place;
  let files = await filesOf(place);
  for (;;) {
    const compat = await readMeta<CompatFile>(drive, files, COMPAT);
    const mark = readMoved(compat);
    if (compat?.filling || (mark && mark.id !== id)) throw new MoveError('moved');
    const there = new Set(files.map((file) => file.id));
    if (Object.keys(copied).every((each) => there.has(each))) return files;
    // Something is gone: listed once more, as the place may have been emptied and filled in between.
    const again = await filesOf(place);
    const same = again.length === files.length && again.every((file) => there.has(file.id));
    if (same && metaOf(again, COMPAT)?.revision === metaOf(files, COMPAT)?.revision) return again;
    files = again;
  }
}

/** What `items.json` says of Hidden from agents (AGENT-06). */
interface Marks {
  agents?: Record<string, AgentFlag>;
  /** Which notes are locked (NOTE-11). */
  locks?: Record<string, LockFlag>;
  hiddenWith?: Record<
    string,
    { readonly group: string; readonly device: string; readonly moved?: true }
  >;
}

/**
 * Into a place other devices use: what is hidden from agents is so there before its lists are
 * (D-204). Lists of a hidden group say so by themselves until `groups.json` there names them, which
 * comes with the syncs of the devices that go along.
 */
async function marksFirst(
  from: Place,
  to: Place,
  files: readonly RemoteFile[],
  device: string,
): Promise<void> {
  const items = await readMeta<Marks>(from.drive, files, 'items.json');
  const hidden = Object.entries(items?.agents ?? {}).filter(([, flag]) => flag?.hidden === true);
  const locked = Object.entries(items?.locks ?? {}).filter(([, flag]) => flag?.locked === true);
  if (hidden.length + locked.length === 0) return;
  const groups = await readMeta<{ groups?: readonly SyncedGroup[] }>(
    from.drive,
    files,
    'groups.json',
  );
  const ids = new Set(hidden.map(([id]) => id));
  const lists = (groups?.groups ?? []).flatMap(({ id, lists: members }) =>
    ids.has(id) ? members.map((list): [string, string] => [list, id]) : [],
  );
  await rewrite<Marks & { items?: object }>(to, 'items.json', device, (known) => {
    const agents = { ...known?.agents };
    const hiddenWith = { ...known?.hiddenWith };
    const locks = { ...known?.locks };
    let more = false;
    for (const [id, flag] of locked) {
      const there = locks[id];
      if (there && there.at >= flag.at) continue;
      locks[id] = flag;
      more = true;
    }
    for (const [id, flag] of hidden) {
      const there = agents[id];
      if (there && there.at >= flag.at) continue;
      agents[id] = flag;
      more = true;
    }
    for (const [list, group] of [...lists, ...withGroups(items)]) {
      if (hiddenWith[list]) continue;
      hiddenWith[list] = { group, device, moved: true };
      more = true;
    }
    if (!more) return null;
    return {
      flint: 1,
      items: {},
      ...known,
      agents,
      ...(Object.keys(locks).length > 0 && { locks }),
      ...(Object.keys(hiddenWith).length > 0 && { hiddenWith }),
    };
  });
}

const withGroups = (items: Marks | null): [string, string][] =>
  Object.entries(items?.hiddenWith ?? {}).map(([list, { group }]) => [list, group]);

/** Copies what isn't there yet, or is another by now; every copy is looked at once. */
async function copyAll(
  from: Place,
  to: Place,
  options: MoveOptions,
  moving: Moving,
  held: Held,
  stop: () => boolean,
): Promise<void> {
  const { device, save, progress } = options;
  for (let attempt = 1; ; attempt++) {
    await stillHeld(from, to, options, moving, held, true);
    const all = await stillThere(from, moving);
    const files = all.filter(
      // In a place that is in use, only what it lacks: the rest is merged by each device's sync.
      (file) =>
        file.kind !== 'meta' || (moving.mine === true && ![COMPAT, MOVES].includes(file.flintId)),
    );
    if (moving.mine !== true) await marksFirst(from, to, all, device);
    const there = await to.drive.list(to.folder ?? '');
    const byId = new Map(there.map((file) => [file.id, file]));
    const taken = new Map(there.map((file) => [`${file.kind} ${file.flintId}`, file]));
    // The newest file per list, as sync takes it (two only come from a race).
    const newest = new Map<string, RemoteFile>();
    for (const file of files) {
      const key = `${file.kind} ${file.flintId}`;
      const known = newest.get(key);
      if (!known || file.modifiedTime > known.modifiedTime) newest.set(key, file);
    }
    const wanted = new Set([...newest.values()].map((file) => file.id));
    for (const [id, copy] of moving.mine ? Object.entries(moving.copied) : []) {
      if (wanted.has(id) && byId.has(copy.to)) continue;
      // Deleted at the old place meanwhile (or its copy by hand).
      const file = byId.get(copy.to);
      delete moving.copied[id];
      if (file) await to.drive.trash(file);
      taken.delete(`${copy.kind} ${copy.flintId}`);
    }
    let done = 0;
    let copies = 0;
    // (Notes of copies made side by side go down one after the other, the latest last.)
    let saving: Promise<void> = Promise.resolve();
    const note = (): Promise<void> => {
      saving = saving.catch(() => undefined).then(save);
      return saving;
    };
    const one = async (file: RemoteFile): Promise<void> => {
      if (stop()) throw new MoveError('cancelled');
      await stillHeld(from, to, options, moving, held);
      const known = moving.copied[file.id];
      const copy = known && byId.get(known.to);
      // A place in use only gets what it lacks: nothing there is changed or taken away, as its
      // devices have it. What differs is merged by each device's sync.
      if (!moving.mine && taken.has(`${file.kind} ${file.flintId}`)) {
        if (known && isText(file) && known.revision !== file.revision) {
          // Written at the old place since it was listed, before it was read or after: what was copied
          // is told by its content, or, another by now, by nothing (then no text is taken for older).
          const content = await from.drive.read(file);
          const same =
            sha256(content) === known.hash && from.drive.holds?.(file, content) !== false;
          moving.copied[file.id] = { ...known, revision: same ? file.revision : '' };
          await note();
        }
        progress?.(++done, newest.size);
        return;
      }
      if (known && copy && known.revision === file.revision) {
        // Written there since by nobody but this move.
        if (copy.name !== file.name && known.name !== file.name) {
          await to.drive.update(copy, null, { name: file.name, device });
          moving.copied[file.id] = { ...known, name: file.name };
        }
      } else if (known || !taken.has(`${file.kind} ${file.flintId}`)) {
        const content = await from.drive.read(file);
        if (from.drive.holds?.(file, content) === false) {
          // Written there meanwhile: copied in the next round, by what is listed then.
          if (attempt >= TRIES * 4) throw new MoveError('unsettled');
          copies++;
          return;
        }
        await stillHeld(from, to, options, moving, held);
        const written = copy
          ? await to.drive.update(copy, content, {
              device,
              name: file.name,
              expect: copy.revision,
            })
          : await to.drive.create(
              to.folder ?? '',
              file.kind,
              file.name,
              file.flintId,
              content,
              device,
            );
        copies++;
        try {
          // (It took that long: another device may have taken over meanwhile.)
          await stillHeld(from, to, options, moving, held);
        } catch (error) {
          await takeBack(to, written, moving.mine === true).catch(() => undefined);
          throw error;
        }
        // It arrived: a text is read back, anything else has its size.
        const arrived = isText(file)
          ? sha256(await to.drive.read(written)) === sha256(content)
          : written.size === content.length;
        const changed = async (): Promise<boolean> =>
          (await to.drive.list(to.folder ?? '')).some(
            (each) => each.id === written.id && each.revision !== written.revision,
          );
        // (Written in by a device that uses the place, in that moment: then it did arrive.)
        if (!arrived && (moving.mine || !(await changed()))) {
          await to.drive.trash(written);
          delete moving.copied[file.id];
          if (attempt >= TRIES) throw new MoveError('mismatch', `a ${file.kind} doesn't match`);
          return;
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
      await note();
      progress?.(++done, newest.size);
    };
    const wantedFiles = [...newest.values()];
    // D-199: files the new place lacks are copied side by side, each checked and noted by itself.
    // One written over a copy, or a large one, goes alone.
    const alone = (file: RemoteFile): boolean =>
      file.size > LARGE_FILE ||
      moving.copied[file.id] !== undefined ||
      taken.has(`${file.kind} ${file.flintId}`);
    const [single, several] = [
      wantedFiles.filter(alone),
      wantedFiles.filter((file) => !alone(file)),
    ];
    await atOnce(several, COPIES_AT_ONCE, one);
    for (const file of single) await one(file);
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
  { state, device, now }: MoveOptions,
  moving: Moving,
): Promise<void> {
  const folder = from.folder ?? '';
  const files = await from.drive.list(folder);
  const before = await movesIn(from);
  const groups = (await readMeta<{ groups?: { id?: unknown }[] }>(from.drive, files, 'groups.json'))
    ?.groups;
  const move: Move = {
    id: moving.id,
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
    passed: Object.fromEntries(
      files
        // (Only as this device has synced it: what another one wrote since goes along with that one,
        // or is late.)
        .filter(
          (file) =>
            file.kind === 'list' &&
            !moving.copied[file.id] &&
            state.items[file.flintId]?.revision === file.revision,
        )
        .map((file) => [file.flintId, file.revision]),
    ),
    // (In a place in use each device brings its groups itself, as new ones.)
    groups: moving.mine && Array.isArray(groups) ? groups.map((group) => String(group.id)) : [],
  };
  if (!moving.mine) {
    // Lists deleted before the move, for a device that hasn't seen that yet.
    const removed = (await readMeta<RemovedFile>(from.drive, files, REMOVED))?.removed;
    const there = new Set((await to.drive.list(to.folder ?? '')).map((file) => file.flintId));
    const gone = Object.entries(removed ?? {}).filter(([id]) => !there.has(id));
    await rewrite<RemovedFile>(to, REMOVED, device, (value) => {
      const known = Object.entries(value?.removed ?? {});
      const next = [...gone, ...known].filter(([id]) => !there.has(id));
      if (gone.length === 0 && next.length === known.length) return null;
      return { flint: 1, ...value, removed: Object.fromEntries(next) };
    });
  }
  await rewrite<{ moves?: Move[] }>(to, MOVES, device, (value) => ({
    flint: 1,
    moves: [...(Array.isArray(value?.moves) ? value.moves : []), ...before, move]
      .filter((each, index, all) => lastIndex(all, (other) => other.id === each.id) === index)
      .slice(-MOVES_MAX),
  }));
  if (!moving.mine) return;
  await rewrite<CompatFile>(to, COMPAT, device, (known) => {
    if (known?.filling?.id !== moving.id) throw new MoveError('busy', known?.filling?.device ?? '');
    return { flint: 1, sync: 1, devices: {} };
  });
}

interface RemovedFile {
  readonly removed?: Record<string, { readonly how?: string; readonly file?: string }>;
}

/** The moves a place remembers, the oldest first. */
async function movesIn({ drive, folder }: Place): Promise<Move[]> {
  const files = await drive.list(folder ?? '');
  const moves = (await readMeta<{ moves?: Move[] }>(drive, files, MOVES))?.moves;
  return Array.isArray(moves) ? moves : [];
}

const moveOf = async (to: Place, id: string): Promise<Move | null> =>
  (await movesIn(to)).find((each) => each.id === id) ?? null;

/** Nothing was marked: what was copied goes to the trash, and the new place is as it was. */
async function undo(options: MoveOptions, from: Place, to: Place): Promise<void> {
  const { state, save, device } = options;
  const { moving } = state;
  if (!moving) return;
  // The mark may have landed, though its answer never came.
  const mark = moving.marked ? null : readMoved(await compatOf(from));
  if (mark?.id === moving.id) {
    moving.marked = true;
    await save();
  }
  if (moving.marked) throw new MoveError('moved');
  if (moving.folderId !== null) {
    to.folder = moving.folderId;
    try {
      const files = await to.drive.list(moving.folderId);
      const filling = (await readMeta<CompatFile>(to.drive, files, COMPAT))?.filling;
      // Only as long as this move holds the place: another device may have brought it to an end, and
      // these are your lists then.
      // While it does, all there is of this move, noted or not (a copy may have landed though its
      // answer never came), or out of date; but for what is still to be brought to your lists.
      if (moving.mine && filling?.id === moving.id)
        for (const file of files)
          if (!filling.rescue?.includes(file.id) && file.id !== metaOf(files, COMPAT)?.id)
            await to.drive.trash(file);
      const compat = metaOf(files, COMPAT);
      if (compat && filling?.id === moving.id) {
        const { was } = filling;
        if (was)
          await rewrite<CompatFile>(to, COMPAT, device, (known) =>
            known?.filling?.id === moving.id
              ? { flint: 1, sync: SYNC_VERSION, devices: known.devices, moved: was }
              : null,
          );
        else await to.drive.trash(compat);
      }
    } catch (error) {
      // Deleted there by hand: nothing is left to take away.
      if (!(error instanceof DriveError) || error.problem !== 'folder-gone') throw error;
    }
  }
  state.moving = null;
  await save();
}

/** Gives a move up that didn't get as far as the mark (cancelled while Flint was closed). */
export async function cancelMove(options: MoveOptions): Promise<void> {
  await undo(
    options,
    { drive: told(options.from, 'from'), device: options.device, folder: options.state.folderId },
    { drive: told(options.to, 'to'), device: options.device, folder: null },
  );
}

export type FollowOptions = Omit<
  MoveOptions,
  'place' | 'app' | 'settled' | 'progress' | 'cancelled' | 'save'
>;

/**
 * This device goes along with a move another one made: its state at the new place, to be used from
 * then on. `not-there`: your lists aren't in this account; `busy`: they aren't all there yet.
 */
export async function followMove(options: FollowOptions): Promise<SyncState> {
  const { state } = options;
  const from: Place = {
    drive: told(options.from, 'from'),
    device: options.device,
    folder: state.folderId,
  };
  const to: Place = { drive: told(options.to, 'to'), device: options.device, folder: null };
  if (from.folder === null) throw new MoveError('unsettled');
  let mark: Moved | null;
  try {
    mark = readMoved(await compatOf(from));
  } catch (error) {
    // The old folder was deleted since: where your lists went was read before.
    if (!(error instanceof DriveError) || error.problem !== 'folder-gone') throw error;
    mark = state.moved;
  }
  if (!mark) throw new MoveError('unsettled', 'the lists are where they were');
  try {
    // By its ID: it may have another name by now, and none is made in an account without it.
    to.folder = (await to.drive.folder(mark.folder, options.folderName)).id;
  } catch (error) {
    if (error instanceof DriveError && error.problem === 'folder-gone')
      throw new MoveError('not-there');
    throw error;
  }
  // (A folder that was deleted has no mark to take away.)
  const gone = await onePlace(from, to, options.device).catch((error: unknown) => {
    if (error instanceof DriveError && error.problem === 'folder-gone') return null;
    throw error;
  });
  if (gone === mark.id) throw new MoveError('moved');
  const compat = await compatOf(to);
  if (compat && Number(compat.sync) > SYNC_VERSION) throw new MoveError('update');
  const move = await moveOf(to, mark.id);
  if (!move || compat?.filling) throw new MoveError('busy', mark.device);
  return arrive(from, to, options, move);
}

/**
 * Whether the move another device made was left half-way, and this one may bring it to an end
 * (`movePlace`, to the same place): `followMove` says `busy` for ever then.
 */
export async function leftHalfWay(given: MoveOptions): Promise<boolean> {
  const options = byTheirClock(given);
  const from: Place = {
    drive: told(options.from, 'from'),
    device: options.device,
    folder: options.state.folderId,
  };
  const mark = readMoved(await compatOf(from));
  if (!mark) return false;
  const to: Place = { drive: told(options.to, 'to'), device: options.device, folder: mark.folder };
  return leftOver(to, mark, options, await compatOf(to));
}

/** The files of a place your lists left; none when its folder was deleted since. */
async function oldFiles({ drive, folder }: Place): Promise<RemoteFile[]> {
  try {
    return await drive.list(folder ?? '');
  } catch (error) {
    if (error instanceof DriveError && error.problem === 'folder-gone') return [];
    throw error;
  }
}

/** Goes over to the new place, with all this device has of its own. */
async function arrive(
  from: Place,
  to: Place,
  options: FollowOptions,
  move: Move,
): Promise<SyncState> {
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
  { state, bases, device, read }: FollowOptions,
  move: Move,
): Promise<SyncState> {
  const files = await to.drive.list(to.folder ?? '');
  const removed = (await readMeta<RemovedFile>(to.drive, files, REMOVED))?.removed ?? {};
  const before = await oldFiles(from);
  /** What this device wrote at the old place after the copy: it goes along from here. */
  const brought: Record<string, string> = {};
  const old = await readMeta<{ groups?: { id?: unknown }[] }>(from.drive, before, 'groups.json');
  const late = new Set(
    (Array.isArray(old?.groups) ? old.groups : []).map((group) => String(group.id)),
  );
  const items: Record<string, SyncedItem> = {};
  for (const [id, item] of Object.entries(state.items)) {
    const copied = move.lists[id];
    const base = await bases.get(id);
    if (!copied) {
      const record = removed[id];
      const there = files.find((file) => file.kind === 'list' && file.flintId === id);
      // Made here too late to be copied, or in use there before: met for the first time.
      if (!record) {
        if (item.revision !== '' && item.revision !== JUST_MOVED) brought[id] = item.revision;
        continue;
      }
      // Gone before the move, which this device hasn't seen: its next sync says so.
      if (!there) items[id] = item;
      const mine = await read(id);
      if (record.how !== 'deleted' || base === null || mine === null || mine === base) continue;
      // Deleted there and edited here: it goes back up with what it last said, as in one place.
      const text = await lastText(from, [record.file, item.fileId], id);
      if (text === null) continue;
      if (there) {
        // Put back already, by this device before it stopped: the same text.
        if (sha256(await to.drive.read(there)) === sha256(text))
          items[id] = { ...item, fileId: there.id, revision: JUST_MOVED };
        continue;
      }
      const file = await to.drive.create(to.folder ?? '', 'list', item.name, id, text, device);
      items[id] = { ...item, fileId: file.id, revision: JUST_MOVED };
      continue;
    }
    if (base === null) continue;
    if (sha256(encodeUtf8(base)) !== copied.hash) {
      const text = await copiedText(from, to, id, item, base, copied, before);
      if (text === undefined) continue;
      if (text !== null) {
        await bases.set(id, text);
        if (item.revision !== '') brought[id] = item.revision;
      }
    }
    items[id] = { ...item, fileId: copied.file, revision: JUST_MOVED };
  }
  if (Object.keys(brought).length > 0)
    await rewrite<{ moves?: Move[] }>(to, MOVES, device, (value) => ({
      ...value,
      moves: (Array.isArray(value?.moves) ? value.moves : []).map((each) =>
        each.id === move.id ? { ...each, brought: withBrought(each.brought, brought) } : each,
      ),
    }));
  return {
    ...state,
    moved: null,
    folderId: to.folder,
    folderPath: (await to.drive.folder(to.folder, '')).path,
    items,
    attachments: {},
    // A group that wasn't copied: in the old place's file now, it was made there too late and is new
    // here; gone from there too, it was deleted before the move.
    groups: state.groups.filter((group) => move.groups.includes(group.id) || !late.has(group.id)),
    writes: {},
    replaced: {},
    landing: [],
    // A picture may have gone up after its text was copied: each list's are looked at once more.
    pending: [...new Set([...state.pending, ...Object.keys(items)])],
    full: false,
    moving: null,
  };
}

function withBrought(
  known: Move['brought'],
  more: Readonly<Record<string, string>>,
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = { ...known };
  for (const [id, revision] of Object.entries(more))
    out[id] = [...new Set([...(out[id] ?? []), revision])];
  return out;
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

/** A tag that counts (`"c:{…},14"`, OneDrive's): which of two is later; null for others. */
function laterTag(one: string, other: string): number | null {
  const read = (tag: string): [string, number] | null => {
    const found = /^(.*,)(\d+)"?$/.exec(tag);
    return found ? [found[1] ?? '', Number(found[2])] : null;
  };
  const [a, b] = [read(one), read(other)];
  return a && b && a[0] === b[0] ? a[1] - b[1] : null;
}

/**
 * For a list whose base here isn't what was copied: null when this device was behind (its base is
 * from before the copy, and right); the copied text, its base from now on, when it was ahead.
 * `undefined`: that can't be told, or the text is gone; then nothing may be taken for deleted.
 */
async function copiedText(
  from: Place,
  to: Place,
  id: string,
  item: SyncedItem,
  base: string,
  copied: CopiedList,
  before: readonly RemoteFile[],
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
  const old = file(item.fileId);
  const ahead = async (): Promise<string | undefined> =>
    (item.fileId === copied.was ? await withHash(from.drive, old, copied) : null) ??
    (await withHash(to.drive, file(copied.file), copied)) ??
    undefined;
  const later = laterTag(item.revision, copied.revision);
  // (The very revision that was copied, and another base: written here, and Flint closed before the
  // state said so.)
  if (later !== null) return later >= 0 ? ahead() : null;
  const there = before.find((each) => each.id === item.fileId);
  // Another file than the one that was copied. There still: made after the copy, or beside it by two
  // devices at once; what it knew of the copied text isn't told. Gone by now: it is from an earlier
  // time your lists were at the old place, and so is the base.
  if (item.fileId !== copied.was) return there ? undefined : null;
  let versions: readonly RemoteVersion[];
  try {
    versions = await from.drive.versions(old);
    const at = lastIndex(versions, (each) => each.revision === copied.revision);
    let mine = lastIndex(versions, (each) => each.revision === item.revision);
    // The last write here wasn't found yet when it was last looked for: it may be by now.
    const hash = sha256(encodeUtf8(base));
    for (let index = versions.length - 1; item.revision === '' && mine < 0 && index >= 0; index--)
      if (sha256(await from.drive.readVersion(old, versions[index]?.id ?? '')) === hash)
        mine = index;
    if (at < 0) return undefined;
    if (mine < 0)
      // No longer kept, older than all that are: only if the list is whole (it may lag).
      return item.revision !== '' && there && versions.at(-1)?.revision === there.revision
        ? null
        : undefined;
    return mine < at ? null : await ahead();
  } catch (error) {
    if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
    return undefined;
  }
}
