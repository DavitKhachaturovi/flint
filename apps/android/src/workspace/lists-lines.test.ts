import { describe, expect, it } from 'vitest';
import { dropsOf, layoutOf, linesOf, nearest, placeAt, traveller, type Drop } from './lists-lines';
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
});

const SIZES = { row: 52, head: 40, edge: 5, gap: 10 };

describe('where the lines and their cards lie', () => {
  it('has a card for a group and one for the loose lists next to each other', () => {
    const { rows, cards, height } = layoutOf(linesOf(VIEW, []), SIZES);
    expect(rows.map(({ id, top }) => [id, top])).toEqual([
      ['a', 5],
      ['g', 77],
      ['b', 117],
      ['c', 169],
      ['d', 241],
      ['e', 293],
    ]);
    expect(cards).toEqual([
      { id: 'under:', top: 0, height: 62 },
      { id: 'g', top: 72, height: 154 },
      { id: 'under:g', top: 236, height: 114 },
    ]);
    expect(height).toBe(350);
    expect(layoutOf(linesOf(VIEW, ['g']), SIZES).cards[1]).toEqual({
      id: 'g',
      top: 72,
      height: 50,
    });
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

  const says = ({ slot: { group, after }, into, folded }: Drop): string =>
    `${group ?? '-'}:${after ?? ''}${into ? '*' : ''}${folded ? ' folded' : ''}`;

  it('can be dropped anywhere in a group, and right before and after one; groups light up', () => {
    expect(dropsOf(VIEW, 'tasks', [], 'e', SIZES).map(says)).toEqual([
      '-:',
      '-:a',
      'g:*',
      'g:b*',
      'g:c*',
      '-:g',
      '-:d',
    ]);
    // Its own group doesn't light up.
    expect(dropsOf(VIEW, 'tasks', [], 'b', SIZES).map(says)).toContain('g:c');
    expect(dropsOf(FULL, 'note', ['g'], 'n', SIZES).map(says)).toEqual([
      '-:',
      'g:c* folded',
      '-:g',
      'h:*',
      'h:m*',
      '-:h',
    ]);
  });

  it('shows each place as it will be: the row lies where it is dropped', () => {
    for (const key of ['a', 'b', 'c', 'd', 'e'])
      for (const folded of [[], ['g']])
        for (const drop of dropsOf(VIEW, 'tasks', folded, key, SIZES)) {
          const { rows } = layoutOf(drop.lines, SIZES);
          const at = rows.find(({ id }) => id === (drop.folded ? 'g' : key));
          expect(at?.top).toBe(drop.top);
          expect(drop.lines.some(({ id }) => id === key)).toBe(!drop.folded);
        }
  });

  it('has the places from the top down, apart enough to choose one', () => {
    for (const folded of [[], ['g'], ['g', 'h']]) {
      const aims = dropsOf(FULL, 'note', folded, 'n', SIZES).map(({ aim }) => aim);
      for (let i = 1; i < aims.length; i++)
        expect((aims[i] ?? 0) - (aims[i - 1] ?? 0)).toBeGreaterThanOrEqual(20);
    }
  });

  it('knows the place among everything, past what the tab doesn’t show (MOB-18)', () => {
    const mixed: ListsView = {
      ...VIEW,
      items: [
        { kind: 'list', list: list('a') },
        { kind: 'list', list: note('n') },
        { kind: 'group', id: 'g', name: 'Work', lists: [note('m'), list('b'), note('o')] },
        { kind: 'list', list: list('d') },
      ],
    };
    const at = (group: string | null, after: string | null): unknown =>
      placeAt(mixed, 'd', { group, after });
    expect(at(null, null)).toEqual({ group: null, index: 0 });
    expect(at(null, 'a')).toEqual({ group: null, index: 1 });
    expect(at(null, 'g')).toEqual({ group: null, index: 3 });
    expect(at('g', null)).toEqual({ group: 'g', index: 0 });
    expect(at('g', 'b')).toEqual({ group: 'g', index: 2 });
    expect(at('g', 'gone')).toBeNull();
    expect(at('gone', null)).toBeNull();
    const [folded] = dropsOf(mixed, 'tasks', ['g'], 'd', SIZES).filter((drop) => drop.folded);
    expect(folded && placeAt(mixed, 'd', folded.slot)).toEqual({ group: 'g', index: 3 });
  });

  it('takes the nearest place, and keeps the one it has while another is hardly nearer', () => {
    const aims = [5, 77, 97];
    expect(nearest(aims, 0, 1)).toBe(0);
    expect(nearest(aims, 88, 1)).toBe(1);
    expect(nearest(aims, 88, 2)).toBe(2);
    expect(nearest(aims, 95, 1)).toBe(2);
    expect(nearest(aims, 500, 0)).toBe(2);
  });
});

describe('what travels past the others (D-217)', () => {
  const of = (before: string, now: string): string | null => traveller([...before], [...now]);

  it('is the one that changed places, also when others came or went', () => {
    expect(of('abcd', 'abcd')).toBeNull();
    expect(of('abcd', 'dabc')).toBe('d');
    expect(of('abcd', 'bcda')).toBe('a');
    expect(of('abcd', 'xdabc')).toBe('d');
    expect(of('abcd', 'abd')).toBeNull();
    expect(['a', 'b']).toContain(of('ab', 'ba'));
  });

  it('is none after a sort', () => {
    expect(of('abcd', 'dcba')).toBeNull();
  });
});
