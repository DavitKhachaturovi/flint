import { setLinkPatterns } from '@flint/core/links';
import { afterEach, describe, expect, it } from 'vitest';
import { noteBlocks, noteParts, spansOf } from './note-blocks';

afterEach(() => setLinkPatterns([]));

describe('a text for the native preview (MOB-06, MOB-09)', () => {
  it('reads headings, lists, checkboxes, code and paragraphs', () => {
    expect(
      noteBlocks(
        '# Plan\n\nWords\n- one\n  - [x] two\n1. three\n```ts\n- [ ] not a task\n```\nend',
      ),
    ).toEqual([
      { kind: 'heading', spans: [{ text: 'Plan' }] },
      { kind: 'text', spans: [{ text: 'Words' }] },
      { kind: 'item', depth: 0, mark: '•', spans: [{ text: 'one' }] },
      { kind: 'item', depth: 1, mark: { done: true }, spans: [{ text: 'two' }] },
      { kind: 'item', depth: 0, mark: '1.', spans: [{ text: 'three' }] },
      { kind: 'code', text: '- [ ] not a task' },
      { kind: 'text', spans: [{ text: 'end' }] },
    ]);
  });

  it('knows pictures, videos, files and what only a PC has', () => {
    const text =
      '![](attachments/a%20b.jpg) after\n![clip](attachments/c.mp4)\n![](attachments/d.pdf)\n![k](file:///C:/Users/x/kazbegi.mp4)';
    expect(noteBlocks(text)).toEqual([
      { kind: 'text', spans: [{ text: 'after' }] },
      { kind: 'file', link: 'attachments/a%20b.jpg', name: 'a b.jpg', type: 'image' },
      { kind: 'file', link: 'attachments/c.mp4', name: 'c.mp4', type: 'video' },
      { kind: 'file', link: 'attachments/d.pdf', name: 'd.pdf', type: 'file' },
      { kind: 'file', link: 'file:///C:/Users/x/kazbegi.mp4', name: 'kazbegi.mp4', type: 'away' },
    ]);
  });

  it('shows links by their titles and keeps the words around them apart', () => {
    setLinkPatterns([{ short: 'AB#{id}', url: 'https://acme.example/items/{id}' }]);
    expect(spansOf('See **this** `x` at https://acme.example/items/12, or AB#7 now')).toEqual([
      { text: 'See ' },
      { text: 'this', bold: true },
      { text: ' ' },
      { text: 'x', code: true },
      { text: ' at ' },
      { text: 'AB#12', href: 'https://acme.example/items/12' },
      { text: ',' },
      { text: ' or ' },
      { text: 'AB#7', href: 'https://acme.example/items/7' },
      { text: ' now' },
    ]);
    expect(spansOf('[the page](https://acme.example)')).toEqual([
      { text: 'the page', href: 'https://acme.example' },
    ]);
  });
});

describe('a text standing in for the editor (MOB-09, D-218)', () => {
  it('knows the blank lines before a block and a heading’s level', () => {
    const parts = noteParts('# One\n\n\ntext\n- item\n\n### Three\n```\n\ncode\n```');
    expect(parts.map(({ block, blank, level }) => [block.kind, blank, level])).toEqual([
      ['heading', 0, 1],
      ['text', 2, 0],
      ['item', 0, 0],
      ['heading', 1, 3],
      ['code', 0, 0],
    ]);
  });
});
