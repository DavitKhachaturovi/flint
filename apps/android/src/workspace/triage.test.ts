import { describe, expect, it } from 'vitest';
import { moveTargets, usedList } from './recent-lists';
import { back, canGoBack, cardOf, counts, stepped, triage, undoes, undone } from './triage';
import type { TaskRow } from './views';

const row = (key: string, added = ''): TaskRow => ({ key, added }) as TaskRow;
/** In the file's order: the newest capture on top. */
const INBOX = [row('d', '2026-03-10T09:00'), row('c', '2026-03-09T09:00'), row('b'), row('a')];
const without = (...gone: string[]): TaskRow[] => INBOX.filter(({ key }) => !gone.includes(key));

describe('triage (TASK-14, MOB-16)', () => {
  it('starts with the oldest; what was never seen comes first, from the bottom up', () => {
    const state = triage(INBOX, null);
    expect(state.queue).toEqual(['a', 'b', 'c', 'd']);
    expect(cardOf(state)).toBe('a');
    expect(undoes(state)).toBeNull();
    expect(canGoBack(state, INBOX)).toBe(false);
  });

  it('goes on after Move, Done, Delete and Keep, stays after a change on the card', () => {
    let state = stepped(triage(INBOX, null), INBOX, null);
    expect(cardOf(state)).toBe('a');
    state = stepped(state, without('a'), 'moved');
    state = stepped(state, without('a'), 'kept');
    state = stepped(state, without('a', 'c'), 'done');
    expect(cardOf(state)).toBe('d');
    state = stepped(state, without('a', 'c', 'd'), 'deleted');
    expect(cardOf(state)).toBeNull();
    expect(counts(state)).toEqual({ moved: 1, done: 1, deleted: 1, kept: 1 });
    expect(stepped(state, [], 'kept')).toBe(state);
  });

  it('passes a task that left Inbox meanwhile, and takes new ones at the end', () => {
    const state = stepped(triage(INBOX, null), without('a', 'b'), 'moved');
    expect(cardOf(state)).toBe('c');
    const later = triage([row('new', '2026-03-10T10:00'), ...without('a', 'b', 'c')], state);
    expect(later.queue).toEqual(['a', 'b', 'c', 'd', 'new']);
    expect(cardOf(later)).toBe('d');
  });

  it('goes back past the tasks that are gone, and counts one kept twice once', () => {
    let state = stepped(triage(INBOX, null), INBOX, 'kept');
    state = stepped(state, without('b'), 'moved');
    state = back(state, without('b'));
    expect(cardOf(state)).toBe('a');
    expect(back(state, without('b'))).toBe(state);
    state = stepped(state, without('b'), 'kept');
    expect(counts(state)).toMatchObject({ kept: 1, moved: 1 });
  });

  it('undoes the last change once, its card back', () => {
    let state = stepped(triage(INBOX, null), without('a'), 'moved');
    state = stepped(state, without('a', 'b'), 'deleted');
    expect(undoes(state)).toBe('change');
    state = undone(state);
    expect(cardOf(state)).toBe('b');
    expect(counts(state)).toMatchObject({ moved: 1, deleted: 0 });
    // The phone's undo is one step (D-165 Q5): the move before it stays.
    expect(undoes(state)).toBeNull();
    expect(undone(state)).toBe(state);
  });

  it('undoes Keep without touching the change before it, which can still be undone', () => {
    let state = stepped(triage(INBOX, null), without('a'), 'done');
    state = stepped(state, without('a'), 'kept');
    expect(undoes(state)).toBe('step');
    state = undone(state);
    expect(cardOf(state)).toBe('b');
    expect(undoes(state)).toBe('change');
  });
});

describe('the lists to move to (MOB-16)', () => {
  const list = (id: string, mode: 'tasks' | 'note' = 'tasks') => ({ id, name: id, mode });

  it('has the last used first, the rest in their order, without notes and the list it is in', () => {
    const lists = [list('inbox'), list('one'), list('two'), list('text', 'note'), list('three')];
    const recent = usedList(usedList(usedList([], 'two'), 'three'), 'two');
    expect(recent).toEqual(['two', 'three']);
    expect(moveTargets(lists, recent, 'inbox').map(({ id }) => id)).toEqual([
      'two',
      'three',
      'one',
    ]);
  });
});
