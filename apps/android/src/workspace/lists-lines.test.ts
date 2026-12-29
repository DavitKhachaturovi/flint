import { describe, expect, it } from 'vitest';
import { dropPlace, groupUnder, linesOf } from './lists-lines';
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

describe('dragging into a group (MOB-19)', () => {
  const FULL: ListsView = {
    items: [
      { kind: 'list', list: note('n') },
      { kind: 'group', id: 'g', name: 'Work', lists: [list('b'), list('c')] },
      { kind: 'group', id: 'h', name: 'Home', lists: [note('m')] },
    ],
    quick: [],
    trash: 0,
  };

  it('has every group in the edit mode, also one with only the other kind', () => {
    expect(linesOf(onlyKind(FULL, 'note'), []).map(({ id }) => id)).toEqual(['n', 'h', 'm']);
    const lines = linesOf(onlyKind(FULL, 'note', true), []);
    expect(lines.map(({ id }) => id)).toEqual(['n', 'g', 'h', 'm']);
    expect(lines[1]).toMatchObject({ count: 0, others: 2 });
  });

  it('lights up the group it would go into, folded or not, but not its own', () => {
    for (const folded of [[], ['g', 'h']]) {
      const lines = linesOf(onlyKind(FULL, 'note', true), folded);
      expect(groupUnder(FULL, lines, 'n', 0)).toBeNull();
      expect(groupUnder(FULL, lines, 'n', 1)).toBe('g');
      expect(groupUnder(FULL, lines, 'n', 2)).toBe('h');
    }
    const lines = linesOf(onlyKind(FULL, 'note', true), []);
    expect(groupUnder(FULL, lines, 'm', 3)).toBeNull();
    expect(groupUnder(FULL, lines, 'm', 2)).toBe('g');
    expect(groupUnder(FULL, lines, 'g', 3)).toBeNull();
  });

  it('puts a note into a folded group at its end', () => {
    const lines = linesOf(onlyKind(FULL, 'note', true), ['g']);
    expect(dropPlace(FULL, lines, 'n', 1)).toEqual({ group: 'g', index: 2 });
  });
});
