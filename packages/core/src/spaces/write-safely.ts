/**
 * D-190 Q9 (docs/04 §9 "The write gap"): a space's file written whole without losing another
 * member's write. Read, merge, write with the expected revision; `changed` → read, merge, write
 * again. Drive has no conditional write (the revision is checked, then the file written), so after
 * every write to such a store the file's revisions are listed: if the one before ours isn't the one
 * merged against, another member's write landed in the gap and was replaced; each such revision is
 * read back (Drive keeps them 30 days), merged in, and the file written again. OneDrive's `If-Match`
 * refuses most such writes (`changed`) but let both through in 8 of 70 races, once answering the
 * replaced write with the other's revision (R-S4, docs/06 §8): so it gets the same check, and when
 * more than one revision followed, this device's own is found by its content, never by the answer.
 *
 * Writes made side by side don't know each other, so what one lacks isn't something it deleted: once
 * a write was replaced, everything is merged against a revision from before they all began
 * (`SIDE_BY_SIDE_MS`), never against one another (three at once would drop a line otherwise).
 */
import { sha256 } from './sha256.js';
import {
  SpaceStoreError,
  type SpaceFileRef,
  type SpaceRevision,
  type SpaceStore,
} from './store.js';

/**
 * A three-way merge of a file's content: `base` → `mine` and `base` → `theirs`. `uploaded`: when
 * `theirs` was written, by the provider's clock (ms; `.flintmine`'s clock rule bounds its times).
 */
export type Merge3 = (
  base: Uint8Array | null,
  mine: Uint8Array,
  theirs: Uint8Array,
  uploaded: number,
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

/**
 * How long a member may take between reading the file and their write landing: writes closer than
 * this to a replaced one may not have seen each other (by the provider's clock).
 */
export const SIDE_BY_SIDE_MS = 2 * 60 * 1000;

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

/**
 * A write whose gap check hadn't run when the device stopped (the network gone, the app closed):
 * the revision merged against, and the hash of what was written. Kept before each write and
 * cleared once checked, so the next run finishes the check (the third review of the sync round).
 */
export interface PendingWrite {
  readonly revision: string;
  readonly hash: string;
}

export interface WriteJournal {
  read(): Promise<PendingWrite | null>;
  write(pending: PendingWrite | null): Promise<void>;
}

export interface WriteOptions {
  readonly journal?: WriteJournal;
  /** SHA-256 as hex (the platform's in the app). */
  readonly hash?: (data: Uint8Array) => string;
}

/**
 * The revision writes made side by side all started from: the newest one, at or before `from`, that
 * is older than the first of them by `SIDE_BY_SIDE_MS`; the oldest stored when there is none. On a
 * file nobody wrote lately that is `from` itself.
 */
function startedFrom(revisions: readonly SpaceRevision[], from: number): number {
  const first = revisions[from + 1]?.modifiedTime ?? 0;
  let index = from;
  while (index > 0 && (revisions[index]?.modifiedTime ?? 0) > first - SIDE_BY_SIDE_MS) index--;
  return index;
}

/**
 * The revisions a write left unchecked replaced: those between the one merged against and the one
 * holding what was written (found by its hash). None when that write never landed.
 */
async function replacedBy(
  store: SpaceStore,
  fileId: string,
  pending: PendingWrite,
  hash: (data: Uint8Array) => string,
): Promise<{
  readonly from: Uint8Array;
  readonly lost: readonly { readonly data: Uint8Array; readonly uploaded: number }[];
} | null> {
  const revisions = await store.revisions(fileId);
  const from = revisions.findIndex((each) => each.revision === pending.revision);
  if (from < 0) return null;
  const lost: { data: Uint8Array; uploaded: number }[] = [];
  for (const each of revisions.slice(from + 1)) {
    const data = await store.readRevision(fileId, each.revision);
    if (hash(data) === pending.hash) {
      const start = revisions[startedFrom(revisions, from)]?.revision ?? pending.revision;
      return { from: await store.readRevision(fileId, start), lost };
    }
    lost.push({ data, uploaded: each.modifiedTime });
  }
  return null;
}

/** A revision that followed the one merged against, with its content. */
interface Later {
  readonly revision: string;
  readonly uploaded: number;
  readonly data: Uint8Array;
}

/**
 * Which of the revisions after the one merged against is this device's own write: the one holding
 * what was written. Were there several (someone wrote the very same), the one the store named, or
 * else the last, so whatever came between is looked at too. -1: none of them.
 */
function ownWrite(later: readonly Later[], content: Uint8Array, named: string): number {
  const holds = (each: Later | undefined): boolean =>
    each !== undefined && same(each.data, content);
  const at = later.findIndex((each) => each.revision === named);
  if (holds(later[at])) return at;
  for (let index = later.length - 1; index >= 0; index--) if (holds(later[index])) return index;
  return -1;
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
  const { journal } = options;
  const hash = options.hash ?? sha256;
  /** The file as last known: what `content` was merged against. */
  let current = await store.read(fileId);
  let content = merge(base, mine, current.content, current.ref.modifiedTime);
  // A write the last run didn't get to check: what it replaced is merged in first.
  const pending = await journal?.read();
  if (pending && !store.conditionalWrites) {
    const replaced = await replacedBy(store, fileId, pending, hash);
    if (replaced) {
      for (const theirs of replaced.lost)
        content = merge(replaced.from, content, theirs.data, theirs.uploaded);
    }
  }
  /** The merge base for what others wrote; it goes back, and stays, once writes were side by side. */
  let known = current.content;
  let sideBySide = false;
  let wrote = false;
  const done = async (written: Written): Promise<Written> => {
    await journal?.write(null);
    return written;
  };
  for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
    if (same(content, current.content)) return done({ ref: current.ref, content, wrote });
    let written: SpaceFileRef;
    try {
      await journal?.write({ revision: current.ref.revision, hash: hash(content) });
      written = await store.write(fileId, content, current.ref.revision);
    } catch (error) {
      if (!(error instanceof SpaceStoreError) || error.problem !== 'changed') throw error;
      // Someone wrote since it was read: their version merged with ours, against what we had.
      current = await store.read(fileId);
      content = merge(known, content, current.content, current.ref.modifiedTime);
      if (!sideBySide) known = current.content;
      continue;
    }
    wrote = true;
    if (store.conditionalWrites) return done({ ref: written, content, wrote });
    // The gap (Q9): did another write land between the one merged against and ours?
    const revisions = await store.revisions(fileId);
    const from = revisions.findIndex((each) => each.revision === current.ref.revision);
    const after = from < 0 ? [] : revisions.slice(from + 1);
    // One revision followed, the one the store named, of the size written: ours, nothing between.
    if (
      after.length === 1 &&
      after[0]?.revision === written.revision &&
      written.size === content.length
    )
      return done({ ref: written, content, wrote });
    // Several followed, or ours isn't among them: written side by side with someone else's.
    if (!sideBySide && from >= 0) {
      const start = startedFrom(revisions, from);
      const revision = revisions[start]?.revision;
      if (start < from && revision !== undefined)
        known = await store.readRevision(fileId, revision);
    }
    sideBySide = true;
    const later: Later[] = [];
    for (const each of after)
      later.push({
        revision: each.revision,
        uploaded: each.modifiedTime,
        data: await store.readRevision(fileId, each.revision),
      });
    const ours = ownWrite(later, content, written.revision);
    const own = later[ours];
    if (own) {
      const ref: SpaceFileRef = {
        id: written.id,
        revision: own.revision,
        size: content.length,
        modifiedTime: own.uploaded,
      };
      // Replaced afterwards by someone else's write? Theirs to repair; the next read sees it.
      if (ours === 0) return done({ ref, content, wrote });
      // Each replaced revision merged in, in order; then written again over ours.
      current = { ref, content };
      for (const each of later.slice(0, ours))
        content = merge(known, content, each.data, each.uploaded);
      continue;
    }
    // The history doesn't show ours after the one merged against (trimmed, or not listed yet): read
    // the file as it is now and merge again, as with a write made side by side.
    current = await store.read(fileId);
    content = merge(known, content, current.content, current.ref.modifiedTime);
  }
  throw new SpaceStoreError('changed', 'the file kept changing while it was written');
}
