/**
 * Three-way text merge (diff3) for notes, task bodies and non-task text (SYNC-01, D-161 Q5,
 * docs/04 §7). Changes to different lines combine, also when the lines touch; lines both sides added
 * at the same place are both kept, what is on Drive first and nested lines under their own parent
 * (Davit, 11 and 23 Dec 2026: two people typing at the end of a note is no conflict); where both
 * sides changed the same lines, this PC's lines stay and the other side's follow in a conflict
 * callout (never lost, never a copy file).
 */
import { fenceOpen, isFenceClose, type Fence } from '../format/markdown-blocks.js';
import { dominantEol, indentWidth, splitLines } from '../format/lines.js';
import { conflictCallout, type ConflictLabels } from './conflict.js';
import { diffLines, type Hunk } from './diff.js';

export interface TextMergeResult {
  readonly text: string;
  /** How many conflict callouts the merge added. */
  readonly conflicts: number;
}

interface SideHunk extends Hunk {
  readonly side: 'mine' | 'theirs';
  /** What that side has there. */
  readonly lines: readonly string[];
  /** Lines added above or below a line the same side changed, one change in the diff (`parted`). */
  readonly of?: 'above' | 'below';
}

interface Region {
  start: number;
  end: number;
  hunks: SideHunk[];
}

/** The lines one side has where the base has `[start, end)`, given its hunks inside that range. */
function sideLines(
  base: readonly string[],
  side: readonly string[],
  hunks: readonly SideHunk[],
  start: number,
  end: number,
): string[] {
  if (hunks.length === 0) return base.slice(start, end);
  const first = hunks[0] as SideHunk;
  const last = hunks[hunks.length - 1] as SideHunk;
  return side.slice(first.bStart - (first.aStart - start), last.bEnd + (end - last.aEnd));
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * How lines both sides added at one place come together:
 * - `arrival` (one device merges at a time: a write lands only over the copy it read): what is on
 *   Drive first, then this PC's, each nested line under its own parent. The others see this PC's
 *   lines as additions to what they already have.
 * - `agreed` (writes made side by side, D-190 Q9): several devices merge the same two copies at
 *   once, so the order comes from the text itself, as `bothInserted` has it.
 * - `callout` (undo of an agent's change, D-185; a change noted before a stop that may be in this
 *   PC's text already, `SyncEngine.land`): never combined.
 */
export type Combine = 'arrival' | 'agreed' | 'callout';

/** Whether something holds for a line, by what each side added and took out. */
type Once = (line: string) => boolean;

const isBlankLine = (line: string): boolean => line.trim() === '';

/**
 * For a line both sides added at one place. `alike`: both took out the same copies of the base's (a
 * line moved to the same place on both), or none. `once`: so, and each added exactly one copy; it
 * is then there once. Otherwise both stay, so no side ever loses a copy. `moved`: taken out in one
 * place and added in another, by that side.
 */
function copies(
  ground: readonly string[],
  sides: readonly (readonly SideHunk[])[],
): { readonly once: Once; readonly alike: Once; readonly moved: readonly [Once, Once] } {
  const added = new Map<string, number>();
  const removed = new Map<string, string>();
  sides.forEach((hunks, side) => {
    for (const hunk of hunks) {
      for (let at = hunk.aStart; at < hunk.aEnd; at++) {
        const key = `${side} ${ground[at] ?? ''}`;
        removed.set(key, `${removed.get(key) ?? ''} ${at}`);
      }
      for (const line of hunk.lines) {
        const key = `${side} ${line}`;
        added.set(key, (added.get(key) ?? 0) + 1);
      }
    }
  });
  const alike: Once = (line) => removed.get(`0 ${line}`) === removed.get(`1 ${line}`);
  const once: Once = (line) =>
    added.get(`0 ${line}`) === 1 && added.get(`1 ${line}`) === 1 && alike(line);
  const by =
    (side: 0 | 1): Once =>
    (line) =>
      added.has(`${side} ${line}`) && removed.has(`${side} ${line}`);
  return { once, alike, moved: [by(0), by(1)] };
}

/** How many lines both blocks begin with that are there once; a blank one alone is no start. */
function sharedStart(first: readonly string[], second: readonly string[], once: Once): number {
  let same = 0;
  for (let at = 0; at < first.length && first[at] === second[at]; at++) {
    const line = first[at] as string;
    if (isBlankLine(line)) continue;
    if (!once(line)) break;
    same = at + 1;
  }
  return same;
}

/** How many of `above`'s last lines `below` begins with, all there once. */
function repeatedEnd(above: readonly string[], below: readonly string[], once: Once): number {
  for (let length = Math.min(above.length, below.length); length > 0; length--) {
    const lines = below.slice(0, length);
    if (
      sameLines(above.slice(above.length - length), lines) &&
      lines.some((line) => !isBlankLine(line)) &&
      lines.every((line) => isBlankLine(line) || once(line))
    )
      return length;
  }
  return 0;
}

/** Each line's indentation; a blank line has that of the next one, `last` when there is none. */
function depths(lines: readonly string[], last: number): number[] {
  const out: number[] = [];
  let next = last;
  for (let at = lines.length - 1; at >= 0; at--) {
    const line = lines[at] as string;
    if (!isBlankLine(line)) next = indentWidth(line);
    out[at] = next;
  }
  return out;
}

/**
 * `first` whole, then `second`; but lines indented deeper belong to what is above the place, so
 * they come before any line of the other block that is indented less than they are.
 */
function nested(first: readonly string[], second: readonly string[]): string[] {
  const a = depths(first, Infinity);
  const b = depths(second, second.every(isBlankLine) ? -1 : Infinity);
  const out: string[] = [];
  let x = 0;
  let y = 0;
  while (x < first.length && y < second.length) {
    const [here, there] = [a[x] as number, b[y] as number];
    if (there > here) while ((b[y] ?? -Infinity) > here) out.push(second[y++] as string);
    else while ((a[x] ?? -Infinity) >= there) out.push(first[x++] as string);
  }
  return [...out, ...first.slice(x), ...second.slice(y)];
}

/** Two blocks added at one place. `beside`: one of them was part of a change right there. */
function together(
  first: readonly string[],
  second: readonly string[],
  once: Once,
  beside: boolean,
): string[] {
  const same = sharedStart(first, second, once);
  if (same === 0 && beside) {
    const below = repeatedEnd(first, second, once);
    if (below > 0) return [...first, ...second.slice(below)];
    const above = repeatedEnd(second, first, once);
    if (above > 0) return [...second, ...first.slice(above)];
  }
  return [...first.slice(0, same), ...nested(first.slice(same), second.slice(same))];
}

/** How much of two lines is the same at their start and end, 0 to 1; more when one only added to the other. */
function likeness(a: string, b: string): number {
  const most = Math.min(a.length, b.length);
  if (most === 0) return a === b ? 1 : 0;
  let start = 0;
  while (start < most && a[start] === b[start]) start++;
  let end = 0;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const added = start + end === most ? 0.1 : 0;
  return (start + end) / Math.max(a.length, b.length) + added;
}

const MARKER = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)?(?:\[.\][ \t]+)?/;

/** The nearest line above `at` that a line indented by `indent` is under; -1 when none is. */
function parentAt(lines: readonly string[], at: number, indent: number): number {
  for (let above = at - 1; above >= 0; above--) {
    const line = lines[above] as string;
    if (!isBlankLine(line) && indentWidth(line) < indent) return above;
  }
  return -1;
}

const CALLOUT = /^[ \t>]*\[!conflict\]/i;

/** Above this many comparisons a change is left whole. */
const MAX_COMPARED = 10_000;

/**
 * Which line of a change is which line it replaced, as pairs in order: lines indented alike, under
 * the same line, the ones with most in common, never one only moved. The rest was taken out, or
 * added.
 */
function editedLines(
  was: readonly string[],
  now: readonly string[],
  moved: Once,
): [number, number][] {
  const width = now.length + 1;
  const best = new Float64Array((was.length + 1) * width);
  const scores = new Float64Array(was.length * now.length);
  const bare = (line: string): string => line.replace(MARKER, '');
  for (let i = was.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--) {
      const [before, after] = [was[i] as string, now[j] as string];
      const pairs =
        !isBlankLine(before) &&
        !isBlankLine(after) &&
        indentWidth(before) === indentWidth(after) &&
        !moved(before) &&
        !moved(after);
      const score = pairs ? 0.01 + likeness(bare(before), bare(after)) : 0;
      scores[i * now.length + j] = score;
      best[i * width + j] = Math.max(
        pairs ? score + (best[(i + 1) * width + j + 1] ?? 0) : 0,
        best[(i + 1) * width + j] ?? 0,
        best[i * width + j + 1] ?? 0,
      );
    }
  const out: [number, number][] = [];
  const paired = new Map<number, number>();
  for (let i = 0, j = 0; i < was.length && j < now.length;) {
    const score = scores[i * now.length + j] ?? 0;
    const value = best[i * width + j] ?? 0;
    if (score > 0 && value === score + (best[(i + 1) * width + j + 1] ?? 0)) {
      const parent = parentAt(was, i, indentWidth(was[i] as string));
      const under = parentAt(now, j, indentWidth(now[j] as string));
      if (parent < 0 ? under < 0 : paired.get(parent) === under) {
        out.push([i, j]);
        paired.set(i, j);
      }
      i++;
      j++;
    } else if (value === (best[(i + 1) * width + j] ?? 0)) i++;
    else j++;
  }
  return out;
}

/**
 * A change as its parts: the lines it edited, and those it added or took out between them, so what
 * the other side added there joins the added ones, not the edited line.
 */
function parted(hunk: SideHunk, ground: readonly string[], moved: Once): SideHunk[] {
  const was = ground.slice(hunk.aStart, hunk.aEnd);
  const now = hunk.lines;
  if (was.length === 0 || now.length === 0 || was.length * now.length > MAX_COMPARED) return [hunk];
  // Whole too: code, and a callout, which counts the lines above it.
  if ([...was, ...now].some((line) => fenceOpen(line) !== null || CALLOUT.test(line)))
    return [hunk];
  const out: SideHunk[] = [];
  const part = (
    from: number,
    to: number,
    at: number,
    end: number,
    of?: 'above' | 'below',
  ): void => {
    if (from < to || at < end)
      out.push({
        side: hunk.side,
        aStart: hunk.aStart + from,
        aEnd: hunk.aStart + to,
        bStart: hunk.bStart + at,
        bEnd: hunk.bStart + end,
        lines: now.slice(at, end),
        ...(of && { of }),
      });
  };
  let i = 0;
  let j = 0;
  const pairs = editedLines(was, now, moved);
  for (let at = 0; at <= pairs.length;) {
    const [toI, toJ] = pairs[at] ?? [was.length, now.length];
    part(i, i, j, toJ, at > 0 ? 'below' : 'above');
    part(i, toI, toJ, toJ);
    [i, j] = [toI, toJ];
    // Edited lines next to each other are one change, as before.
    while (at < pairs.length && pairs[at]?.[0] === i && pairs[at]?.[1] === j) {
      at++;
      i++;
      j++;
    }
    part(toI, i, toJ, j);
    if (i === toI) break;
  }
  return out;
}

/** Whether a change took out more lines than it left (blank ones don't count). */
function tookOut(hunk: SideHunk, ground: readonly string[]): boolean {
  const written = (lines: readonly string[]): number =>
    lines.filter((line) => !isBlankLine(line)).length;
  return written(ground.slice(hunk.aStart, hunk.aEnd)) > written(hunk.lines);
}

const wordsOf = (item: string): string[] => item.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether a changed line is still the item it was: more than half of its words are there, also ones
 * finished ("cal", "call") or corrected ("tickest", "tickets").
 */
function sameItem(...lines: [string, string]): boolean {
  const [before, now] = lines.map((line) => line.replace(MARKER, '')) as [string, string];
  const [had, has] = [wordsOf(before), wordsOf(now)];
  const kept = had.filter((word) =>
    has.some((other) => other.startsWith(word) || likeness(word, other) >= 0.7),
  );
  return had.length === 0 ? likeness(before, now) >= 0.5 : kept.length * 2 > had.length;
}

/**
 * Whether lines added right under a change would come under another line than they were added
 * under: their parent became another item, or one indented otherwise.
 */
function strayed(added: SideHunk, change: SideHunk, ground: readonly string[]): boolean {
  const was = ground.slice(change.aStart, change.aEnd);
  let least = Infinity;
  for (const line of added.lines) {
    if (isBlankLine(line) || indentWidth(line) >= least) continue;
    least = indentWidth(line);
    const parent = parentAt(was, was.length, least);
    if (parent !== parentAt(change.lines, change.lines.length, least)) return true;
    if (parent < 0) continue;
    if (!sameItem(was[parent] as string, change.lines[parent] as string)) return true;
  }
  return false;
}

/**
 * A region whose changes are at different lines that touch (a line edited here, one added right
 * under it there), or only additions at one place: every change in its place. Null (the callout)
 * when both changed the same lines, when one added lines right under what the other took out or put
 * something else for (their place is gone), or when a code fence is among them (lines could move into or out of code).
 */
function inPlace(ground: readonly string[], region: Region, once: Once): string[] | null {
  for (const hunk of region.hunks) {
    const touched = [...hunk.lines, ...ground.slice(hunk.aStart, hunk.aEnd)];
    if (touched.some((line) => fenceOpen(line) !== null)) return null;
    for (const other of region.hunks) {
      if (other.side === hunk.side) continue;
      const shared = Math.min(hunk.aEnd, other.aEnd) - Math.max(hunk.aStart, other.aStart);
      const inside = hunk.aStart > other.aStart && hunk.aEnd < other.aEnd;
      if (shared > 0 || inside) return null;
      const under = hunk.aStart === hunk.aEnd && other.aEnd === hunk.aStart;
      if (!under || other.aStart === other.aEnd) continue;
      if (tookOut(other, ground) || strayed(hunk, other, ground)) return null;
    }
  }
  const out: string[] = [];
  let last: SideHunk | undefined;
  for (let at = region.start; at <= region.end;) {
    // Added before the line at `at`; then the change of that line itself, or the line as it was.
    const added = (side: 'mine' | 'theirs'): SideHunk | undefined =>
      region.hunks.find((hunk) => hunk.side === side && hunk.aStart === at && hunk.aEnd === at);
    const change = region.hunks.find((hunk) => hunk.aStart === at && hunk.aEnd > at);
    const [mine, theirs] = [added('mine'), added('theirs')];
    if (mine && theirs) {
      // Drive's first; but what this PC wrote on below a line it changed stays with that line.
      const [first, second] = mine.of === 'below' ? [mine, theirs] : [theirs, mine];
      out.push(...together(first.lines, second.lines, once, Boolean(mine.of ?? theirs.of)));
    } else {
      const only = mine ?? theirs;
      let lines = only?.lines ?? [];
      // What the other side's changed lines right above or below hold already.
      if (last && last.side !== only?.side)
        lines = lines.slice(repeatedEnd(last.lines, lines, once));
      if (change && change.side !== only?.side)
        lines = lines.slice(0, lines.length - repeatedEnd(lines, change.lines, once));
      out.push(...lines);
    }
    last = change;
    if (change) {
      out.push(...change.lines);
      at = change.aEnd;
    } else {
      if (at < region.end) out.push(ground[at] as string);
      at++;
    }
  }
  return out;
}

/**
 * Lines both sides added at one place (nothing of the base changed there): both kept, the block
 * whose text sorts first first, so every device builds the same text whichever side it is. Null
 * (the callout, as before) where the line diff could see them otherwise (the S3 merge review):
 * when the blocks share a line other than a blank one, when a line of either is the base's line
 * just before or after the place (a later merge could match it there and double a line), and when
 * either holds a code fence (the order would move lines into or out of code).
 */
function bothInserted(
  mine: readonly string[],
  theirs: readonly string[],
  before: string | undefined,
  after: string | undefined,
): string[] | null {
  const blank = (line: string): boolean => line.trim() === '';
  const theirSet = new Set(theirs.filter((line) => !blank(line)));
  if (mine.some((line) => !blank(line) && theirSet.has(line))) return null;
  for (const block of [mine, theirs]) {
    if (block[0] === after || block[block.length - 1] === before) return null;
    if (block.some((line) => !blank(line) && (line === before || line === after))) return null;
    if (block.some((line) => fenceOpen(line) !== null)) return null;
  }
  const a = mine.join('\n');
  const b = theirs.join('\n');
  return a <= b ? [...mine, ...theirs] : [...theirs, ...mine];
}

/**
 * Merges line arrays. `base` null is a first meeting: the lines both sides have in common act as
 * the base, so only what differs can conflict.
 */
export function mergeLines(
  base: readonly string[] | null,
  mine: readonly string[],
  theirs: readonly string[],
  labels: ConflictLabels,
  combine: Combine = 'arrival',
): { lines: string[]; conflicts: number } {
  if (sameLines(mine, theirs)) return { lines: [...mine], conflicts: 0 };
  let ground: readonly string[];
  if (base === null) {
    // The common lines, in order: what both sides kept of an (unknown) shared start.
    const common: string[] = [];
    let x = 0;
    for (const hunk of diffLines(mine, theirs)) {
      common.push(...mine.slice(x, hunk.aStart));
      x = hunk.aEnd;
    }
    common.push(...mine.slice(x));
    ground = common;
  } else {
    if (sameLines(mine, base)) return { lines: [...theirs], conflicts: 0 };
    if (sameLines(theirs, base)) return { lines: [...mine], conflicts: 0 };
    ground = base;
  }

  const changes = (side: 'mine' | 'theirs', lines: readonly string[]): SideHunk[] =>
    diffLines(ground, lines).map((hunk) => ({
      ...hunk,
      side,
      lines: lines.slice(hunk.bStart, hunk.bEnd),
    }));
  const sides = [changes('mine', mine), changes('theirs', theirs)];
  const { once, alike, moved } = copies(ground, sides);
  // Not at a first meeting: without a base, a line both changed reads as two lines added.
  const arriving = base !== null && combine === 'arrival';
  const hunks = sides
    .flatMap((each, side) =>
      arriving ? each.flatMap((hunk) => parted(hunk, ground, moved[side === 0 ? 0 : 1])) : each,
    )
    .sort((a, b) => a.aStart - b.aStart || a.aEnd - b.aEnd);

  // Hunks that touch the same base lines, or insert where the other changes, form one region.
  const regions: Region[] = [];
  for (const hunk of hunks) {
    const current = regions[regions.length - 1];
    const overlaps =
      current !== undefined &&
      (hunk.aStart < current.end ||
        (hunk.aStart === current.end &&
          (hunk.aStart === hunk.aEnd || current.start === current.end)));
    if (current && overlaps) {
      current.end = Math.max(current.end, hunk.aEnd);
      current.hunks.push(hunk);
    } else {
      regions.push({ start: hunk.aStart, end: hunk.aEnd, hunks: [hunk] });
    }
  }

  const out: string[] = [];
  let fence: Fence | null = null;
  const pending: string[][] = [];
  let conflicts = 0;
  const emit = (line: string): void => {
    out.push(line);
    if (fence === null) {
      fence = fenceOpen(line);
    } else if (isFenceClose(line, fence)) {
      fence = null;
      // A callout can't stand inside a code block (it would be code): it waited for the fence.
      for (const callout of pending.splice(0)) out.push(...callout);
    }
  };

  /** The region with both sides' changes, when they combine without a callout. */
  const combined = (
    region: Region,
    mineLines: readonly string[],
    theirLines: readonly string[],
  ): string[] | null => {
    if (arriving) return inPlace(ground, region, once);
    if (base === null || combine === 'callout') return null;
    return region.start === region.end
      ? bothInserted(mineLines, theirLines, ground[region.start - 1], ground[region.start])
      : null;
  };

  let position = 0;
  for (const region of regions) {
    for (const line of ground.slice(position, region.start)) emit(line);
    const mineHunks = region.hunks.filter((hunk) => hunk.side === 'mine');
    const theirHunks = region.hunks.filter((hunk) => hunk.side === 'theirs');
    const mineLines = sideLines(ground, mine, mineHunks, region.start, region.end);
    const theirLines = sideLines(ground, theirs, theirHunks, region.start, region.end);
    const both =
      mineHunks.length > 0 && theirHunks.length > 0
        ? combined(region, mineLines, theirLines)
        : null;
    // The same lines on both sides are one, but not one that each moved or added from other copies.
    const same =
      sameLines(mineLines, theirLines) &&
      !(both !== null && arriving && region.start === region.end && !mineLines.every(alike));
    if (theirHunks.length === 0 || same) {
      for (const line of mineLines) emit(line);
    } else if (mineHunks.length === 0) {
      for (const line of theirLines) emit(line);
    } else if (both !== null) {
      for (const line of both) emit(line);
    } else {
      conflicts++;
      for (const line of mineLines) emit(line);
      if (fence === null) {
        out.push(...conflictCallout(theirLines, mineLines.length, labels));
      } else {
        pending.push(conflictCallout(theirLines, null, labels));
      }
    }
    position = region.end;
  }
  for (const line of ground.slice(position)) emit(line);
  // An unclosed fence runs to the end of the text: the callouts go after it.
  for (const callout of pending) out.push(...callout);
  return { lines: out, conflicts };
}

/**
 * Merges three texts. Line endings: unchanged sides come back byte for byte; a real merge uses this
 * PC's most common line ending, BOM and final line break.
 */
/** A line without callout quoting, its indentation kept; null for a callout's own and blank ones. */
function bareLine(line: string): string | null {
  const bare = line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trimEnd();
  return bare === '' || bare.startsWith('[!conflict]') || bare === '(deleted these lines)'
    ? null
    : bare;
}

function tally(lines: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of lines) {
    const bare = bareLine(line);
    if (bare !== null) out.set(bare, (out.get(bare) ?? 0) + 1);
  }
  return out;
}

/**
 * Whether `mine` already holds everything `theirs` changed since `base`: each line it added (also
 * inside a conflict callout), none it took out. Used only where writes made side by side are merged
 * back (D-190 Q9), and only instead of a conflict: several devices may do so at once, and merging
 * their results as if each were new would put callouts inside callouts. It says nothing of order.
 */
export function alreadyHolds(
  base: readonly string[],
  mine: readonly string[],
  theirs: readonly string[],
): boolean {
  const [b, m, t] = [tally(base), tally(mine), tally(theirs)];
  for (const line of new Set([...b.keys(), ...t.keys()])) {
    const [was, here, there] = [b.get(line) ?? 0, m.get(line) ?? 0, t.get(line) ?? 0];
    if (there > was ? here < there : there < was && here > there) return false;
  }
  return true;
}

/**
 * In such a merge: the side that already holds the other's changes; when both do, the same one on
 * every device. Null when neither does.
 */
export function holdingSide(
  base: readonly string[],
  mine: readonly string[],
  theirs: readonly string[],
): 'mine' | 'theirs' | null {
  const here = alreadyHolds(base, mine, theirs);
  const there = alreadyHolds(base, theirs, mine);
  if (here && there) return mine.join('\n') <= theirs.join('\n') ? 'mine' : 'theirs';
  return here ? 'mine' : there ? 'theirs' : null;
}

export function mergeText(
  base: string | null,
  mine: string,
  theirs: string,
  labels: ConflictLabels,
  combine: Combine = 'arrival',
): TextMergeResult {
  if (mine === theirs) return { text: mine, conflicts: 0 };
  if (base !== null && mine === base) return { text: theirs, conflicts: 0 };
  if (base !== null && theirs === base) return { text: mine, conflicts: 0 };
  const bom = mine.startsWith('﻿');
  const strip = (text: string): string => (text.startsWith('﻿') ? text.slice(1) : text);
  const mineLines = splitLines(strip(mine));
  const texts = (text: string): string[] => splitLines(strip(text)).map((line) => line.text);
  const finalNewline =
    mineLines.length === 0 || (mineLines[mineLines.length - 1]?.eol ?? '') !== '';
  const merged = mergeLines(
    base === null ? null : texts(base),
    mineLines.map((line) => line.text),
    texts(theirs),
    labels,
    combine,
  );
  const eol = dominantEol(mineLines);
  let text = merged.lines.join(eol);
  if (finalNewline && merged.lines.length > 0) text += eol;
  return { text: (bom ? '﻿' : '') + text, conflicts: merged.conflicts };
}
