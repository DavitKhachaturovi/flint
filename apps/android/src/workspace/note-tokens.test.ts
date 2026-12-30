import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { filesOf, HEADING, ITEM, tokensOf, withoutFiles } from './note-tokens';

/** The expressions these replace: right, but quadratic on one long line. */
const TOKENS =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+)/g;
const FILE = /!\[[^\]\n]*\]\(<?([^)\n>]+?)>?\)/g;
const OLD_HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const OLD_ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;

const oldTokens = (text: string): unknown[] =>
  [...text.matchAll(TOKENS)].map((match) => {
    const [whole, , code, bold, under, label, href, url] = match;
    const place = { from: match.index, to: match.index + whole.length };
    if (code !== undefined) return { ...place, kind: 'code', text: code };
    if (label !== undefined) return { ...place, kind: 'link', text: label, href };
    return url !== undefined
      ? { ...place, kind: 'url', text: url }
      : { ...place, kind: 'bold', text: bold ?? under };
  });
const oldFiles = (text: string): unknown[] =>
  [...text.matchAll(FILE)].map((match) => ({
    from: match.index,
    to: match.index + match[0].length,
    link: match[1],
  }));

/** Few pieces, all of them marks or what ends one, so that they meet in every way. */
const texts = (...pieces: string[]): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...pieces), { maxLength: 24 }).map((all) => all.join(''));
const BREAKS = ['\n', '\r', '\u2028'];
const RUNS = { numRuns: 5_000 };

describe('the preview’s tokens are those of the expressions they replace (D-30)', () => {
  it('code: runs of backticks', () => {
    fc.assert(
      fc.property(texts('`', '`', '``', '```', 'a', ' ', '\n', '\u2028'), (text) => {
        expect(tokensOf(text)).toEqual(oldTokens(text));
      }),
      RUNS,
    );
  });

  it('bold, links and addresses, with code between them', () => {
    const marks = ['*', '**', '_', '__', '`', '[', ']', '(', ')', '](', '!', '<', 'https://'];
    fc.assert(
      fc.property(texts(...marks, 'a', ' ', ...BREAKS), (text) => {
        expect(tokensOf(text)).toEqual(oldTokens(text));
      }),
      RUNS,
    );
  });

  it('pictures and files, and the line without them', () => {
    fc.assert(
      fc.property(texts('![', '!', '[', ']', '](', '(', ')', '<', '>', 'a', ' ', '\n'), (text) => {
        const files = filesOf(text);
        expect(files).toEqual(oldFiles(text));
        expect(withoutFiles(text, files)).toBe(text.replace(FILE, ''));
      }),
      RUNS,
    );
  });

  it('headings and list items', () => {
    const marks = ['#', '-', '*', '1', '.', ')', '[ ]', '[x]', '[', ']'];
    const line = fc
      .tuple(
        fc.constantFrom('', '#', '-', '1.', '- [x]'),
        texts(...marks, 'a', ' ', '\t', ...BREAKS),
      )
      .map((parts) => parts.join(''));
    fc.assert(
      fc.property(line, (text) => {
        expect(HEADING.exec(text)).toEqual(OLD_HEADING.exec(text));
        expect(ITEM.exec(text)).toEqual(OLD_ITEM.exec(text));
      }),
      RUNS,
    );
  });
});
