import { diffLines } from '@flint/core/sync';

/** One stretch of a text replaced (positions in the old text). */
export interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** A stretch replaced, without the start and end both have in common. */
function trimmed(at: number, before: string, after: string): TextChange[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  if (start === before.length && start === after.length) return [];
  return [
    {
      from: at + start,
      to: at + before.length - end,
      insert: after.slice(start, after.length - end),
    },
  ];
}

/** The pieces of `after` that differ from `before`, compared part by part from `at` on. */
function compared(
  at: number,
  before: readonly string[],
  after: readonly string[],
  pair: (at: number, before: string, after: string) => TextChange[],
): TextChange[] {
  const starts = [at];
  for (const part of before) starts.push((starts.at(-1) ?? at) + part.length);
  return diffLines(before, after).flatMap(({ aStart, aEnd, bStart, bEnd }) => {
    // As many parts as before: each is taken for the one in its place, changed.
    if (aEnd - aStart === bEnd - bStart)
      return before
        .slice(aStart, aEnd)
        .flatMap((part, index) =>
          pair(starts[aStart + index] ?? at, part, after[bStart + index] ?? ''),
        );
    return trimmed(
      starts[aStart] ?? at,
      before.slice(aStart, aEnd).join(''),
      after.slice(bStart, bEnd).join(''),
    );
  });
}

const MANY_WORDS = 400;
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const words = (line: string): string[] => line.match(/\||\s+|[^\s|]+/g) ?? [];

/**
 * D-200: what turns `before` into `after`, as separate small changes: line by line, and inside a
 * changed line word by word (a table's pipes are words). So a caret between two changes stays
 * where it was; as one change from the first difference to the last, it was thrown to its start
 * (typing in a table's cell went on in the table's first one).
 */
export function textChanges(before: string, after: string): TextChange[] {
  return compared(0, lines(before), lines(after), (at, from, to) => {
    const [was, is] = [words(from), words(to)];
    // A line of a whole page, rewritten: as one change, or comparing it would hold the window up.
    return was.length > MANY_WORDS || is.length > MANY_WORDS
      ? trimmed(at, from, to)
      : compared(at, was, is, trimmed);
  });
}
