import {
  deleteCharBackward,
  deleteCharForward,
  deleteGroupBackward,
  history,
  redo,
  undo,
} from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { parseFully } from './preview-checks.js';
import { EditorSelection, EditorState, type Extension, type StateCommand } from '@codemirror/state';
import { EditorView, type Command } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { NOTE_SYNTAX } from './syntax.js';
import { addColumn, deleteColumn, tablesIn } from './table.js';
import {
  activeCell,
  cellAt,
  goToCell,
  keepTextOutOfTables,
  tableCommands,
  tables,
} from './table-view.js';

/** NOTE-10, D-141 Q9: the cell a caret is in, and selections that take a table whole. */

const DOC = 'Before\n\n| Name | Age |\n| ---- | --- |\n| Alex | 30  |\n\nAfter';

function state(doc = DOC, extra: readonly Extension[] = []): EditorState {
  const result = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [...NOTE_SYNTAX] }),
      tables(),
      ...extra,
    ],
  });
  parseFully(result);
  return result;
}

/** A command on a state (the delete commands read only the state and dispatch). */
function run(command: StateCommand | Command, s: EditorState): EditorState {
  let next = s;
  (command as StateCommand)({ state: s, dispatch: (tr) => (next = tr.state) });
  return next;
}

describe('tables in the note editor (NOTE-10, D-141 Q9)', () => {
  it('knows the cell a position is in, the delimiter row counting as the first body row', () => {
    const s = state();
    const at = (text: string): [number, number] | null => {
      const here = cellAt(s, DOC.indexOf(text));
      return here ? [here.row, here.column] : null;
    };
    expect(at('Name')).toEqual([0, 0]);
    expect(at('Age')).toEqual([0, 1]);
    expect(at('Alex')).toEqual([1, 0]);
    expect(at('30')).toEqual([1, 1]);
    expect(at('---- |')).toEqual([1, 0]);
    expect(at('Before')).toBeNull();
    expect(at('After')).toBeNull();
  });

  /** The active cell as [row, column]. */
  const active = (s: EditorState): [number, number] | null => {
    const here = activeCell(s);
    return here ? [here.row, here.column] : null;
  };
  const SHORT = '| a | b | c |\n| - | - | - |\n| 1 |';

  it('the last row’s end is in its last cell, whatever follows the table (D-200)', () => {
    for (const [before, after] of [
      ['', ''],
      ['', '\n'],
      ['Text\n\n', '\n\nText'],
      ['', '\n# Heading'],
    ] as const)
      for (const row of ['| 1 | 2 | 3 |', '| 1 | 2 | 33', '| 1 | 2 | 3 |  ']) {
        const doc = `${before}| a | b | c |\n| - | - | - |\n${row}${after}`;
        const s = state(doc);
        const here = cellAt(s, before.length + SHORT.length - 5 + row.length);
        expect(here && [here.row, here.column]).toEqual([1, 2]);
      }
  });

  it('a cell its row hasn’t got: reached in the last row too, undone back into, the same after changes around it (D-200)', () => {
    for (const tail of ['', '\n| 2 | 3 | 4 |']) {
      const missing = (s: EditorState): EditorState => {
        const here = cellAt(s, s.doc.toString().indexOf('a'));
        if (!here) throw new Error('no table');
        return s.update(goToCell(s, here.table, 1, 2, 'end')).state;
      };
      const s = missing(state(SHORT + tail, [history()]));
      expect(active(s)).toEqual([1, 2]);
      const at = s.selection.main.head;
      // Typed there, then undone: that cell again, not its neighbour.
      const typed = s.update({
        changes: { from: at, insert: '  | x |' },
        selection: { anchor: at + 5 },
        userEvent: 'input',
      }).state;
      expect(active(typed)).toEqual([1, 2]);
      expect(active(run(undo, typed))).toEqual([1, 2]);
      expect(active(run(redo, run(undo, typed)))).toEqual([1, 2]);
      const changed = (from: number, insert: string, to = from): [number, number] | null =>
        active(s.update({ changes: { from, to, insert } }).state);
      // Text before the table, and a row above (from outside or by the menu).
      expect(changed(0, 'New text.\n\n')).toEqual([1, 2]);
      const body = s.doc.line(3).from;
      expect(changed(body, '| 0 | 0 | 0 |\n')).toEqual([2, 2]);
      // The column before it taken out: it moves up with its header.
      const table = cellAt(s, 2)?.table;
      if (!table) throw new Error('no table');
      expect(active(s.update({ changes: deleteColumn(table, 1) }).state)).toEqual([1, 1]);
      expect(active(s.update({ changes: addColumn(table, 1) }).state)).toEqual([1, 3]);
      // Its row filled in from outside: the cell itself.
      expect(changed(at, ' 2 | 3 |')).toEqual([1, 2]);
    }
  });

  it('a note that can’t be written isn’t, through its tables either (D-200)', () => {
    const s = state(SHORT, [EditorState.readOnly.of(true)]);
    expect(s.update({ changes: { from: 2, insert: 'x' }, userEvent: 'input' }).docChanged).toBe(
      false,
    );
    expect(s.update({ changes: { from: 2, insert: 'x' } }).docChanged).toBe(true);
    const here = cellAt(s, 2);
    if (!here) throw new Error('no table');
    const view = { state: s } as unknown as EditorView;
    expect(tableCommands(view, here).flatMap((each) => (each.disabled ? [] : [each.id]))).toEqual([
      'table:markdown',
    ]);
  });

  it('widens a selection that crosses a table to the whole table, and leaves others alone', () => {
    const s = state();
    const tableFrom = DOC.indexOf('| Name');
    const tableTo = DOC.indexOf('30  |') + '30  |'.length;
    const crossed = s.update({ selection: EditorSelection.single(2, DOC.indexOf('Alex')) }).state;
    expect(crossed.selection.main.from).toBe(2);
    expect(crossed.selection.main.to).toBe(tableTo);
    const backwards = s.update({
      selection: EditorSelection.single(DOC.indexOf('After') + 2, DOC.indexOf('Age')),
    }).state;
    expect(backwards.selection.main.from).toBe(tableFrom);
    const outside = s.update({ selection: EditorSelection.single(0, 4) }).state;
    expect(outside.selection.main.to).toBe(4);
    const caret = s.update({ selection: { anchor: DOC.indexOf('Alex') } }).state;
    expect(caret.selection.main.empty).toBe(true);
  });
});

/**
 * D-144: Davit's report after the first 1.2.0 preview. A word typed on the blank line under a table
 * became a row of it (GFM's lazy rows), and so did the picture and the paragraph after it; the
 * table's cell then took the focus mid-word.
 */
describe('text written below a table stays out of it (NOTE-10, D-144)', () => {
  const TABLE = '| Column | Column | Column |\n| --- | --- | --- |\n| test |  |  |';
  const PICTURE = '![](attachments/pic.png)';

  function edit(
    s: EditorState,
    change: { from: number; to?: number; insert?: string },
    userEvent: string,
  ): EditorState {
    const head = change.from + (change.insert?.length ?? 0);
    const next = s.update({ changes: change, selection: { anchor: head }, userEvent }).state;
    parseFully(next);
    return next;
  }
  const drawn = (s: EditorState): number => {
    let count = 0;
    for (const source of s.facet(EditorView.decorations))
      if (typeof source !== 'function') count += source.size;
    return count;
  };
  const sources = (s: EditorState): string[] =>
    tablesIn(s).map((table) => s.doc.sliceString(table.from, table.to));

  it('keeps a word typed on the blank line under a table out of it, the picture after it too', () => {
    for (const after of [`${PICTURE}\n\nabove`, `${PICTURE}\nabove`, 'above', '']) {
      const doc = `Intro\n\n${TABLE}\n\n${after}`;
      const blank = doc.indexOf(TABLE) + TABLE.length + 1;
      let s = state(doc);
      s = edit(s, { from: blank, insert: 't' }, 'input.type');
      expect(s.doc.toString()).toBe(`Intro\n\n${TABLE}\n\nt\n${after}`);
      expect(s.selection.main.head).toBe(blank + 2);
      // The next key goes on as typed.
      s = edit(s, { from: s.selection.main.head, insert: 'est' }, 'input.type');
      expect(s.doc.toString()).toBe(`Intro\n\n${TABLE}\n\ntest\n${after}`);
      expect(sources(s)).toEqual([TABLE]);
      expect(cellAt(s, s.selection.main.head)).toBeNull();
    }
  });

  it('pastes lines under a table as paragraphs; a line with a pipe is a row, shown raw', () => {
    const doc = `${TABLE}\n\n${PICTURE}`;
    const blank = TABLE.length + 1;
    const pasted = edit(state(doc), { from: blank, insert: 'one\ntwo' }, 'input.paste');
    expect(pasted.doc.toString()).toBe(`${TABLE}\n\none\ntwo\n${PICTURE}`);
    // `|` first: a row, as GFM says; the picture after it stays out; the table shows raw while
    // the caret is in it (no cell takes the focus mid-word).
    const s = state(doc).update({ selection: { anchor: blank } }).state;
    expect(drawn(s)).toBe(1);
    const row = edit(s, { from: blank, insert: '|' }, 'input.type');
    expect(row.doc.toString()).toBe(`${TABLE}\n|\n\n${PICTURE}`);
    expect(sources(row)).toEqual([`${TABLE}\n|`]);
    expect(drawn(row)).toBe(0);
    const left = row.update({ selection: { anchor: row.doc.length } }).state;
    expect(drawn(left)).toBe(1);
  });

  it('never pulls a paragraph into a table with Backspace: the caret moves up instead', () => {
    const doc = `${TABLE}\n\nabove`;
    const at = doc.indexOf('above');
    const s = edit(state(doc), { from: at - 1, to: at }, 'delete.backward');
    expect(s.doc.toString()).toBe(doc);
    expect(s.selection.main.head).toBe(at - 1);
    // A list item right under a table is no row; text typed before its marker would be.
    const list = `${TABLE}\n- item`;
    const typed = edit(state(list), { from: TABLE.length + 1, insert: 'a' }, 'input.type');
    expect(typed.doc.toString()).toBe(`${TABLE}\n\na- item`);
  });

  it('never makes a line with a pipe a row by an edit that writes no pipe (the editing fuzz)', () => {
    // A quote or list item right under a table, with pipes in it: text typed before its mark, or
    // the mark deleted, would make it a row of the table; it goes below a blank line instead.
    for (const [under, at, edited] of [
      ['> | c | d |', { from: 0, insert: 'a' }, 'a> | c | d |'],
      ['- x | y', { from: 0, insert: 'a' }, 'a- x | y'],
      ['- x | y', { from: 0, to: 2 }, 'x | y'],
    ] as const) {
      const doc = `${TABLE}\n${under}\n\nEnd`;
      const offset = TABLE.length + 1;
      const change = {
        ...at,
        from: at.from + offset,
        ...('to' in at ? { to: at.to + offset } : {}),
      };
      const s = edit(state(doc), change, 'insert' in at ? 'input.type' : 'delete.backward');
      expect(s.doc.toString()).toBe(`${TABLE}\n\n${edited}\n\nEnd`);
      expect(sources(s)).toEqual([TABLE]);
    }
    // A pipe written there is a row, as GFM says.
    const row = edit(
      state(`${TABLE}\n> x`),
      { from: TABLE.length + 1, to: TABLE.length + 3, insert: '| ' },
      'input.type',
    );
    expect(row.doc.toString()).toBe(`${TABLE}\n| x`);
    expect(sources(row)).toEqual([`${TABLE}\n| x`]);
  });

  it('is one undo step, and leaves undo, redo and the table’s own edits alone', () => {
    const doc = `${TABLE}\n\n${PICTURE}`;
    const blank = TABLE.length + 1;
    let s = state(doc, [history()]);
    s = edit(s, { from: blank, insert: 'x' }, 'input.type');
    expect(s.doc.toString()).toBe(`${TABLE}\n\nx\n${PICTURE}`);
    s = run(undo, s);
    expect(s.doc.toString()).toBe(doc);
    s = run(redo, s);
    expect(s.doc.toString()).toBe(`${TABLE}\n\nx\n${PICTURE}`);
    // A change with no user event (a file changed elsewhere) is the file's own.
    const outside = state(doc).update({ changes: { from: blank, insert: 'y' } }).state;
    expect(outside.doc.toString()).toBe(`${TABLE}\ny\n${PICTURE}`);
  });

  const parsed = (s: EditorState): EditorState => {
    parseFully(s);
    return s;
  };
  const caret = (s: EditorState, anchor: number): EditorState =>
    s.update({ selection: { anchor } }).state;

  it('never pulls the picture in with Backspace or Ctrl+Backspace on the blank line, or Delete', () => {
    const doc = `Intro.\n\n${TABLE}\n\n${PICTURE}\n\nabove\n`;
    const end = doc.indexOf(TABLE) + TABLE.length;
    const picture = doc.indexOf(PICTURE);
    // On the blank line under the table: the text stays, the caret goes into the last cell.
    for (const command of [deleteCharBackward, deleteGroupBackward]) {
      const s = parsed(run(command, caret(state(doc, [history()]), end + 1)));
      expect(s.doc.toString()).toBe(doc);
      expect(cellAt(s, s.selection.main.head)).toMatchObject({ row: 1, column: 2 });
      expect(sources(s)).toEqual([TABLE]);
    }
    // Delete at the end of the last row (shown raw), and the blank line selected and deleted.
    expect(parsed(run(deleteCharForward, caret(state(doc), end))).doc.toString()).toBe(doc);
    expect(edit(state(doc), { from: end, to: picture }, 'delete.selection').doc.toString()).toBe(
      doc,
    );
    // Deleted on into the picture's line: what is left of that line stays below the table.
    let cut = edit(state(doc, [history()]), { from: end, to: picture + 2 }, 'delete.selection');
    expect(cut.doc.toString()).toBe(`Intro.\n\n${TABLE}\n\n${PICTURE.slice(2)}\n\nabove\n`);
    expect(sources(cut)).toEqual([TABLE]);
    cut = run(undo, cut);
    expect(cut.doc.toString()).toBe(doc);
  });

  it('leaves a note that ends with a table as it is on Backspace under it: the caret into the last cell', () => {
    const doc = `Intro.\n\n${TABLE}\n`;
    for (const command of [deleteCharBackward, deleteGroupBackward]) {
      const s = parsed(run(command, caret(state(doc, [history()]), doc.length)));
      expect(s.doc.toString()).toBe(doc);
      expect(cellAt(s, s.selection.main.head)).toMatchObject({ row: 1, column: 2 });
    }
    // Delete at the end of its last row (shown raw) leaves it too.
    expect(parsed(run(deleteCharForward, caret(state(doc), doc.length - 1))).doc.toString()).toBe(
      doc,
    );
  });

  it('keeps text out of tables in Source mode too (only the guard, no drawing)', () => {
    const doc = `${TABLE}\n\n${PICTURE}`;
    const source = parsed(
      EditorState.create({
        doc,
        extensions: [
          markdown({ base: markdownLanguage, extensions: [...NOTE_SYNTAX] }),
          keepTextOutOfTables,
        ],
      }),
    );
    const typed = edit(source, { from: TABLE.length + 1, insert: 'word' }, 'input.type');
    expect(typed.doc.toString()).toBe(`${TABLE}\n\nword\n${PICTURE}`);
    const back = parsed(run(deleteCharBackward, caret(source, TABLE.length + 1)));
    expect(back.doc.toString()).toBe(doc);
  });

  it('keeps a table in a quote or a list item closed: the quote’s mark, the item’s indent', () => {
    // In a quote: read without the quote's marks, its blank line a `>`.
    const quoted = `Intro.\n\n> | a | b |\n> | - | - |\n> | c | d |\n>\n> ${PICTURE}\n\nabove\n`;
    const shape = (s: EditorState): string[][][] =>
      tablesIn(s).map((table) => table.rows.map((row) => row.cells.map((cell) => cell.text)));
    expect(shape(state(quoted))).toEqual([
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ]);
    const end = quoted.indexOf('| c | d |') + '| c | d |'.length;
    const typed = edit(state(quoted), { from: end + 2, insert: 'x' }, 'input.type');
    expect(typed.doc.toString()).toBe(
      `Intro.\n\n> | a | b |\n> | - | - |\n> | c | d |\n>\n>x\n> ${PICTURE}\n\nabove\n`,
    );
    expect(shape(typed)).toEqual(shape(state(quoted)));
    expect(cellAt(typed, typed.selection.main.head)).toBeNull();
    expect(parsed(run(deleteCharForward, caret(state(quoted), end))).doc.toString()).toBe(quoted);
    // In a list item: a line typed at the margin keeps the item's indent.
    const list = '- item\n\n  | a | b |\n  | - | - |\n  | c | d |\n\n  after';
    const blank = list.indexOf('| c | d |') + '| c | d |'.length + 1;
    const inList = edit(state(list), { from: blank, insert: 'x' }, 'input.type');
    expect(inList.doc.toString()).toBe(
      '- item\n\n  | a | b |\n  | - | - |\n  | c | d |\n\n  x\n  after',
    );
    expect(inList.selection.main.head).toBe(blank + 4);
    expect(shape(inList)).toEqual(shape(state(list)));
    const back = parsed(run(deleteCharBackward, caret(state(list), blank)));
    expect(back.doc.toString()).toBe(list);
  });

  it('writes a `>` in the blank line only for a table in a quote, not for a row that starts with one (the editing fuzz)', () => {
    // A row typed under a table as `\t>|a` (a tab, then text starting with `>`: no quote there).
    const doc = `${TABLE}\n\t>|a\n\n${PICTURE}`;
    const end = doc.indexOf('>|a') + '>|a'.length;
    const s = parsed(run(deleteCharForward, caret(state(doc), end)));
    expect(sources(s)).toEqual([`${TABLE}\n\t>|a`]);
    expect(s.doc.toString()).toBe(doc);
  });
});
