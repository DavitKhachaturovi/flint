/* eslint-disable @typescript-eslint/require-await -- the clock is moved by hand. */
import { describe, expect, it } from 'vitest';
import { RequestPace, retryAfter, WRITES_BURST } from './request-pace.js';

/** A pace whose waits move its own clock. */
function hand() {
  let now = 1_000_000;
  const pace = new RequestPace({ now: () => now, wait: async (ms) => void (now += ms) });
  return { pace, at: () => now, pass: (ms: number) => (now += ms) };
}

describe('how fast an account is asked (D-199)', () => {
  it('a burst of writes goes at once, then three a second; reads never wait for that', async () => {
    const { pace, at, pass } = hand();
    const start = at();
    for (let write = 0; write < WRITES_BURST; write++) await pace.ready(true);
    await pace.ready(false);
    expect(at()).toBe(start);
    for (let write = 0; write < 30; write++) await pace.ready(true);
    expect((at() - start) / 1000).toBeCloseTo(10, 0);
    // Saved up again after a while, never more than the burst.
    pass(60 * 60_000);
    const later = at();
    for (let write = 0; write < WRITES_BURST; write++) await pace.ready(true);
    expect(at()).toBe(later);
    await pace.ready(true);
    expect(at()).toBeGreaterThan(later);
  });

  it('a busy provider holds every request, the longest wait asked for', async () => {
    const { pace, at } = hand();
    const start = at();
    pace.hold(5_000);
    pace.hold(1_000);
    await pace.ready(false);
    expect(at() - start).toBe(5_000);
  });

  it('never goes by the PC’s clock: set back, nothing waits for it', async () => {
    const waits: number[] = [];
    const real = Date.now;
    try {
      const pace = new RequestPace({ wait: async (ms) => void waits.push(ms) });
      await pace.ready(true);
      Date.now = () => real() - 3_600_000;
      await pace.ready(true);
      expect(waits).toEqual([]);
    } finally {
      Date.now = real;
    }
  });

  it('held longer while it waits: waits for that too, and never spins on a clock that stands', async () => {
    const waits: number[] = [];
    const pace: RequestPace = new RequestPace({
      now: () => 0,
      wait: async (ms) => {
        if (waits.push(ms) === 1) pace.hold(9_000);
      },
    });
    pace.hold(5_000);
    await pace.ready(false);
    expect(waits).toEqual([5_000, 9_000]);
  });

  it('reads Retry-After as seconds or a date', () => {
    const said = (value: string) => new Response('', { headers: { 'Retry-After': value } });
    expect(retryAfter(said('7'))).toBe(7_000);
    const now = Date.UTC(2026, 2, 10, 9, 0, 0);
    expect(retryAfter(said('Tue, 10 Mar 2026 09:00:20 GMT'), now)).toBe(20_000);
    for (const value of ['0', 'soon', '']) expect(retryAfter(said(value))).toBeNull();
    expect(retryAfter(new Response(''))).toBeNull();
  });
});
