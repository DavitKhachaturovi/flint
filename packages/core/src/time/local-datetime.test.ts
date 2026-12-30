import { describe, expect, it } from 'vitest';
import {
  atDefaultTime,
  formatLocalDateTime,
  nextSameTime,
  parseLocalDateTime,
  type LocalDateTime,
} from './local-datetime.js';

describe('nextSameTime (REM-11, D-220)', () => {
  const at = (hour: number, minute = 0): LocalDateTime => ({
    year: 2026,
    month: 12,
    day: 28,
    hour,
    minute,
    second: 0,
  });
  const now = new Date(2026, 11, 31, 14, 0);

  it('is today while that time is still to come', () => {
    expect(formatLocalDateTime(nextSameTime(at(15), now))).toBe('2026-12-31T15:00');
    expect(formatLocalDateTime(nextSameTime(at(14, 1), now))).toBe('2026-12-31T14:01');
  });

  it('is tomorrow once it has passed, also into a new year', () => {
    expect(formatLocalDateTime(nextSameTime(at(9), now))).toBe('2027-01-01T09:00');
    expect(formatLocalDateTime(nextSameTime(at(14), now))).toBe('2027-01-01T14:00');
  });
});

describe('atDefaultTime: a date-only reminder (04 §3, D-69)', () => {
  it('means its day at 10:00', () => {
    const parsed = parseLocalDateTime('2026-11-02');
    expect(parsed && atDefaultTime(parsed)).toEqual({
      year: 2026,
      month: 11,
      day: 2,
      hour: 10,
      minute: 0,
      second: 0,
    });
  });

  it('keeps a time that is given', () => {
    const parsed = parseLocalDateTime('2026-11-02T08:15');
    expect(parsed && atDefaultTime(parsed)).toMatchObject({ hour: 8, minute: 15 });
  });
});
