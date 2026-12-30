import { describe, it } from 'vitest';
import { expectLinear } from '../../../../packages/core/test/scaling';
import { noteParts, spansOf } from './note-blocks';

/** The shapes on which the preview took time quadratic in the length of one line (D-30). */
const N = 20_000;
const CASES: [string, (size: number) => string, (text: string) => unknown][] = [
  ['a run of "["', (n) => '['.repeat(n), spansOf],
  ['links with no end', (n) => '[a](b'.repeat(n / 5), spansOf],
  ['a run of backticks, then a letter', (n) => `${'`'.repeat(n)}a`, spansOf],
  // Each run is longer than all after it: the longest one after it is what counts.
  ['shorter and shorter runs of backticks', shorterRuns, spansOf],
  ['bold with no end', (n) => '**a __b'.repeat(n / 7), spansOf],
  ['a pasted log', (n) => 'a[1] "https://a.example/b" `c` {"d":[2]} '.repeat(n / 42), spansOf],
  ['pictures with no name’s end', (n) => '!['.repeat(n / 2), noteParts],
  ['pictures with no end', (n) => '![]('.repeat(n / 4), noteParts],
  ['a heading of tabs, then U+2028', (n) => `#${'\t'.repeat(n)}a\u2028b`, noteParts],
  ['an item of tabs, then U+2028', (n) => `-${'\t'.repeat(n)}a\u2028b`, noteParts],
  ['a task of tabs, then U+2028', (n) => `- [x]${'\t'.repeat(n)}a\u2028b`, noteParts],
];

function shorterRuns(size: number): string {
  let text = '';
  for (let run = Math.floor(Math.sqrt(size * 2)); run > 0; run--) text += `${'`'.repeat(run)}a`;
  return text;
}

describe('the preview reads a long line in time proportional to its length (MOB-06)', () => {
  for (const [name, make, run] of CASES)
    it(name, () => {
      expectLinear(make, (text) => void run(text), N);
    });
});
