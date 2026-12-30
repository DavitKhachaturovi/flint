import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { outline } from '../agents/text.js';
import { withoutEndPunctuation } from '../links/link-patterns.js';
import { fromBase64url } from '../microsoft/base64url.js';

const from = (...pieces: string[]): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...pieces), { maxLength: 12 }).map((each) => each.join(''));

describe('ends trimmed in one pass read as the regular expressions did', () => {
  it('a web address without its end punctuation (TASK-10)', () => {
    expect(withoutEndPunctuation('https://example.com/a?b=1).!')).toBe(
      'https://example.com/a?b=1)',
    );
    fc.assert(
      fc.property(from('.', ',', ';', ':', '!', '?', 'a', '/', ' ', '\n'), (url) => {
        expect(withoutEndPunctuation(url)).toBe(url.replace(/[.,;:!?]+$/, ''));
      }),
    );
  });

  it('a heading without its closing marks (AGENT-01)', () => {
    expect(outline('# Plan ##\n##\t C# \n###\n#### #')).toEqual([
      { line: 1, level: 1, text: 'Plan' },
      { line: 2, level: 2, text: 'C' },
      { line: 4, level: 4, text: '' },
    ]);
    fc.assert(
      fc.property(from('#', '##', ' ', '\t', 'a', 'C#', '\u2028', '\u00a0'), (line) => {
        const old = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(line);
        expect(outline(line).map((each) => [each.level, each.text])).toEqual(
          old ? [[old[1]?.length, old[2]]] : [],
        );
      }),
      { numRuns: 10_000 },
    );
  });

  it('base64 with or without its padding (D-223)', () => {
    expect(fromBase64url('YQ==')).toBe('a');
    expect(fromBase64url('Y=Q=')).toBeNull();
  });
});
