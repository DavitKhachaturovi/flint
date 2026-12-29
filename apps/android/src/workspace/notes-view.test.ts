import { describe, expect, it } from 'vitest';
import { cardRows, dayLabel, idsOf, noteGroups, noteLine, noteStart, onlyKind } from './notes-view';
import type { ListSummary, ListsView } from './views';

const NOW = new Date(2026, 2, 10, 11, 20);
const day = (year: number, month: number, date: number): number =>
  new Date(year, month - 1, date, 9).getTime();
const item = (id: string, mode: 'tasks' | 'note', edited = 0, quick = false): ListSummary => ({
  id,
  name: id,
  mode,
  open: 0,
  quick,
  edited,
  created: '2026-01-05T10:00',
});
const VIEW: ListsView = {
  items: [
    { kind: 'list', list: item('Groceries', 'tasks') },
    { kind: 'list', list: item('Ideas', 'note', day(2025, 12, 30)) },
    {
      kind: 'group',
      id: 'work',
      name: 'Work',
      lists: [
        item('Unicorn', 'tasks'),
        item('Plan', 'note', day(2026, 3, 9)),
        item('Retro', 'note', day(2026, 2, 20)),
      ],
    },
    { kind: 'group', id: 'trip', name: 'Trip', lists: [item('Packing', 'note', day(2026, 3, 2))] },
    { kind: 'group', id: 'home', name: 'Home', lists: [item('Repairs', 'tasks')] },
    { kind: 'group', id: 'new', name: 'New', lists: [] },
  ],
  quick: [item('Quick', 'note', day(2026, 3, 10), true)],
  trash: 2,
};
const shown = (view: ListsView): string[] =>
  view.items.flatMap((each) =>
    each.kind === 'group' ? [`[${each.name}]`, ...each.lists.map(({ id }) => id)] : [each.list.id],
  );

describe('Lists and Notes, each with its own kind (MOB-18)', () => {
  it('shows a group with both on both tabs, and an empty one, so that it can be used', () => {
    expect(shown(onlyKind(VIEW, 'tasks'))).toEqual([
      'Groceries',
      '[Work]',
      'Unicorn',
      '[Home]',
      'Repairs',
      '[New]',
    ]);
    expect(shown(onlyKind(VIEW, 'note'))).toEqual([
      'Ideas',
      '[Work]',
      'Plan',
      'Retro',
      '[Trip]',
      'Packing',
      '[New]',
    ]);
    expect(onlyKind(VIEW, 'tasks').quick).toEqual([]);
    expect(idsOf(onlyKind(VIEW, 'tasks'))).toEqual(['Groceries', 'Unicorn', 'Repairs']);
    expect(idsOf(onlyKind(VIEW, 'note'))).toEqual(['Quick', 'Ideas', 'Plan', 'Retro', 'Packing']);
    expect(noteGroups(VIEW).map(({ name }) => name)).toEqual(['Work', 'Trip']);
  });

  const rows = (...args: Parameters<typeof cardRows>): string[] =>
    cardRows(...args).map((row) =>
      row.kind === 'month' ? `# ${row.name}` : row.notes.map(({ list }) => list.id).join(' + '),
    );

  it('puts the notes under their months, two in a row, the last changed first', () => {
    expect(rows(VIEW, 'all', 'manual', NOW)).toEqual([
      '# March',
      'Quick + Plan',
      'Packing',
      '# February',
      'Retro',
      '# December 2025',
      'Ideas',
    ]);
    expect(rows(VIEW, 'all', 'created', NOW)[0]).toBe('# January');
  });

  it('filters by group and by quick notes', () => {
    expect(rows(VIEW, { group: 'work' }, 'edited', NOW)).toEqual([
      '# March',
      'Plan',
      '# February',
      'Retro',
    ]);
    expect(rows(VIEW, 'quick', 'edited', NOW)).toEqual(['# March', 'Quick']);
    expect(rows(VIEW, { group: 'gone' }, 'edited', NOW)).toEqual([]);
  });

  it('says the day', () => {
    const label = (edited: number): string => dayLabel(item('x', 'note', edited), 'edited', NOW);
    expect([
      label(day(2026, 3, 10)),
      label(day(2026, 3, 9)),
      label(day(2026, 3, 2)),
      label(day(2025, 3, 2)),
    ]).toEqual(['today', 'yesterday', '2 Mar', '2 Mar 2025']);
  });
});

describe('a note in a row (MOB-18)', () => {
  const line = (text: string): string => noteLine(noteStart(text));

  it('says its first sentence, its progress, or what it has', () => {
    expect(line('# Goals\n\nShip **it** to [everyone](https://x.y)\n')).toBe('Ship it to everyone');
    expect(line('# Only a heading\n')).toBe('Only a heading');
    expect(line('- [x] One\n- [ ] Two\n- [ ] Three\n')).toBe('1 of 3 done');
    expect(line('Pack:\n\n- [ ] One\n\nand the rest')).toBe('Pack:');
    expect(line('![](attachments/a.jpg)')).toBe('a picture');
    expect(line('```\ncode\n```')).toBe('code');
    expect(line('\n\n')).toBe('empty');
  });

  it('counts every checkbox of a long list, not only those at its start', () => {
    const long = Array.from({ length: 200 }, (_, at) => `- [${at < 50 ? 'x' : ' '}] Thing ${at}`);
    expect(line(long.join('\n'))).toBe('50 of 200 done');
  });
});
