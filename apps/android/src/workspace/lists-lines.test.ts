import { describe, expect, it } from 'vitest';
import { dropPlace, linesOf } from './lists-lines';
import { onlyKind } from './notes-view';
import type { ListSummary, ListsView } from './views';

const list = (id: string): ListSummary => ({
  id,
  name: id,
  mode: 'tasks',
  open: 0,
  quick: false,
  edited: 0,
  created: '',
});
const note = (id: string): ListSummary => ({ ...list(id), mode: 'note' });
const VIEW: ListsView = {
  items: [
    { kind: 'list', list: list('a') },
    { kind: 'group', id: 'g', name: 'Work', lists: [list('b'), list('c')] },
    { kind: 'list', list: list('d') },
    { kind: 'list', list: list('e') },
  ],
  quick: [],
  trash: 0,
};

describe('the Lists screen as lines (LIST-05)', () => {
  it('draws a card around a group and around loose lists next to each other', () => {
    const lines = linesOf(VIEW, []);
    expect(lines.map(({ id, first, last }) => [id, first, last])).toEqual([
      ['a', true, true],
      ['g', true, false],
      ['b', false, false],
      ['c', false, true],
      ['d', true, false],
      ['e', false, true],
    ]);
    expect(linesOf(VIEW, ['g']).map(({ id }) => id)).toEqual(['a', 'g', 'd', 'e']);
  });

  it('puts a dropped list where its line is', () => {
    const lines = linesOf(VIEW, []);
    const at = (key: string, to: number): unknown => dropPlace(VIEW, lines, key, to);
    expect(at('e', 0)).toEqual({ group: null, index: 0 });
    expect(at('e', 1)).toEqual({ group: null, index: 1 });
    expect(at('e', 2)).toEqual({ group: 'g', index: 0 });
    expect(at('e', 3)).toEqual({ group: 'g', index: 1 });
    expect(at('b', 3)).toEqual({ group: 'g', index: 1 });
    expect(at('b', 4)).toEqual({ group: null, index: 3 });
    expect(at('a', 5)).toEqual({ group: null, index: 3 });
  });

  it('lands right after the line above it, past what the tab doesn’t show (MOB-18)', () => {
    const mixed: ListsView = {
      ...VIEW,
      items: [
        { kind: 'list', list: list('a') },
        { kind: 'list', list: note('n') },
        { kind: 'group', id: 'g', name: 'Work', lists: [note('m'), list('b'), note('o')] },
        { kind: 'list', list: list('d') },
      ],
    };
    const lines = linesOf(onlyKind(mixed, 'tasks'), []);
    expect(lines.map(({ id }) => id)).toEqual(['a', 'g', 'b', 'd']);
    expect(dropPlace(mixed, lines, 'd', 1)).toEqual({ group: null, index: 1 });
    expect(dropPlace(mixed, lines, 'd', 3)).toEqual({ group: 'g', index: 2 });
    expect(dropPlace(mixed, linesOf(onlyKind(mixed, 'tasks'), ['g']), 'd', 2)).toEqual({
      group: 'g',
      index: 3,
    });
  });

  it('adds it to the end of a folded group', () => {
    expect(dropPlace(VIEW, linesOf(VIEW, ['g']), 'e', 2)).toEqual({ group: 'g', index: 2 });
  });
});
