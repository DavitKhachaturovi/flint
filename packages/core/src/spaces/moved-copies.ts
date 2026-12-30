import { allTasks, ID_PATTERN, parseDocument, serializeDocument } from '../format/index.js';
import { atDefaultTime, toDate } from '../time/index.js';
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
  /** SHA-256 of all of it as it moved, your own pins and reminders included. */
  readonly all?: string;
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
    const { to, as, was, all, at } = entry as Record<string, unknown>;
    const time = readTime(at);
    if (typeof to !== 'string' || (to !== PERSONAL_SPACE && !SPACE_ID.test(to)) || time === null)
      continue;
    out.set(id, {
      to,
      at: time,
      ...(typeof as === 'string' && ID_PATTERN.test(as) && { as }),
      ...(typeof was === 'string' && HASH.test(was) && { was }),
      ...(typeof all === 'string' && HASH.test(all) && { all }),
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
export const wholeHash = (text: string): string => sha256(encodeUtf8(text));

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

const words = (title: string): string => title.trim().replace(/\s+/g, ' ');

/**
 * Whether a pin or a reminder still to come in the copy would be gone with it: the task is open there
 * too, has none, and none was taken off it there (`known`: your own file for that space has heard of
 * the field).
 */
function losesFields(
  copy: string,
  moved: string,
  known: (task: string, field: 'pinned' | 'reminder') => boolean,
  now: Date,
): boolean {
  const there = [...allTasks(parseDocument(moved))].map(({ task }) => task);
  return [...allTasks(parseDocument(copy))].some(({ task }) => {
    const { pinned, reminder, muted } = task.line.fields;
    const rings = reminder && !muted && toDate(atDefaultTime(reminder.value)) > now;
    if (task.line.status !== ' ' || (!pinned && !rings)) return false;
    const twin =
      there.find(({ key }) => key === task.key) ??
      there.find(({ line }) => words(line.title) === words(task.line.title));
    if (!twin || twin.line.status !== ' ') return false;
    const { fields } = twin.line;
    return Boolean(
      (pinned && !fields.pinned && !known(twin.key, 'pinned')) ||
      (rings && !fields.reminder && !known(twin.key, 'reminder')),
    );
  });
}

export interface LeftCopy {
  /** The copy that stayed behind, as it is on this device. */
  readonly copy: string;
  /** Where it went, when your own file says so. */
  readonly move?: MovedTo | undefined;
  /** The text of the list where it went, on this device; null: it isn't here. */
  readonly moved: string | null;
  /** It isn't here, but your own drive has it and brings it next. */
  readonly offered?: boolean;
  readonly known?: (task: string, field: 'pinned' | 'reminder') => boolean;
  readonly now: Date;
}

/** Whether the copy that stayed behind may go to the Trash: nothing in it would be missing. */
export function copyMayGo({ copy, move, moved, offered, known, now }: LeftCopy): boolean {
  // As it moved, to the letter: all of it went along.
  const whole = move?.all !== undefined && wholeHash(copy) === move.all;
  if (moved === null) return offered === true && whole;
  if (whole) return true;
  // The very text the space had then, or one that is all there.
  const same = move?.was !== undefined && sharedHash(copy) === move.was;
  if (!same && !hasAll(moved, copy)) return false;
  return !losesFields(copy, moved, known ?? (() => false), now);
}

/** A list may go on from where it went: the last place your own files know of, from space to space. */
export async function followMoves(
  space: string,
  id: string,
  movesOf: (space: string) => Promise<ReadonlyMap<string, MovedTo>>,
): Promise<{ readonly first?: MovedTo; readonly to: string | null; readonly as: string }> {
  const first = (await movesOf(space)).get(id);
  if (!first) return { to: null, as: id };
  let at = { to: first.to, as: first.as ?? id };
  for (let hop = 0; hop < 20 && at.to !== PERSONAL_SPACE; hop++) {
    const next = (await movesOf(at.to)).get(at.as);
    // (`to` the space itself: it came back there, and is there now.)
    if (!next || next.to === at.to) break;
    at = { to: next.to, as: next.as ?? at.as };
  }
  return { first, ...at };
}
