import { describe, expect, it } from 'vitest';
import { forgotten, openedPlace, recentPlaces, searched } from './recent-places';
import type { TaskRow } from './views';

const list = (id: string, edited: number, mode: 'tasks' | 'note' = 'tasks') => ({
  id,
  name: id.toUpperCase(),
  mode,
  edited,
});
const task = (key: string): TaskRow | null =>
  key === 'gone' ? null : ({ key, title: `Task ${key}`, listName: 'Unicorn' } as TaskRow);

describe('search before anything is typed (MOB-11)', () => {
  it('keeps the last five searches, each once', () => {
    let searches: string[] = [];
    for (const words of ['one', 'two', ' ', 'three', 'four', 'five', 'six', ' Two  ', 'two'])
      searches = searched(searches, words);
    expect(searches).toEqual(['two', 'six', 'five', 'four', 'three']);
    expect(forgotten(searches, 'SIX')).toEqual(['two', 'five', 'four', 'three']);
  });

  it('shows what was opened last, without what is gone', () => {
    let places: string[] = [];
    for (const place of ['list:a', 'task:t1', 'list:b', 'task:gone', 'list:old', 'list:a'] as const)
      places = openedPlace(places, place);
    const lists = [list('a', 1), list('b', 2, 'note')];
    expect(recentPlaces(places, lists, task)).toEqual([
      { id: 'a', kind: 'tasks', name: 'A', detail: null },
      { id: 'b', kind: 'note', name: 'B', detail: null },
      { id: 't1', kind: 'task', name: 'Task t1', detail: 'Unicorn' },
    ]);
  });

  it('fills up with what was changed last, six at most', () => {
    const lists = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, index) => list(id, index));
    expect(recentPlaces(['list:c'], lists, task).map(({ id }) => id)).toEqual([
      'c',
      'g',
      'f',
      'e',
      'd',
      'b',
    ]);
  });
});
