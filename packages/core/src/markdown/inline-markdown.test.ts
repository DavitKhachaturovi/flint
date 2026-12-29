import { describe, expect, it } from 'vitest';
import { isOpenableLink, rawOffset, titleHtml, titleLinks, titlePlain } from './inline-markdown.js';

describe('inline markdown in titles (LIST-02, D-52)', () => {
  it('renders bold, italic, strikethrough, code and links', () => {
    expect(titleHtml('**Recover from crashes silently.**')).toBe(
      '<strong>Recover from crashes silently.</strong>',
    );
    expect(titleHtml('fix _this_ and ~~that~~ in `resolve()`')).toBe(
      'fix <em>this</em> and <s>that</s> in <code>resolve()</code>',
    );
    expect(titleHtml('see [the PR](https://dev.azure.com/x/pr/42)')).toBe(
      'see <a href="https://dev.azure.com/x/pr/42">the PR</a>',
    );
    expect(titleHtml('docs at https://example.com/a')).toBe(
      // TASK-10 (D-88): a pasted URL shows its smart title; the URL is its tooltip.
      'docs at <a href="https://example.com/a" title="https://example.com/a">example.com/a</a>',
    );
  });

  it('never renders HTML, dangerous links, or block syntax', () => {
    expect(titleHtml('<img src=x onerror=alert(1)> <b>x</b>')).toBe(
      '&lt;img src=x onerror=alert(1)&gt; &lt;b&gt;x&lt;/b&gt;',
    );
    expect(titleHtml('[click](javascript:alert(1))')).toBe('[click](javascript:alert(1))');
    expect(titleHtml('# not a heading')).toBe('# not a heading');
    expect(titleHtml('- not a list')).toBe('- not a list');
  });

  it("reads Flint's field-opener escapes back as plain brackets", () => {
    expect(titleHtml('use \\[Vec::new] here')).toBe('use [Vec::new] here');
  });

  it('gives plain text for notifications', () => {
    expect(titlePlain('**Call** `Alex` about [the PR](https://x.y/1) ~~today~~')).toBe(
      'Call Alex about the PR today',
    );
    expect(titlePlain('use \\[Vec::new]')).toBe('use [Vec::new]');
  });

  it('lists the links it opens, as the title shows them (MOB-14)', () => {
    expect(
      titleLinks(
        'see [the **PR**](https://x.y/1), https://example.com/a and [again](https://x.y/1)',
      ),
    ).toEqual([
      { label: 'the PR', href: 'https://x.y/1' },
      { label: 'example.com/a', href: 'https://example.com/a' },
    ]);
    expect(titleLinks('[a file](file:///C:/x.exe) `https://x.y/2` nothing')).toEqual([]);
  });

  it('opens only web and mail links', () => {
    expect(isOpenableLink('https://dev.azure.com/x')).toBe(true);
    expect(isOpenableLink('mailto:alex@example.com')).toBe(true);
    expect(isOpenableLink('file:///C:/Windows/system32/calc.exe')).toBe(false);
    expect(isOpenableLink('flint://reminder/done?id=x')).toBe(false);
    expect(isOpenableLink('not a url')).toBe(false);
  });
});

describe('rawOffset: a click in the shown title, in the raw text (D-71)', () => {
  it.each([
    ['plain text', 'plain text', 3, 3],
    ['**bold** move', 'bold move', 2, 4],
    ['**bold** move', 'bold move', 0, 0],
    ['**bold** move', 'bold move', 6, 10],
    ['see [docs](https://x.dev/a) now', 'see docs now', 6, 7],
    ['see [docs](https://x.dev/a) now', 'see docs now', 10, 29],
    ['a \\*literal\\* star', 'a *literal* star', 3, 4],
    ['`code` here', 'code here', 9, 11],
    ['short', 'short', 99, 5],
  ])('%s at %i', (raw, shown, offset, expected) => {
    expect(rawOffset(raw, shown, offset)).toBe(expected);
  });
});
