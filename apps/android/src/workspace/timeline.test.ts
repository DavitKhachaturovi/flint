import { describe, expect, it } from 'vitest';
import {
  clock,
  droppedAt,
  HOUR,
  hourRail,
  minutesAt,
  placeOf,
  ROW,
  timelineOf,
  WINDOW,
} from './timeline';
import type { TaskRow } from './views';

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const at = (hour: number, minute = 0): number => new Date(2026, 2, 10, hour, minute).getTime();
const task = (key: string, time: number, done = false): TaskRow => ({
  key,
  listId: 'inbox',
  listName: 'Inbox',
  title: key,
  source: key,
  priority: null,
  done,
  doneAt: null,
  pinned: false,
  reminder: { label: '', at: time, state: 'on' },
  body: '',
  images: 0,
  captured: null,
  added: '',
  isSubtask: false,
  subtasks: [],
});
const DAY = [
  task('plants', at(9)),
  task('lunch', at(12, 30)),
  task('review', at(15)),
  task('milk', at(18, 30)),
];

describe('the timeline at rest (MOB-20)', () => {
  it('has a row for each, now between what passed and what comes', () => {
    const { rows, now } = timelineOf(DAY, NOW);
    expect(rows.map(({ task: { key }, minutes, state }) => [key, clock(minutes), state])).toEqual([
      ['plants', '09:00', 'overdue'],
      ['lunch', '12:30', 'next'],
      ['review', '15:00', 'later'],
      ['milk', '18:30', 'later'],
    ]);
    const [first, second, third] = rows.map(({ place }) => place);
    expect((third ?? 0) - (second ?? 0)).toBe(ROW);
    expect(now).toBeGreaterThan(first ?? 0);
    expect(now).toBeLessThan(second ?? 0);
  });

  it('fits four without scrolling, and opens at now when there are more', () => {
    const four = timelineOf(DAY, NOW);
    expect(four.height).toBeLessThanOrEqual(WINDOW);
    expect(four.scroll).toBe(0);
    const passed = [6, 7, 8, 9, 10].map((hour) => task(`at ${hour}`, at(hour), true));
    const long = timelineOf([...passed, ...DAY.slice(1), task('late', at(20))], NOW);
    expect(long.height).toBeGreaterThan(WINDOW);
    expect(long.now - long.scroll).toBeGreaterThan(0);
    expect(long.now - long.scroll).toBeLessThan(ROW);
    expect(long.scroll).toBeLessThanOrEqual(long.height - WINDOW);
  });

  it('keeps now in sight before the first, after the last and with none', () => {
    const before = timelineOf(DAY.slice(1), NOW);
    expect(before.now).toBeLessThan(before.rows[0]?.place ?? 0);
    const after = timelineOf(DAY.slice(0, 1), NOW);
    expect(after.now).toBeGreaterThan(after.rows[0]?.place ?? 0);
    expect(after.height).toBeGreaterThan(after.now);
    expect(timelineOf([], NOW).rows).toEqual([]);
  });

  it('marks as next only one that still has to be done', () => {
    const { rows } = timelineOf([task('early', at(12), true), ...DAY.slice(1)], NOW);
    expect(rows.map(({ state }) => state)).toEqual(['done', 'next', 'later', 'later']);
  });
});

describe('changing a time by dragging (MOB-20, D-93)', () => {
  const timeline = timelineOf(DAY, NOW);

  it('becomes a rail of hours: a place is a time, and a time its place', () => {
    const rail = hourRail(timeline, 'review', NOW);
    if (!rail) throw new Error('no rail');
    expect(clock(rail.start)).toBe('11:00');
    expect(rail.hours[0]?.label).toBe('11:00');
    expect(rail.hours.at(-1)?.label).toBe('23:00');
    expect(minutesAt(rail.start, rail.held)).toBe(15 * 60);
    expect(clock(minutesAt(rail.start, rail.held + (HOUR * 3) / 4))).toBe('15:45');
    for (let minutes = rail.start; minutes < 24 * 60; minutes += 15)
      expect(minutesAt(rail.start, placeOf(rail, minutes))).toBe(minutes);
    expect(rail.rows.map(({ task: { key } }) => key)).toEqual(['lunch', 'milk']);
  });

  it('stays within the day', () => {
    expect(clock(minutesAt(660, 10_000))).toBe('23:45');
    expect(clock(minutesAt(660, -500))).toBe('11:00');
  });

  it('starts at an overdue one’s hour; a done one can’t be moved', () => {
    expect(clock(hourRail(timeline, 'plants', NOW)?.start ?? 0)).toBe('09:00');
    expect(hourRail(timelineOf([task('done', at(14), true)], NOW), 'done', NOW)).toBeNull();
    expect(hourRail(timeline, 'gone', NOW)).toBeNull();
  });

  it('shows one for several within an hour', () => {
    const close = [task('a', at(13)), task('b', at(13, 20)), task('c', at(14)), task('d', at(16))];
    const rail = hourRail(timelineOf(close, NOW), 'd', NOW);
    expect(rail?.rows.map(({ task: { key }, more }) => [key, more])).toEqual([
      ['a', 1],
      ['c', 0],
    ]);
  });

  it('goes back when dropped before now or where it was', () => {
    expect(droppedAt(15 * 60 + 45, 15 * 60, NOW)?.getTime()).toBe(at(15, 45));
    expect(droppedAt(15 * 60, 15 * 60, NOW)).toBeNull();
    expect(droppedAt(11 * 60 + 15, 15 * 60, NOW)).toBeNull();
    expect(droppedAt(11 * 60 + 30, 15 * 60, NOW)?.getTime()).toBe(at(11, 30));
  });
});
