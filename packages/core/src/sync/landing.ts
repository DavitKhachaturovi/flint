/**
 * A crash between writing a merged text here and noting it as the merge base (SYNC-01, SPACE-02,
 * docs/04 §7): both texts are noted before the write, so the next run can tell whether it landed.
 */
import { splitLines } from '../format/lines.js';
import { diffLines } from './diff.js';

const linesOf = (text: string): string[] => splitLines(text).map((line) => line.text);
const wordsOf = (text: string): Set<string> => new Set(text.match(/[\p{L}\p{N}]+/gu) ?? []);

function changes(from: readonly string[], to: readonly string[]): number {
  return diffLines(from, to).reduce(
    (sum, hunk) => sum + hunk.aEnd - hunk.aStart + hunk.bEnd - hunk.bStart,
    0,
  );
}

/**
 * Whether the text here now comes from `written`, not from what was here `before`; it may have been
 * typed in since. Told by the words `written` brought or took out: most of them so here, it does;
 * none, it doesn't. In between: by which text it is nearer to, line by line. In doubt it doesn't,
 * as what arrived may then be there twice, but is never taken for deleted here.
 */
export function comesFrom(now: string, written: string, before: string): boolean {
  if (now === written) return true;
  if (now === before) return false;
  const [has, brought, had] = [wordsOf(now), wordsOf(written), wordsOf(before)];
  const signs = [
    ...[...brought].filter((word) => !had.has(word)).map((word) => has.has(word)),
    ...[...had].filter((word) => !brought.has(word)).map((word) => !has.has(word)),
  ];
  const landed = signs.filter(Boolean).length;
  if (signs.length > 0 && landed === 0) return false;
  if (landed * 2 > signs.length) return true;
  const [here, after, first] = [linesOf(now), linesOf(written), linesOf(before)];
  const [near, far] = [changes(after, here), changes(first, here)];
  if (near !== far) return near < far;
  return landed > 0 && landed * 2 === signs.length;
}
