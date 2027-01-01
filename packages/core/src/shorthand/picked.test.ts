import { describe, expect, it } from 'vitest';
import { listToken, type ListInfo } from './lists.js';
import { listTokenAt, parseCapture } from './parse.js';
import { parsePicked, type Picked } from './picked.js';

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
  const { title, target, tokens, priority, body } = parsePicked(text, { now: NOW, lists }, picked);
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

  it('makes a new list by the whole name that was asked for, whatever is in it', () => {
    const made = (token: string) => read(`Eggs ##${token} !h`, { id: null, token });
    expect(made('Q&A')).toMatchObject({ title: 'Eggs', to: null, named: 'Q&A', priority: 'high' });
    // Like "Work" by one letter, and like "R&D".
    expect(made('Worl')).toMatchObject({ title: 'Eggs', to: null, named: 'Worl' });
    expect(made('R&B')).toMatchObject({ title: 'Eggs', to: null, named: 'R&B' });
    // Made meanwhile: that list, not a second one.
    expect(made('r&d')).toMatchObject({ title: 'Eggs', to: 'rd' });
  });

  it('reads the first line only, however it ends', () => {
    const rd = { id: 'rd', token: 'R&D' };
    for (const end of ['\n', '\r\n', '\r'])
      expect(read(`Eggs ##R&D${end}see ##R&D`, rd)).toMatchObject({
        title: 'Eggs',
        to: 'rd',
        body: 'see ##R&D',
      });
  });

  it('with nothing picked, reads what was typed exactly as ever', () => {
    for (const text of ['Eggs ##R&D', "Eggs ##Alex's-list", 'Eggs ##🛒-Shop', 'Eggs ##wor !h'])
      expect(parsePicked(text, { now: NOW, lists }, null)).toEqual(
        parseCapture(text, { now: NOW, lists }),
      );
    expect(read('Eggs ##R&D', null)).toMatchObject({ title: 'Eggs&D' });
  });
});

describe('listTokenAt: a picked name is one piece (CAP-05)', () => {
  it.each(['R&D', "Alex's list", '🛒 Shop'])('%s, wherever the cursor is in it', (name) => {
    const token = listToken(name);
    const text = `Eggs ##${token} !h`;
    for (let caret = 7; caret <= 7 + token.length; caret++)
      expect(listTokenAt(text, caret, token)).toEqual({
        start: 5,
        end: 7 + token.length,
        typed: token.slice(0, caret - 7),
      });
    expect(listTokenAt(text, 8 + token.length, token)).toBeNull();
  });

  it('is read as typed once it is changed', () => {
    expect(listTokenAt('Eggs ##R&Dx', 8, 'R&D')).toEqual(listTokenAt('Eggs ##R&Dx', 8));
    expect(listTokenAt('Eggs ##uni', 10, 'R&D')).toEqual({ start: 5, end: 10, typed: 'uni' });
  });
});
