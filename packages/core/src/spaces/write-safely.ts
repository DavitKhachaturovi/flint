/**
 * D-190 Q9 (docs/04 §9 "The write gap"): a space's file written whole without losing another
 * member's write. Read, merge, write with the expected revision; `changed` → read, merge, write
 * again. Drive has no conditional write (the revision is checked, then the file written), and
 * OneDrive's `If-Match` let both writes through in 8 of 70 races, once answering the replaced write
 * with the other's revision (R-S4, docs/06 §8). So after every write the file's revisions are listed:
 *
 * - This device's own is the one holding what was written, never the one the store named.
 * - Revisions between the one merged against and ours were **replaced**: each is read back and merged
 *   in, and the file written again. One after ours, made at the same moment, may not have seen ours:
 *   it is merged with ours at once too, whoever's device is still running.
 * - Writes made side by side don't know each other, so what one lacks isn't something it deleted.
 *   Such a revision is first brought up to date (merged with what this device had read, against a
 *   revision from before them all) and only then merged as any other change.
 * - A write stays in the journal until a later check finds nothing left to merge back, so a repair
 *   that never landed is done by the next run.
 */
import { startedFrom } from '../sync/replaced.js';
import { sha256 } from './sha256.js';
import {
  SpaceStoreError,
  type SpaceFileRef,
  type SpaceRevision,
  type SpaceStore,
} from './store.js';

/** How two copies came to be, beyond their base. */
export interface MergeHistory {
  /**
   * `arrival` (the default): only this device merges these two copies, as its write lands only over
   * the one it read. `agreed`: writes made side by side, which other devices may merge right now
   * too, so all of them have to build the same.
   */
  readonly combine?: 'arrival' | 'agreed';
  /**
   * A copy both sides may have things from that the base lacks: a task it holds is the same task on
   * both sides, compared with this copy, never two that happen to share an ID.
   */
  readonly known?: Uint8Array;
  /**
   * `known` was written by an earlier run. What this device had when it made the last one (null: not
   * known), and what it has now: a task only there now is an old copy brought back, which doesn't
   * come from `known`.
   */
  readonly back?: { readonly had: Uint8Array | null; readonly now: Uint8Array };
  /** The base from before, when the merge's is newer: a task that one lacks is compared with this. */
  readonly synced?: Uint8Array;
  /** `mine` is the older copy, only being brought up to date: nothing in it was changed here. */
  readonly older?: boolean;
}

/**
 * A three-way merge of a file's content: `base` → `mine` and `base` → `theirs`. `uploaded`: when
 * `theirs` was written, by the provider's clock (ms; `.flintmine`'s clock rule bounds its times).
 */
export type Merge3 = (
  base: Uint8Array | null,
  mine: Uint8Array,
  theirs: Uint8Array,
  uploaded: number,
  history?: MergeHistory,
) => Uint8Array;

export interface Written {
  readonly ref: SpaceFileRef;
  /** What the file holds now: the next merge base. */
  readonly content: Uint8Array;
  /** Whether anything was written (an unchanged file isn't). */
  readonly wrote: boolean;
}

/** Rounds before giving up (`changed`): another member writing continuously. */
export const WRITE_TRIES = 6;

/** Unfinished writes kept at most (a device that keeps stopping half-way). */
const PENDING_MAX = 16;

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

/**
 * A write whose check hadn't run, or whose repair hadn't landed, when the device stopped: the
 * revision merged against, and the hash of what was written (the sync round's third review).
 */
export interface PendingWrite {
  readonly revision: string;
  readonly hash: string;
  readonly size?: number;
  /** Writes before this one that aren't settled either, oldest first. */
  readonly earlier?: readonly PendingWrite[];
}

/** A pending write as kept in JSON; null for anything else. */
export function readPendingWrite(value: unknown): PendingWrite | null {
  if (typeof value !== 'object' || value === null) return null;
  const { revision, hash, size, earlier } = value as Record<string, unknown>;
  if (typeof revision !== 'string' || typeof hash !== 'string') return null;
  const before = (Array.isArray(earlier) ? earlier : [])
    .slice(-PENDING_MAX)
    .map((each: unknown) => readPendingWrite(each))
    .filter((each): each is PendingWrite => each !== null);
  return {
    revision,
    hash,
    ...(typeof size === 'number' && { size }),
    ...(before.length > 0 && { earlier: before }),
  };
}

export interface WriteJournal {
  read(): Promise<PendingWrite | null>;
  write(pending: PendingWrite | null): Promise<void>;
}

/** The file's revisions before the one it holds now, oldest first; null: no longer stored. */
export type Past = () => Promise<{
  readonly count: number;
  read(index: number): Promise<Uint8Array | null>;
}>;

export interface WriteOptions {
  /**
   * What the file holds now, with what was deleted in it but changed here put back as it last was
   * (`past`), so that the change is merged with that.
   */
  readonly restore?: (
    base: Uint8Array | null,
    mine: Uint8Array,
    theirs: Uint8Array,
    past: Past,
  ) => Promise<Uint8Array>;
  readonly journal?: WriteJournal;
  /** SHA-256 as hex (the platform's in the app). */
  readonly hash?: (data: Uint8Array) => string;
  /** The merge never looks at its base (`.flintmine`, `.flintfiles`): none is downloaded for it. */
  readonly baseless?: boolean;
  /**
   * Whether a replaced revision that failed to merge with this error is left out (a broken file):
   * otherwise the error ends the write, and would again on every run.
   */
  readonly unreadable?: (error: unknown) => boolean;
  /**
   * What this device had when it made the write still in the journal. When that write landed with
   * nothing beside it, the file has all of this: it is then the merge's base, and `landed` is called
   * (its caller keeps it as the base) before anything else is written. `older`: the base from before
   * that write, when it is no longer `base`.
   */
  readonly sent?: {
    readonly content: Uint8Array;
    readonly older?: Uint8Array;
    landed(): Promise<void>;
  };
}

/** A file's revisions as listed, with their contents read when needed. */
class History {
  readonly list: readonly SpaceRevision[];
  private readonly store: SpaceStore;
  private readonly fileId: string;
  private readonly contents = new Map<string, Uint8Array>();

  constructor(store: SpaceStore, fileId: string, list: readonly SpaceRevision[]) {
    this.store = store;
    this.fileId = fileId;
    this.list = list;
  }

  find(revision: string): number {
    return this.list.findIndex((each) => each.revision === revision);
  }

  knows(revision: string, content: Uint8Array): void {
    this.contents.set(revision, content);
  }

  async read(index: number): Promise<Uint8Array> {
    const revision = this.list[index]?.revision ?? '';
    const known = this.contents.get(revision);
    if (known) return known;
    const content = await this.store.readRevision(this.fileId, revision);
    this.contents.set(revision, content);
    return content;
  }

  /**
   * This device's own write among those after `from`, by its content: the one the store named, else
   * the last that holds it (someone may have written the very same before). -1: none of them.
   */
  async own(
    from: number,
    holds: (content: Uint8Array) => boolean,
    size: number | undefined,
    named?: string,
  ): Promise<number> {
    const fits = (index: number): boolean => {
      const listed = this.list[index]?.size;
      return listed === undefined || size === undefined || listed === size;
    };
    const at = named === undefined ? -1 : this.find(named);
    if (at > from && fits(at) && holds(await this.read(at))) return at;
    for (let index = this.list.length - 1; index > from; index--)
      if (index !== at && fits(index) && holds(await this.read(index))) return index;
    return -1;
  }
}

/**
 * Writes this device's `mine` (changed from `base`, the content last synced) into the file,
 * merged with whatever the file holds, keeping every other member's write.
 */
export async function writeSafely(
  store: SpaceStore,
  fileId: string,
  base: Uint8Array | null,
  mine: Uint8Array,
  merge: Merge3,
  options: WriteOptions = {},
): Promise<Written> {
  const { journal, baseless = false } = options;
  const hash = options.hash ?? sha256;

  /** For a merge with what the last run left in the journal. */
  const since: MergeHistory = { back: { had: options.sent?.content ?? null, now: mine } };

  /** `theirs`, written without knowing `had`, as it would be had its writer seen it. */
  const caughtUp = (
    start: Uint8Array | null,
    had: Uint8Array,
    theirs: Uint8Array,
    uploaded: number,
  ): Uint8Array =>
    baseless || start === null || same(start, had)
      ? theirs
      : merge(start, had, theirs, uploaded, { known: had, older: true, combine: 'agreed' });

  /** Merges in what a write (`own`) over `from` replaced; `had`: the content it was made over. */
  const mergeReplaced = async (
    history: History,
    from: number,
    own: number,
    had: Uint8Array,
    start: Uint8Array | null,
    content: Uint8Array,
    /** Found by a later run: what is here now is newer than what was replaced. */
    late: boolean,
  ): Promise<Uint8Array> => {
    let out = content;
    for (let index = from + 1; index < own; index++) {
      const uploaded = history.list[index]?.modifiedTime ?? 0;
      const theirs = await history.read(index);
      try {
        const caught = caughtUp(start, had, theirs, uploaded);
        out = merge(had, out, caught, uploaded, {
          known: late ? caught : out,
          ...(late && since),
          combine: 'agreed',
        });
      } catch (error) {
        if (!options.unreadable?.(error)) throw error;
      }
    }
    return out;
  };

  /** The content all writes near the one after `from` started from. */
  const startOf = async (
    history: History,
    from: number,
    had: Uint8Array,
  ): Promise<Uint8Array | null> => {
    if (baseless) return null;
    const index = startedFrom(history.list, from);
    if (index === from) return had;
    try {
      return await history.read(index);
    } catch (error) {
      // No longer stored: what this device had read is the best start there is.
      if (error instanceof SpaceStoreError && error.problem === 'gone') return had;
      throw error;
    }
  };

  /** Writes not settled yet, oldest first: kept until nothing is left to merge back. */
  let unsettled: PendingWrite[] = [];
  const pendingNow = (last?: PendingWrite): PendingWrite | null => {
    const all = (last ? [...unsettled, last] : unsettled).slice(-PENDING_MAX);
    const newest = all.at(-1);
    if (!newest) return null;
    const earlier = all.slice(0, -1);
    return earlier.length > 0 ? { ...newest, earlier } : newest;
  };

  /** The file as last known: what `content` was merged against. */
  let current = await store.read(fileId);
  /** What it holds, for a merge of `mine`, changed from `from`. */
  const holds = async (from: Uint8Array | null, mine: Uint8Array): Promise<Uint8Array> => {
    const { ref, content } = current;
    if (!options.restore) return content;
    return options.restore(from, mine, content, async () => {
      const history = new History(store, fileId, await store.revisions(fileId));
      const at = history.find(ref.revision);
      return {
        count: at < 0 ? history.list.length : at,
        read: async (index) => {
          try {
            return await history.read(index);
          } catch (error) {
            if (error instanceof SpaceStoreError && error.problem === 'gone') return null;
            throw error;
          }
        },
      };
    });
  };
  const pending = store.conditionalWrites ? null : ((await journal?.read()) ?? null);
  let content: Uint8Array;
  /** What this device had synced before `mine` was changed. */
  let synced = base;
  /** Whether no other device can be merging the same copies: nothing of ours was side by side. */
  let alone = true;
  if (pending) {
    // Writes the last run didn't settle: what they replaced is merged in first.
    const { earlier, ...last } = pending;
    unsettled = [...(earlier ?? []), last];
    const history = new History(store, fileId, await store.revisions(fileId));
    const found: { from: number; own: number; last: boolean }[] = [];
    // Whether the list shows for sure which of them landed: it goes back to the revisions they were
    // made over and holds the newest one.
    let sure = history.find(current.ref.revision) >= 0;
    let written: Uint8Array | null = null;
    for (const each of unsettled) {
      const from = history.find(each.revision);
      if (from < 0) {
        sure = false;
        continue;
      }
      try {
        const own = await history.own(from, (data) => hash(data) === each.hash, each.size);
        if (own < 0) continue;
        written = await history.read(own);
        found.push({ from, own, last: each === unsettled.at(-1) });
      } catch (error) {
        // A revision no longer stored: nothing can be read back from it any more.
        if (!(error instanceof SpaceStoreError) || error.problem !== 'gone') throw error;
        sure = false;
      }
    }
    // None landed, or the last run's did, with nothing written beside it.
    alone = sure && found.length === 0;
    const [only] = found;
    const plain =
      sure &&
      only !== undefined &&
      found.length === 1 &&
      only.own === only.from + 1 &&
      only.last &&
      startedFrom(history.list, only.own) === only.own;
    let from = base;
    if (plain && options.sent) {
      await options.sent.landed();
      from = options.sent.content;
      synced = options.sent.older ?? base;
      alone = true;
      unsettled = [];
    }
    content = merge(from, mine, await holds(from, mine), current.ref.modifiedTime, {
      ...(written && { known: written, ...since }),
      ...(synced && from !== base && { synced }),
      combine: alone ? 'arrival' : 'agreed',
    });
    for (const { from, own } of found) {
      // Ours may itself have been replaced at that moment: then it counts as one of them.
      const next = history.list[own + 1];
      const at = history.list[own];
      const replaced = next && at && startedFrom(history.list, own) !== own;
      const until = replaced ? own + 1 : own;
      if (until === from + 1) continue;
      const had = await history.read(from);
      const start = await startOf(history, from, had);
      content = await mergeReplaced(history, from, until, had, start, content, true);
    }
  } else content = merge(base, mine, await holds(base, mine), current.ref.modifiedTime);

  /** Once writes were made side by side: the content they all started from. */
  let start: Uint8Array | null = null;
  let sideBySide = false;
  /** Our last write isn't listed yet: its check stays for the next run. */
  let unseen = false;
  let wrote = false;
  for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
    if (same(content, current.content)) {
      await journal?.write(unseen ? pendingNow() : null);
      return { ref: current.ref, content, wrote };
    }
    const entry: PendingWrite = {
      revision: current.ref.revision,
      hash: hash(content),
      size: content.length,
    };
    let written: SpaceFileRef;
    try {
      await journal?.write(pendingNow(entry));
      written = await store.write(fileId, content, current.ref.revision);
    } catch (error) {
      if (!(error instanceof SpaceStoreError) || error.problem !== 'changed') throw error;
      // Someone wrote since it was read: their version merged with ours, against what we had.
      const had = current.content;
      current = await store.read(fileId);
      const uploaded = current.ref.modifiedTime;
      content = sideBySide
        ? merge(had, content, caughtUp(start, had, current.content, uploaded), uploaded, {
            known: content,
            combine: 'agreed',
          })
        : merge(had, content, await holds(had, content), uploaded, {
            // A list deleted when it was read may be back now: what was changed here is told by the
            // copy synced. Nobody has `content` yet, unless a write of the last run landed.
            ...(synced && { synced }),
            ...(!alone && { known: content }),
            combine: alone ? 'arrival' : 'agreed',
          });
      continue;
    }
    wrote = true;
    if (store.conditionalWrites) {
      await journal?.write(null);
      return { ref: written, content, wrote };
    }
    // The gap (Q9): did another write land between the one merged against and ours, or after it?
    const history = new History(store, fileId, await store.revisions(fileId));
    history.knows(current.ref.revision, current.content);
    const from = history.find(current.ref.revision);
    const followed = from < 0 ? 0 : history.list.length - from - 1;
    // One revision followed, the one the store named, of the size written: ours, nothing between.
    if (
      followed === 1 &&
      history.list[from + 1]?.revision === written.revision &&
      written.size === content.length
    ) {
      await journal?.write(null);
      return { ref: written, content, wrote };
    }
    unsettled = [...unsettled, entry];
    const had = current.content;
    const ours = content;
    if (!sideBySide && from >= 0) start = await startOf(history, from, had);
    sideBySide = true;
    const own =
      from < 0
        ? -1
        : await history.own(from, (data) => same(data, ours), ours.length, written.revision);
    unseen = own < 0;
    const last = history.list.length - 1;
    if (from >= 0)
      content = await mergeReplaced(
        history,
        from,
        own < 0 ? last + 1 : own,
        had,
        start,
        content,
        false,
      );
    const at = history.list[own];
    if (at && own === last) {
      // Ours is what the file holds; what it replaced is written again over it.
      current = {
        ref: {
          id: written.id,
          revision: at.revision,
          size: ours.length,
          modifiedTime: at.modifiedTime,
        },
        content: ours,
      };
      continue;
    }
    // Someone's write landed on ours, or ours isn't listed: the file as it is now, merged with it.
    current = await store.read(fileId);
    const uploaded = current.ref.modifiedTime;
    if (!same(current.content, ours))
      content = merge(
        ours,
        content,
        caughtUp(start ?? had, ours, current.content, uploaded),
        uploaded,
        { known: content, combine: 'agreed' },
      );
  }
  throw new SpaceStoreError('changed', 'the file kept changing while it was written');
}
