import { describe, expect, it } from 'vitest';
import { isSyncAction, waitingCount, waitingText } from './sync.js';

const lists = (...names: string[]) => names.map((name) => ({ listId: name, name }));
const files = (...names: string[]) => names.map((name) => ({ name, size: 1_932_735_283 }));

describe('what a full drive keeps from syncing (D-198)', () => {
  it('names the lists, a few at most, and one attachment by its name and size', () => {
    expect(waitingText({ waiting: lists('Groceries') })).toBe('Groceries');
    expect(waitingText({ waiting: lists('Groceries', 'Trip'), files: files('a', 'b') })).toBe(
      'Groceries, Trip and 2 attachments',
    );
    expect(waitingText({ files: files('flight.mp4') })).toBe('flight.mp4 (1.8 GB)');
    expect(waitingText({ waiting: lists('A', 'B', 'C', 'D') })).toBe('A, B, C and D');
    expect(waitingText({ waiting: lists('A', 'B', 'C', 'D', 'E') })).toBe('A, B, C and 2 more');
    expect(waitingText({})).toBe('');
  });

  it('counts them for the short message', () => {
    expect(waitingCount({ waiting: lists('A') })).toBe('1 list isn’t syncing');
    expect(waitingCount({ waiting: lists('A', 'B'), files: files('x') })).toBe(
      '2 lists aren’t syncing',
    );
    expect(waitingCount({ files: files('x', 'y') })).toBe('2 attachments aren’t syncing');
    expect(waitingCount({})).toBe('your changes stay on this PC');
  });

  it('Free up space names one of the two providers', () => {
    expect(isSyncAction({ kind: 'free-space', provider: 'google' })).toBe(true);
    expect(isSyncAction({ kind: 'free-space', provider: 'https://example.com' })).toBe(false);
    expect(isSyncAction({ kind: 'free-space' })).toBe(false);
  });
});
