import { ID_PATTERN, parseDocument, serializeDocument } from '../format/index.js';
import { splitPersonal } from './personal.js';
import { sha256 } from './sha256.js';
import { PERSONAL_SPACE, SPACE_ID } from './space-file.js';
import { encodeUtf8 } from '../sync/utf8.js';

/**
 * D-224 Q5, between spaces: a list you took out of a space leaves a copy with everyone in it, your own
 * other devices included. Where it went is in your `.flintmine` for that space, which only your devices
 * read; there the old copy goes to the Trash once the list is where it went, and only when nothing in
 * the copy would be missing there. The others in the space keep theirs.
 */
export interface MovedTo {
  /** The space it went to, `personal` for your own lists; the space itself: it came back. */
  readonly to: string;
  /** Its ID there, when it got a new one. */
  readonly as?: string;
  /** SHA-256 of its text as the space last had it (without anyone's own fields). */
  readonly was?: string;
  /** An ISO time; the later of two wins. */
  readonly at: string;
}

const HASH = /^[0-9a-f]{64}$/;
/** As the entries of tasks that are gone. */
export const MOVED_KEEP_DAYS = 90;

/** Reads what a file says of them; `readTime` bounds a time that lies ahead. */
export function readMoved(
  value: unknown,
  readTime: (at: unknown) => string | null,
): Map<string, MovedTo> {
  const out = new Map<string, MovedTo>();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!ID_PATTERN.test(id) || typeof entry !== 'object' || entry === null) continue;
    const { to, as, was, at } = entry as Record<string, unknown>;
    const time = readTime(at);
    if (typeof to !== 'string' || (to !== PERSONAL_SPACE && !SPACE_ID.test(to)) || time === null)
      continue;
    out.set(id, {
      to,
      at: time,
      ...(typeof as === 'string' && ID_PATTERN.test(as) && { as }),
      ...(typeof was === 'string' && HASH.test(was) && { was }),
    });
  }
  return out;
}

/** The later of each; at the same time the one that sorts later, so that every device agrees. */
export function mergeMoved(
  a: ReadonlyMap<string, MovedTo>,
  b: ReadonlyMap<string, MovedTo>,
): Map<string, MovedTo> {
  const out = new Map(a);
  for (const [id, entry] of b) {
    const own = out.get(id);
    const diff = own ? Date.parse(entry.at) - Date.parse(own.at) : 1;
    if (diff > 0 || (diff === 0 && JSON.stringify(entry) > JSON.stringify(own))) out.set(id, entry);
  }
  return out;
}

/** A list's text as the others in a space have it. */
export const sharedText = (text: string): string =>
  serializeDocument(splitPersonal(parseDocument(text)).shared);

export const sharedHash = (text: string): string => sha256(encodeUtf8(sharedText(text)));

const HEADER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/** What it says, line by line; without the IDs, which a list that comes back gets anew. */
const linesOf = (text: string): string[] =>
  sharedText(text)
    .replace(HEADER, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s*\[id::[^\]]*\]/g, '').trim())
    .filter((line) => line !== '');

/** Whether every line of the old copy is in the moved list, as often as it is there. */
function hasAll(moved: string, copy: string): boolean {
  const count = new Map<string, number>();
  for (const line of linesOf(moved)) count.set(line, (count.get(line) ?? 0) + 1);
  return linesOf(copy).every((line) => {
    const left = count.get(line) ?? 0;
    count.set(line, left - 1);
    return left > 0;
  });
}

/**
 * Whether the copy that stayed behind may go to the Trash. `moved`: the text of the list where it went,
 * on this device; null: it isn't here, but your own drive has it and brings it next (`offered`).
 */
export function copyMayGo(
  copy: string,
  move: MovedTo | undefined,
  moved: string | null,
  offered = false,
): boolean {
  // The very text the space had when it was taken out: all of it went along.
  const same = move?.was !== undefined && sharedHash(copy) === move.was;
  if (moved === null) return offered && same;
  return same || hasAll(moved, copy);
}
