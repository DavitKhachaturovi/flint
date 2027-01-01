import type { ListInfo } from '@flint/core/shorthand';
import { describe, expect, it } from 'vitest';

import { parsePicked, pickedOf, type Picked } from './picked';

const NOW = new Date(2026, 2, 10, 10);
const HOME = { id: 's1', name: 'Home' };
const lists: readonly ListInfo[] = [
  { id: 'inbox', name: 'Inbox', mode: 'tasks' },
  { id: 'gro', name: 'Groceries', mode: 'tasks' },
  { id: 'rd', name: 'R&D', mode: 'tasks' },
  { id: 'alex', name: "Alex's list", mode: 'tasks' },
  { id: 'shop', name: '🛒 Shop', mode: 'tasks' },
  { id: 'work', name: 'Work', mode: 'tasks' },
  { id: 'trips', name: 'Trip ideas', mode: 'tasks' },
  { id: 'gro2', name: 'Groceries', mode: 'tasks', space: HOME },
  { id: 'trips2', name: 'Trip-ideas', mode: 'tasks', space: HOME },
];
const read = (text: string, picked: Picked | null) => {
  const { title, target, tokens, priority, body } = parsePicked(text, NOW, lists, picked);
  const to = target.kind === 'existing' || target.kind === 'close-match' ? target.list.id : null;
  const named = target.kind === 'new' ? target.name : null;
  return { title, to, named, tokens, priority, body };
};

describe('What was picked in the ## menu wins (SPACE-04, MOB-23)', () => {
  it.each([
    ['R&D', 'rd'],
    ["Alex's-list", 'alex'],
    ['🛒-Shop', 'shop'],
    ['Trip-ideas', 'trips'],
    ['Trip-ideas', 'trips2'],
    ['Groceries', 'gro2'],
  ])('##%s is the list %s, and none of it stays in the title', (token, id) => {
    const text = `Eggs ##${token} !h\nmore`;
    expect(read(text, { id, token })).toMatchObject({
      title: 'Eggs',
      to: id,
      priority: 'high',
      body: 'more',
    });
    // Where each sign is, for the menu to put another in its place.
    const sign = read(text, { id, token }).tokens.find(({ kind }) => kind === 'list');
    expect(text.slice(sign?.start, sign?.end)).toBe(`##${token}`);
  });

  it('keeps to the list when it was renamed since', () => {
    expect(read('Eggs ##Food ', { id: 'gro2', token: 'Food' })).toMatchObject({
      title: 'Eggs',
      to: 'gro2',
    });
  });

  it('makes the new list that was asked for, though one is called nearly so', () => {
    expect(read('Eggs ##gro ', null)).toMatchObject({ to: 'gro' });
    expect(read('Eggs ##gro ', { id: null, token: 'gro' })).toMatchObject({
      to: null,
      named: 'gro',
    });
    // Another name typed after it is read as ever.
    expect(read('Eggs ##gro ##wor', { id: null, token: 'gro' })).toMatchObject({ to: 'work' });
  });

  it('is over once another ## counts, or its own is gone', () => {
    const rd = { id: 'rd', token: 'R&D' };
    expect(read('Eggs ##R&D ##Work', rd)).toMatchObject({ to: 'work' });
    expect(read('Eggs ##Work', rd)).toMatchObject({ title: 'Eggs', to: 'work' });
    expect(read('Eggs `##R&D`', rd)).toMatchObject({ title: 'Eggs `##R&D`', to: null });
    expect(read('Eggs', rd)).toMatchObject({ title: 'Eggs', to: null });
  });

  it('reads on when the list is gone, and what an earlier version kept', () => {
    expect(read('Eggs ##Groceries', { id: 'gone', token: 'Groceries' })).toMatchObject({
      to: 'gro',
    });
    expect(read('Eggs ##groceries', 'gro2')).toMatchObject({ title: 'Eggs', to: 'gro2' });
    expect(read('Eggs ##R&D', 'rd')).toMatchObject({ title: 'Eggs', to: 'rd' });
  });

  it('comes from the window as an ID, a name, both or neither', () => {
    expect(pickedOf()).toBeNull();
    expect(pickedOf('gro')).toBe('gro');
    expect(pickedOf('gro', 'Groceries')).toEqual({ id: 'gro', token: 'Groceries' });
    expect(pickedOf('', 'gro')).toEqual({ id: null, token: 'gro' });
  });
});
