import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { attachmentNames, linkedTargets } from './engine.js';

/** The regular expressions before they were made linear. */
const ATTACHMENT = /\]\(<?(?:\.\/)?attachments\/([^)\s>]+)>?\)/g;
const LINKED = /\]\(<?(file:\/\/\/[^)\s>]+)>?\)/g;

const PIECES = [
  '](',
  '](attachments/',
  '](<attachments/',
  '](./attachments/',
  '](file:///',
  '](<file:///',
];
const text = fc
  .array(
    fc.constantFrom(
      ...PIECES,
      ']',
      '(',
      '<',
      '>',
      ')',
      '>)',
      ' ',
      '\n',
      'a.png',
      'b%20c',
      '%',
      '/',
      '!',
    ),
    {
      maxLength: 14,
    },
  )
  .map((pieces) => pieces.join(''));

describe('the files a text links to (MEDIA-03, SYNC-01)', () => {
  it('finds them in brackets, bare and beside each other', () => {
    expect(
      attachmentNames('![](attachments/a.png)[b](<./attachments/b%20c.pdf>) [c](attachments/a.png'),
    ).toEqual(['a.png', 'b c.pdf']);
    expect(linkedTargets('[a](file:///C:/a.zip)[b](<file:///C:/b.zip>)[c](file:///C:/c')).toEqual([
      'file:///C:/a.zip',
      'file:///C:/b.zip',
    ]);
  });

  it('finds the same ones as before', () => {
    fc.assert(
      fc.property(text, (value) => {
        const names = [...value.matchAll(ATTACHMENT)].map((match) => {
          try {
            return decodeURIComponent(match[1] ?? '');
          } catch {
            return match[1] ?? '';
          }
        });
        expect(attachmentNames(value)).toEqual(
          [...new Set(names)].filter((name) => name !== '' && !/[/\\]/.test(name)),
        );
        expect(linkedTargets(value)).toEqual([
          ...new Set([...value.matchAll(LINKED)].map((match) => match[1])),
        ]);
      }),
      { numRuns: 20_000 },
    );
  });
});
