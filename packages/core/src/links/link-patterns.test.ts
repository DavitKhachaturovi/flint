import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compileLinkPatterns,
  findShortForms,
  knownLinks,
  setLinkPatterns,
  type FoundLink,
} from './link-patterns.js';

const PATTERNS = [
  { short: 'A-{id}', url: 'https://a.example/{id}' },
  { short: '{name}-1', url: 'https://b.example/{name}', kinds: { name: 'word' } },
  { short: '{id}-A', url: 'https://c.example/{id}' },
] as const;

afterEach(() => setLinkPatterns([]));

describe('short forms and known links, each looked at once (NOTE-07, D-105)', () => {
  const texts = fc
    .array(fc.constantFrom('A', '-', '1', '2', ' ', 'A-1', '1-A', 'https://a.example/1 '), {
      maxLength: 24,
    })
    .map((all) => all.join(''));

  it('an earlier pattern’s short form wins over one that overlaps it', () => {
    fc.assert(
      fc.property(texts, fc.shuffledSubarray([...PATTERNS]), (text, patterns) => {
        const compiled = compileLinkPatterns(patterns);
        const all: Omit<FoundLink, 'href'>[] = [];
        for (const { shortForm } of compiled)
          for (const { 0: short, index: from } of text.matchAll(shortForm)) {
            const to = from + short.length;
            if (!all.some((other) => from < other.to && to > other.from))
              all.push({ from, to, text: short });
          }
        const found = findShortForms(text, compiled);
        expect(found.map(({ from, to, text: short }) => ({ from, to, text: short }))).toEqual(
          all.sort((a, b) => a.from - b.from),
        );
      }),
      { numRuns: 3_000 },
    );
  });

  it('a label is known once, with its first link', () => {
    setLinkPatterns([PATTERNS[0]]);
    expect(knownLinks('A-2 https://a.example/1 A-1 A-2 A-3')).toEqual([
      { label: 'A-1', href: 'https://a.example/1' },
      { label: 'A-2', href: 'https://a.example/2' },
      { label: 'A-3', href: 'https://a.example/3' },
    ]);
  });
});
