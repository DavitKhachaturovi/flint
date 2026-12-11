/**
 * D-190 Q15 (S3c, docs/04 §9): a space's `removed.json`, the lists and notes a member took out of
 * the space: `{ "flint": 1, "removed": { "<list ID>": { "how": "unshared", "at": <ms>, "by":
 * "<address>" } } }`. Every copy of the space drops such a list, whatever was edited meanwhile;
 * each other member keeps their own copy, detached (it stays where it is and stops syncing), never
 * in Trash. Copies merge per list ID, the later `at` winning; records are kept (never expired), so a
 * member back after months never brings the list back. Written by other people's Flint: checked,
 * plain text only.
 */
import { ID_PATTERN } from '../format/fields.js';
import { isSafeLabel } from './untrusted-names.js';

export interface SpaceRemoval {
  readonly how: 'unshared';
  /** When it was taken out (ms). */
  readonly at: number;
  /** Who took it out (their account's address; `people.json` names them). */
  readonly by: string;
}

/** At most this many records are kept, the newest (a list moved out of a space at a time). */
const MAX_RECORDS = 10_000;
const LABEL_MAX = 320;

export function readSpaceRemoved(
  source: string | undefined,
  /** Another copy's upload time (ms): no record in it is later. */
  notAfter?: number,
): Map<string, SpaceRemoval> {
  const out = new Map<string, SpaceRemoval>();
  let data: unknown;
  try {
    data = source === undefined ? null : JSON.parse(source);
  } catch {
    return out;
  }
  const removed =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['removed'] : null;
  if (typeof removed !== 'object' || removed === null || Array.isArray(removed)) return out;
  for (const [id, value] of Object.entries(removed as Record<string, unknown>)) {
    if (!ID_PATTERN.test(id) || typeof value !== 'object' || value === null) continue;
    const { how, at, by } = value as Record<string, unknown>;
    if (how !== 'unshared' || typeof at !== 'number' || !Number.isFinite(at)) continue;
    if (typeof by !== 'string' || by.length > LABEL_MAX || !isSafeLabel(by)) continue;
    out.set(id, {
      how,
      at: notAfter !== undefined ? Math.min(at, notAfter) : at,
      by: by.toLowerCase(),
    });
  }
  if (out.size <= MAX_RECORDS) return out;
  // Too many: the newest are kept (never the first by ID, which a copy could fill with junk).
  return new Map([...out].sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_RECORDS));
}

export function writeSpaceRemoved(removed: ReadonlyMap<string, SpaceRemoval>): string {
  const out: Record<string, SpaceRemoval> = {};
  for (const id of [...removed.keys()].sort()) {
    const record = removed.get(id);
    if (record) out[id] = { how: record.how, at: record.at, by: record.by };
  }
  return `${JSON.stringify({ flint: 1, removed: out }, null, 2)}\n`;
}

/** Two copies as one: per list ID, the later record (the same either way round). */
export function mergeSpaceRemoved(
  a: ReadonlyMap<string, SpaceRemoval>,
  b: ReadonlyMap<string, SpaceRemoval>,
): Map<string, SpaceRemoval> {
  const out = new Map(a);
  for (const [id, record] of b) {
    const known = out.get(id);
    if (!known || record.at > known.at || (record.at === known.at && record.by > known.by))
      out.set(id, record);
  }
  return out;
}

/** The file with these lists taken out by `by` at `at` (records already there are kept). */
export function withUnshared(
  source: string | undefined,
  ids: readonly string[],
  by: string,
  at: number,
): string {
  const removed = readSpaceRemoved(source);
  for (const id of ids)
    if (ID_PATTERN.test(id) && !removed.has(id))
      removed.set(id, { how: 'unshared', at, by: by.toLowerCase() });
  return writeSpaceRemoved(removed);
}
