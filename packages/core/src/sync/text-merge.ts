/**
 * Three-way text merge (diff3) for notes, task bodies and non-task text (SYNC-01, D-161 Q5,
 * docs/04 §7). Changes to different lines combine; lines both sides added at the same place are
 * both kept, in an order every device agrees on (Davit, 11 Dec 2026: two people typing at the end
 * of a note is no conflict); where both sides changed the same lines, this PC's lines stay and the
 * other side's follow in a conflict callout (never lost, never a copy file).
 */
import { fenceOpen, isFenceClose, type Fence } from '../format/markdown-blocks.js';
import { dominantEol, splitLines } from '../format/lines.js';
import { conflictCallout, type ConflictLabels } from './conflict.js';
import { diffLines, type Hunk } from './diff.js';

export interface TextMergeResult {
  readonly text: string;
  /** How many conflict callouts the merge added. */
  readonly conflicts: number;
}

interface SideHunk extends Hunk {
  readonly side: 'mine' | 'theirs';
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
  /** Lines both sides added at one place combined (sync); false keeps the callout (agent undo). */
  combine = true,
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

  const hunks: SideHunk[] = [
    ...diffLines(ground, mine).map((hunk): SideHunk => ({ ...hunk, side: 'mine' })),
    ...diffLines(ground, theirs).map((hunk): SideHunk => ({ ...hunk, side: 'theirs' })),
  ].sort((a, b) => a.aStart - b.aStart || a.aEnd - b.aEnd);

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

  let position = 0;
  for (const region of regions) {
    for (const line of ground.slice(position, region.start)) emit(line);
    const mineHunks = region.hunks.filter((hunk) => hunk.side === 'mine');
    const theirHunks = region.hunks.filter((hunk) => hunk.side === 'theirs');
    const mineLines = sideLines(ground, mine, mineHunks, region.start, region.end);
    const theirLines = sideLines(ground, theirs, theirHunks, region.start, region.end);
    if (theirHunks.length === 0 || sameLines(mineLines, theirLines)) {
      for (const line of mineLines) emit(line);
    } else if (mineHunks.length === 0) {
      for (const line of theirLines) emit(line);
    } else if (
      combine &&
      base !== null &&
      region.start === region.end &&
      bothInserted(mineLines, theirLines, ground[region.start - 1], ground[region.start]) !== null
    ) {
      // Both added lines here, neither changed the base's: both kept (Davit, 11 Dec 2026). Not at
      // a first meeting: without a base, a line both changed reads as two lines added.
      for (const line of bothInserted(
        mineLines,
        theirLines,
        ground[region.start - 1],
        ground[region.start],
      ) ?? [])
        emit(line);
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
  /** See `mergeLines`: false keeps the callout for lines both added at one place. */
  combine = true,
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
