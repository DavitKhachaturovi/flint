/**
 * D-190 Q9 for personal sync (docs/04 §7, SYNC-01): Drive checks a file's revision and then writes
 * it, so a write of another PC landing in between is replaced. After every write the engine looks at
 * the file's versions: what came between the one it wrote over and its own was replaced, and is kept
 * in the state until it is merged back (`SyncEngine`). Here: finding those versions, and merging a
 * bookkeeping file's (`groups.json`, `items.json`, `removed.json`), which have no merge of their own.
 */
import type { RemoteVersion } from './drive.js';

/** A write under way: kept before it is sent, until its check is done (a PC may stop in between). */
export interface WriteMark {
  readonly fileId: string;
  /** The revision it was made over. */
  readonly from: string;
  /** That very version, when Drive named it (a content can be there twice). */
  readonly over?: string;
  /** When that one was written, by Drive's clock. */
  readonly fromTime?: number;
  /** SHA-256 of what was written: a write is found by its content, never by the answer to it. */
  readonly hash: string;
  /** How often it was looked for among the versions (Drive's list may lag, or fail). */
  readonly tries?: number;
}

/**
 * Versions written at the same moment as one of this PC's, still to be merged: those its write
 * replaced, and those that landed on it, which may not have seen it.
 */
export interface Replaced {
  readonly fileId: string;
  readonly versions: readonly SideBySide[];
}

/** One such version. It is first brought up to date with `had` (against `start`), then merged. */
export interface SideBySide {
  readonly id: string;
  /** Its content's revision: whether it is what the file holds now. */
  readonly revision: string;
  /** What this PC had read or written when that version was made: the merge base. */
  readonly had: string;
  /** The version all writes of that moment started from (`startedFrom`). */
  readonly start: string;
  /**
   * It landed on this PC's write (`had`): merged with that write as the base, so only while the file
   * holds it and what is here still comes from that write.
   */
  readonly landed?: true;
}

/** Writes closer together than this may not have seen each other (by the provider's clock). */
export const SIDE_BY_SIDE_MS = 2 * 60 * 1000;

/**
 * The version that writes made side by side all started from: the newest one, at or before `from`,
 * that is older than the first of them by `SIDE_BY_SIDE_MS`; the oldest stored when there is none.
 * What one of them lacks compared with another isn't something it deleted, so none is a base.
 */
export function startedFrom(
  versions: readonly { readonly modifiedTime: number }[],
  from: number,
): number {
  const first = versions[from + 1]?.modifiedTime;
  if (first === undefined) return from;
  let index = from;
  while (index > 0 && (versions[index]?.modifiedTime ?? 0) > first - SIDE_BY_SIDE_MS) index--;
  return index;
}

/**
 * The version a write was made over: the very one Drive named, or, when it named none, the last with
 * that revision no later than it was then (the same content may have been there before, and may come
 * back). -1: not listed.
 */
export function writtenOver(
  versions: readonly RemoteVersion[],
  mark: Pick<WriteMark, 'from' | 'fromTime' | 'over'>,
): number {
  // Named but not listed (the list is behind, or no longer goes back so far): not known. An older
  // version with the same content isn't it.
  if (mark.over !== undefined) return versions.findIndex((each) => each.id === mark.over);
  let last = -1;
  let then = -1;
  versions.forEach((each, index) => {
    if (each.revision !== mark.from) return;
    last = index;
    if (mark.fromTime === undefined || each.modifiedTime <= mark.fromTime) then = index;
  });
  return then >= 0 ? then : last;
}

/**
 * The versions made at the same moment as this PC's own (at `own`): those between the one it wrote
 * over (at `over`) and it, and the newest one after it when the first after it came right away.
 * `late`: found only after the list moved on; then its own, replaced right away, is one of them.
 * `ours`: this PC's later writes, made knowing this one, which are no such version.
 */
export function madeAtOnce(
  versions: readonly RemoteVersion[],
  over: number,
  own: number,
  { late = false, ours }: { readonly late?: boolean; readonly ours?: ReadonlySet<number> } = {},
): SideBySide[] {
  const mine = versions[own];
  if (over < 0 || over >= own || !mine) return [];
  // Drive checks the content, not the version: the same content put back meanwhile was written over.
  let at = own - 1;
  while (at > over && versions[at]?.revision !== versions[over]?.revision) at--;
  const had = versions[at];
  const start = versions[startedFrom(versions, at)];
  if (!had || !start) return [];
  const out: SideBySide[] = versions
    .slice(at + 1, own)
    .filter((each) => each.revision !== had.revision && each.revision !== mine.revision)
    .map(({ id, revision }) => ({ id, revision, had: had.id, start: start.id }));
  const next = versions[own + 1];
  const last = versions.at(-1);
  if (
    next &&
    last &&
    !ours?.has(own + 1) &&
    next.modifiedTime - mine.modifiedTime < SIDE_BY_SIDE_MS
  )
    out.push(
      late
        ? { id: mine.id, revision: mine.revision, had: had.id, start: start.id }
        : { id: last.id, revision: last.revision, had: mine.id, start: start.id, landed: true },
    );
  return out;
}

type Json = unknown;
type Fields = Record<string, Json>;

const isFields = (value: Json): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b);

/** An array of things with an ID, as a map (`groups.json`'s groups); null for any other array. */
function byId(value: Json): Map<string, Json> | null {
  if (!Array.isArray(value)) return null;
  const out = new Map<string, Json>();
  for (const each of value) {
    const id = isFields(each) ? each['id'] : undefined;
    if (typeof id !== 'string' || out.has(id)) return null;
    out.set(id, each);
  }
  return out;
}

/** The later of two records by a time in them (a number, or an ISO text); this PC's when equal. */
function later(mine: Fields, theirs: Fields, key: string): Fields | null {
  const a = mine[key];
  const b = theirs[key];
  if (typeof a === 'number' && typeof b === 'number') return b > a ? theirs : mine;
  if (typeof a === 'string' && typeof b === 'string') return b > a ? theirs : mine;
  return null;
}

/**
 * Three-way merge of a bookkeeping file's JSON: what only one side changed is taken; changed on
 * both: objects key by key, lists of IDs as members (added on either side, minus what either took
 * out), things with an ID by it, and a record with a time (`at`: a deletion, a flag; `t`: a task's
 * times) whole, the later one. Anything else changed on both sides: this PC's.
 */
export function mergeJson(base: Json, mine: Json, theirs: Json): Json {
  if (same(mine, theirs) || same(base, theirs)) return mine;
  if (same(base, mine)) return theirs;
  if (isFields(mine) && isFields(theirs)) {
    const whole = later(mine, theirs, 'at') ?? later(mine, theirs, 't');
    if (whole) return whole;
    if ('device' in mine && 'size' in mine) return mine;
    const from = isFields(base) ? base : {};
    const out: Fields = {};
    for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const value = mergeJson(from[key], mine[key], theirs[key]);
      if (value !== undefined)
        Object.defineProperty(out, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const from = Array.isArray(base) ? base : [];
    const [b, m, t] = [byId(from), byId(mine), byId(theirs)];
    if (b && m && t && (m.size > 0 || t.size > 0)) {
      const out: Json[] = [];
      for (const id of new Set([...m.keys(), ...t.keys()])) {
        const value = mergeJson(b.get(id), m.get(id), t.get(id));
        if (value !== undefined) out.push(value);
      }
      return out;
    }
    const has = (list: readonly Json[], value: Json): boolean =>
      list.some((each) => same(each, value));
    const out: Json[] = [];
    for (const each of [...(mine as Json[]), ...(theirs as Json[])])
      if (!has(out, each) && (!has(from, each) || (has(mine, each) && has(theirs, each))))
        out.push(each);
    return out;
  }
  return mine ?? theirs;
}
