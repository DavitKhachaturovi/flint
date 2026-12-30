import { describe, expect, it } from 'vitest';
import { LockMarks } from './marks.js';

const now = new Date('2026-03-10T10:00:00.000Z');
const later = new Date('2026-03-10T11:00:00.000Z');
const read = (text: string | null | undefined): LockMarks => {
  const marks = new LockMarks();
  marks.take(text);
  return marks;
};

describe('the locked notes’ file (NOTE-11, D-216)', () => {
  it('locks, takes the lock off, and reads back as written', () => {
    const marks = read(null);
    expect(marks.isLocked('aaaa')).toBe(false);
    expect(marks.set('aaaa', true, now)).toBe(true);
    expect(marks.set('aaaa', true, later)).toBe(false);
    expect(marks.set('bbbb', false, now)).toBe(false);
    const again = read(marks.text());
    expect([again.isLocked('aaaa'), again.ids()]).toEqual([true, ['aaaa']]);
    expect(again.set('aaaa', false, later)).toBe(true);
    expect(read(again.text()).changes()).toEqual({
      aaaa: { locked: false, at: later.toISOString() },
    });
  });

  it('every note is locked while the file can’t be read, and nothing changes in it', () => {
    for (const text of [undefined, '', '{"locked":', '[]', '3', 'null']) {
      const marks = read(text);
      expect([text, marks.broken, marks.isLocked('any')]).toEqual([text, true, true]);
      expect(marks.set('any', true, now)).toBe(false);
      expect(marks.adopt('any', { locked: true, at: now.toISOString() })).toBe(false);
    }
    expect(new LockMarks().isLocked('any')).toBe(true);
  });

  it('keeps what a newer Flint added, and leaves out what isn’t a time', () => {
    const marks = read(
      JSON.stringify({ flint: 1, new: [1], locked: { a: 3, b: 'soon', c: now.toISOString() } }),
    );
    expect(marks.ids()).toEqual(['c']);
    expect(JSON.parse(marks.text())).toMatchObject({ new: [1] });
    expect(read('{"locked":[],"open":null}').ids()).toEqual([]);
  });

  it('takes the later change of another device, and only a real one', () => {
    const marks = read(null);
    marks.set('aaaa', true, now);
    const at = (time: Date | string, locked: unknown = false) =>
      ({ locked, at: typeof time === 'string' ? time : time.toISOString() }) as never;
    expect(marks.adopt('aaaa', at(now))).toBe(false);
    expect(marks.adopt('aaaa', at('never'))).toBe(false);
    expect(marks.adopt('aaaa', at(later, 'no'))).toBe(false);
    expect(marks.isLocked('aaaa')).toBe(true);
    expect(marks.adopt('aaaa', at(later))).toBe(true);
    expect(marks.isLocked('aaaa')).toBe(false);
  });

  it('a clock that is ahead: its lock is kept as it says, once, and can be taken off here', () => {
    const marks = read(null);
    const ahead = { locked: true, at: '2036-01-01T00:00:00.000Z' };
    expect([marks.adopt('aaaa', ahead), marks.adopt('aaaa', ahead)]).toEqual([true, false]);
    expect(marks.changes()['aaaa']).toEqual(ahead);
    expect(marks.set('aaaa', false, now)).toBe(true);
    expect(marks.changes()['aaaa']).toEqual({ locked: false, at: '2036-01-01T00:00:00.001Z' });
    expect(marks.adopt('aaaa', ahead)).toBe(false);
    expect(marks.adopt('aaaa', { locked: true, at: '+012026-01-01T00:00:00.000Z' })).toBe(false);
  });
});
