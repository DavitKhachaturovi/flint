import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { countText, endFind, findAgain, findInNote, findText } from './find.js';

/** What the find commands use of a view, without a page. */
class TestView {
  state: EditorState;
  readonly root = { activeElement: null };
  constructor(doc: string, at = 0) {
    this.state = EditorState.create({ doc, selection: { anchor: at }, extensions: findInNote() });
  }
  readonly plugin = (): null => null;
  dispatch(...specs: TransactionSpec[]): void {
    this.state = this.state.update(...specs).state;
  }
}
const viewOf = (doc: string, at = 0): EditorView & TestView =>
  new TestView(doc, at) as unknown as EditorView & TestView;
const at = (view: TestView): readonly [number, number] => [
  view.state.selection.main.from,
  view.state.selection.main.to,
];

describe('find with the app’s own bar (NAV-06, MOB-15)', () => {
  const TEXT = 'one line, two lines, three lines';

  it('keeps the match while typing goes on, and goes to the next when it no longer fits', () => {
    const view = viewOf(TEXT);
    findText(view, 'li');
    expect(at(view)).toEqual([4, 6]);
    findText(view, 'line');
    expect(at(view)).toEqual([4, 8]);
    expect(countText(view)).toBe('1 of 3');
    findText(view, 'lines');
    expect(at(view)).toEqual([14, 19]);
    expect(countText(view)).toBe('1 of 2');
  });

  it('starts at the cursor, goes on in both ways and round the end', () => {
    const view = viewOf(TEXT, 15);
    findText(view, 'line');
    expect(at(view)).toEqual([27, 31]);
    findAgain(view, 'next');
    expect(at(view)).toEqual([4, 8]);
    findAgain(view, 'previous');
    expect(at(view)).toEqual([27, 31]);
  });

  it('says when there is nothing, and changes no text', () => {
    const view = viewOf(TEXT);
    findText(view, 'Alex');
    expect(countText(view)).toBe('No matches');
    findText(view, '');
    expect(countText(view)).toBe('');
    endFind(view);
    expect(view.state.doc.toString()).toBe(TEXT);
  });
});
