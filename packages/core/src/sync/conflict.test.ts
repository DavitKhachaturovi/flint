import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { conflictCallout, findConflicts } from './conflict.js';

/** The one regular expression the header's reader replaced. */
const HEADER =
  /^ {0,3}>[ \t]?\[!conflict\][ \t]*Also changed (?:by (.+?) )?on (.+?), (\d{1,2} [A-Za-z]{3} \d{1,2}:\d{2})[ \t]*(?:\((.*)\))?[ \t]*$/i;

const PIECES = [
  ...[
    '> [!conflict] Also changed ',
    '>\t[!CONFLICT]\t also Changed ',
    '   >[!conflict]Also changed ',
  ],
  ...[
    'by ',
    'By ',
    'on ',
    ' on ',
    ' ON ',
    'Sam',
    'WORK-PC',
    'a',
    ',',
    ', ',
    ' ',
    '\t',
    '\n',
    '\r',
    '\u2028',
    '\u2029',
  ],
  ...['10 Nov 14:02', ', 10 Nov 14:02', ', 1 Jan 9:05', ', 1 Jan 9:050', '(', ')', ' (', '()', 'İ'],
  ...["(the 2 lines above are WORK-PC's)", '(WORK-PC deleted these lines)'],
];

const noise = fc
  .array(fc.constantFrom(...PIECES), { maxLength: 2 })
  .map((pieces) => pieces.join(''));
const by = fc.constantFrom('', 'by Sam ', 'By a on ');
const on = fc.constantFrom('on ', 'on PC', ' on WORK-PC');
const time = fc.constantFrom(', 10 Nov 14:02', ', 1 jan 9:05 ');
const where = fc.constantFrom('', '(', ')', "(the 2 lines above are WORK-PC's)");

describe('the conflict callout’s header (SYNC-01)', () => {
  it('reads what is written, with and without a person', () => {
    for (const person of [undefined, 'Nino', 'Nino on call'])
      for (const theirs of ['NINO-PC', 'PC, 2', 'on (old)']) {
        const labels = { mine: 'WORK-PC', theirs, when: '10 Nov 14:02' };
        const lines = conflictCallout(
          ['x'],
          2,
          person === undefined ? labels : { ...labels, person },
        );
        const [block] = findConflicts(['one', 'two', ...lines]);
        expect(block).toMatchObject({
          start: 2,
          when: '10 Nov 14:02',
          mine: 'WORK-PC',
          mineCount: 2,
        });
        // (A name with " on " in it ends at the first one, as it always did.)
        if (person !== 'Nino on call')
          expect(block).toMatchObject({ person: person ?? null, theirs });
      }
  });

  it('reads every line as the regular expression did', () => {
    let read = 0;
    fc.assert(
      fc.property(
        fc.constantFrom(...PIECES.slice(0, 3)),
        // The parts of a header in their order, with others in between.
        fc.tuple(noise, by, noise, on, noise, time, noise, where, noise),
        (start, pieces) => {
          const line = start + pieces.join('');
          const match = HEADER.exec(line);
          const [block] = findConflicts([line]);
          expect(block && [block.person, block.theirs, block.when]).toEqual(
            match ? [match[1] ?? null, match[2], match[3]] : undefined,
          );
          // What the parenthesis says shows in whose version it names.
          const where = match?.[4] ?? '';
          const named =
            /^(?:the \d+ lines? above (?:is|are) (.+)'s|(.+) deleted these lines)$/i.exec(where);
          if (block) expect(block.mine).toBe(named ? (named[1] ?? named[2]) : null);
          if (match) read += 1;
        },
      ),
      { numRuns: 20_000 },
    );
    expect(read).toBeGreaterThan(100);
  });
});
