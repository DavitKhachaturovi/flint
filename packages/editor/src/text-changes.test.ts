import { ChangeSet, Text } from '@codemirror/state';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { textChanges } from './text-changes.js';

const apply = (before: string, after: string): { set: ChangeSet; text: string } => {
  const doc = Text.of(before.split('\n'));
  const set = ChangeSet.of(textChanges(before, after) as { from: number }[], doc.length);
  return { set, text: set.apply(doc).toString() };
};

describe('a text changed from outside, in small changes (D-200)', () => {
  it('makes exactly the new text, whatever the two are', () => {
    const line = fc.stringMatching(/^[ab|# é\u10D0-]{0,8}$/);
    const text = fc.array(line, { maxLength: 9 }).map((lines) => lines.join('\n'));
    fc.assert(
      fc.property(text, text, (before, after) => {
        expect(apply(before, after).text).toBe(after);
      }),
      { numRuns: 2000 },
    );
  });

  it('leaves what lies between two changes, and the caret in it, where it is', () => {
    const before = 'Intro.\n\n| a | b |\n| - | - |\n| 1 | here |\n\nEnd.';
    const at = before.indexOf('here') + 2;
    for (const after of [
      before.replace('Intro.', 'Intro, longer.').replace('End.', 'The end.'),
      before.replace('| a |', '| first |').replace('| 1 |', '| one |'),
      // A column on the left, a row above.
      '| new '.concat(before.slice(8)).replace('| - |', '| - | - |').replace('| 1 |', '| 0 | 1 |'),
      before.replace('| 1 |', '| x | y |\n| 1 |'),
    ]) {
      const { set, text } = apply(before, after);
      expect(text).toBe(after);
      const now = set.mapPos(at);
      expect(text.slice(now - 2, now + 2)).toBe('here');
    }
  });
});
