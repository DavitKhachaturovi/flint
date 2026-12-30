import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOK_AGAIN_MS, lookAgain } from './look-again.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('lookAgain (MEDIA-01, D-222)', () => {
  it('finds a file that comes later, says so once, and stops', async () => {
    let there = false;
    const exists = vi.fn(() => Promise.resolve(there));
    const found = vi.fn();
    lookAgain({ exists, shown: () => true, found });
    await vi.advanceTimersByTimeAsync(3000);
    expect(exists).toHaveBeenCalledTimes(2);
    expect(found).not.toHaveBeenCalled();
    there = true;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(exists).toHaveBeenCalledTimes(3);
    expect(found).toHaveBeenCalledTimes(1);
  });

  it('asks less often as time goes by, also after a look that failed', async () => {
    const exists = vi.fn(() => Promise.reject(new Error('busy')));
    lookAgain({ exists, shown: () => true, found: () => undefined });
    const first = LOOK_AGAIN_MS.reduce((sum, wait) => sum + wait, 0);
    await vi.advanceTimersByTimeAsync(first);
    expect(exists).toHaveBeenCalledTimes(LOOK_AGAIN_MS.length);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exists).toHaveBeenCalledTimes(LOOK_AGAIN_MS.length + 2);
  });

  it('stops when the note is no longer shown, also while it asks', async () => {
    let shown = true;
    const found = vi.fn();
    const exists = vi.fn(() => {
      shown = false;
      return Promise.resolve(true);
    });
    lookAgain({ exists, shown: () => shown, found });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(exists).toHaveBeenCalledTimes(1);
    expect(found).not.toHaveBeenCalled();
  });
});
