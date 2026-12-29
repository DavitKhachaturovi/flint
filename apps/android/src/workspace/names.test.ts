import { describe, expect, it } from 'vitest';
import { capturedLabel, isUntitled, shownName } from './names';

const NOW = new Date(2026, 2, 10, 11, 20);

describe('the names rows show (NOTE-08, MOB-01, MOB-05)', () => {
  it('says when an untitled quick note was made, and leaves other names alone', () => {
    expect(shownName('Quick note 2026-03-10 0855', NOW)).toBe('Quick note, 08:55');
    expect(shownName('Quick note 2026-03-10 0855 (2)', NOW)).toBe('Quick note, 08:55');
    expect(shownName('Quick note 2026-03-07 1530', NOW)).toBe('Quick note, 7 March');
    expect(shownName('Quick note 2025-12-31 1530', NOW)).toBe('Quick note, 31 December 2025');
    expect(shownName('Quick note about acme', NOW)).toBe('Quick note about acme');
    expect(isUntitled('Quick note 2026-03-10 0855')).toBe(true);
    expect(isUntitled('Trip ideas')).toBe(false);
  });

  it('says when a picture was captured', () => {
    expect(capturedLabel('2026-03-10T08:41', NOW)).toBe('captured 08:41');
    expect(capturedLabel('2026-03-07T08:41', NOW)).toBe('captured 7 March');
    expect(capturedLabel('', NOW)).toBeNull();
  });
});
