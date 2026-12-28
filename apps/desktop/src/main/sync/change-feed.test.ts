import { DriveError } from '@flint/core/sync';
import { describe, expect, it, vi } from 'vitest';
import { ChangeFeed, type FeedSource, type FeedTimers } from './change-feed.js';

/** Drive's change feed for every account (the spaces preview's speed-up, 11 Dec 2026). */

function handTimers(): FeedTimers & {
  readonly waiting: () => number[];
  readonly fire: () => void;
} {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  return {
    setTimeout: (run, ms) => {
      pending.set(++next, { run, ms });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
    waiting: () => [...pending.values()].map((each) => each.ms),
    fire: () => {
      const due = [...pending];
      pending.clear();
      for (const [, each] of due) each.run();
    },
  };
}

/** A feed whose changes are set by hand; `fail` makes the next call throw. */
function source() {
  let counter = 0;
  const changed: { at: number; id: string }[] = [];
  let fail = false;
  const feed: FeedSource = {
    changesStart: () =>
      fail ? Promise.reject(new Error('offline')) : Promise.resolve(String(counter)),
    changes: (token) => {
      if (fail) return Promise.reject(new Error('offline'));
      const since = Number(token);
      return Promise.resolve({
        fileIds: changed.filter((each) => each.at > since).map((each) => each.id),
        token: String(counter),
      });
    },
  };
  return {
    feed,
    change: (id: string) => changed.push({ at: ++counter, id }),
    offline: (on: boolean) => {
      fail = on;
    },
  };
}

describe('the change feed', () => {
  it('first only takes the starting point; then says which files changed; nothing when nothing did', async () => {
    const timers = handTimers();
    const alex = source();
    const seen: [string, string[]][] = [];
    const feed = new ChangeFeed({
      sources: () => new Map([['alex@example.com', alex.feed]]),
      pace: () => 3_000,
      onChanges: (account, ids) => seen.push([account, [...ids]]),
      onGap: () => undefined,
      log: () => undefined,
      timers,
    });
    alex.change('old1');
    feed.start();
    await feed.now();
    expect(seen).toEqual([]);
    await vi.waitFor(() => expect(timers.waiting()).toEqual([3_000]));
    alex.change('spc1');
    alex.change('min1');
    await feed.now();
    expect(seen).toEqual([['alex@example.com', ['spc1', 'min1']]]);
    await feed.now();
    expect(seen).toHaveLength(1);
    feed.stop();
  });

  it('a call that fails starts afresh, and the account is told it had a gap once it answers', async () => {
    const timers = handTimers();
    const alex = source();
    const gaps: string[] = [];
    const seen: string[][] = [];
    const feed = new ChangeFeed({
      sources: () => new Map([['alex@example.com', alex.feed]]),
      pace: () => 30_000,
      onChanges: (_account, ids) => seen.push([...ids]),
      onGap: (account) => gaps.push(account),
      log: () => undefined,
      timers,
    });
    feed.start();
    await feed.now();
    alex.offline(true);
    alex.change('spc1');
    await feed.now();
    expect(gaps).toEqual([]);
    alex.offline(false);
    await feed.now();
    // Back: a new starting point, and the gap said once (what changed meanwhile syncs whole).
    expect(gaps).toEqual(['alex@example.com']);
    expect(seen).toEqual([]);
    alex.change('spc2');
    await feed.now();
    expect(seen).toEqual([['spc2']]);
    feed.stop();
  });

  it('the pace is asked for each next call; an account disconnected starts afresh when back', async () => {
    const timers = handTimers();
    const alex = source();
    let pace = 3_000;
    let connected = true;
    const seen: string[][] = [];
    const feed = new ChangeFeed({
      sources: () => new Map(connected ? [['alex@example.com', alex.feed]] : []),
      pace: () => pace,
      onChanges: (_account, ids) => seen.push([...ids]),
      onGap: () => undefined,
      log: () => undefined,
      timers,
    });
    feed.start();
    await feed.now();
    pace = 180_000;
    await feed.now();
    await vi.waitFor(() => expect(timers.waiting()).toEqual([180_000]));
    connected = false;
    await feed.now();
    alex.change('spc1');
    connected = true;
    await feed.now();
    expect(seen).toEqual([]);
    feed.stop();
    expect(timers.waiting()).toEqual([]);
  });

  it('an account that is signed out is asked rarely and logged once, until it is signed in again', async () => {
    let calls = 0;
    let signedOut = true;
    const logged: string[] = [];
    const feed = new ChangeFeed({
      sources: () =>
        new Map([
          [
            'alex@example.com',
            {
              changesStart: () => {
                calls++;
                return signedOut ? Promise.reject(new DriveError('auth')) : Promise.resolve('0');
              },
              changes: () => Promise.resolve({ fileIds: [], token: '0' }),
            },
          ],
        ]),
      pace: () => 3_000,
      onChanges: () => undefined,
      onGap: () => undefined,
      log: (message) => logged.push(message),
      timers: handTimers(),
    });
    feed.start();
    for (let each = 0; each < 200; each++) await feed.now();
    expect(calls).toBeLessThan(12);
    expect(logged).toHaveLength(1);
    // Signed in again: asked at once.
    signedOut = false;
    const before = calls;
    await feed.fresh();
    expect(calls).toBe(before + 1);
    feed.stop();
  });

  it('a feed that starts but never answers is asked less and less often; one answer puts it back', async () => {
    let calls = 0;
    let refuse = true;
    const gaps: string[] = [];
    const feed = new ChangeFeed({
      sources: () =>
        new Map([
          [
            'alex@example.com',
            {
              changesStart: () => Promise.resolve('0'),
              changes: () => {
                calls++;
                return refuse
                  ? Promise.reject(new Error('refused'))
                  : Promise.resolve({ fileIds: [], token: '0' });
              },
            },
          ],
        ]),
      pace: () => 3_000,
      onChanges: () => undefined,
      onGap: (account) => gaps.push(account),
      log: () => undefined,
      timers: handTimers(),
    });
    feed.start();
    for (let each = 0; each < 200; each++) await feed.now();
    expect(calls).toBeLessThan(12);
    expect(gaps.length).toBeLessThan(12);
    refuse = false;
    for (let each = 0; each < 70; each++) await feed.now();
    const before = calls;
    for (let each = 0; each < 5; each++) await feed.now();
    expect(calls - before).toBe(5);
    feed.stop();
  });

  it('a call under way with an old sign-in says nothing about the account signed in again', async () => {
    let refuse: (error: Error) => void = () => undefined;
    let old = true;
    const states: boolean[] = [];
    const feed = new ChangeFeed({
      sources: () =>
        new Map([
          [
            'alex@example.com',
            {
              changesStart: () =>
                old
                  ? new Promise<string>((_resolve, reject) => (refuse = reject))
                  : Promise.resolve('0'),
              changes: () => Promise.resolve({ fileIds: [], token: '0' }),
            },
          ],
        ]),
      pace: () => 3_000,
      onChanges: () => undefined,
      onGap: () => undefined,
      onSignedOut: (_account, out) => states.push(out),
      log: () => undefined,
      timers: handTimers(),
    });
    feed.start();
    await Promise.resolve();
    old = false;
    const again = feed.fresh();
    refuse(new DriveError('auth'));
    await again;
    await feed.now();
    expect(states).toEqual([false]);
    feed.stop();
  });
});

it('a source that wants to be asked less often is, and at once when Flint comes to the front (D-199)', async () => {
  const timers = handTimers();
  let now = 0;
  const asked: string[] = [];
  const counting = (name: string, every?: (pace: number) => number): FeedSource => ({
    changesStart: () => Promise.resolve('0'),
    changes: (token) => {
      asked.push(name);
      return Promise.resolve({ fileIds: [], token });
    },
    ...(every && { every }),
  });
  const sources = new Map([
    ['quick', counting('quick')],
    ['slow', counting('slow', (pace) => Math.max(pace, 3_000))],
  ]);
  const feed = new ChangeFeed({
    sources: () => sources,
    pace: () => 1_000,
    onChanges: () => undefined,
    onGap: () => undefined,
    log: () => undefined,
    timers,
    clock: () => now,
  });
  feed.start();
  await feed.now();
  asked.length = 0;
  const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
  await settled();
  asked.length = 0;
  for (let second = 0; second < 6; second++) {
    now += 1_000;
    timers.fire();
    await settled();
  }
  expect(asked.filter((name) => name === 'quick')).toHaveLength(6);
  expect(asked.filter((name) => name === 'slow')).toHaveLength(2);
  asked.length = 0;
  now += 10;
  await feed.now();
  expect(asked).toEqual(['quick', 'slow']);
  feed.stop();
});

it('an account that keeps failing sits out by time, not by turns, and holds up no other (D-199)', async () => {
  const timers = handTimers();
  let pace = 1_000;
  let failed = 0;
  let quick = 0;
  let release = (): void => undefined;
  const sources = new Map<string, FeedSource>([
    [
      'failing',
      {
        changesStart: () => Promise.resolve('0'),
        changes: () => {
          failed++;
          return Promise.reject(new DriveError('other', 'refused'));
        },
      },
    ],
    [
      'slow',
      {
        changesStart: () => new Promise((done) => (release = () => done('0'))),
        changes: (token) => Promise.resolve({ fileIds: [], token }),
      },
    ],
    [
      'quick',
      {
        changesStart: () => (quick++, Promise.resolve('0')),
        changes: (token) => (quick++, Promise.resolve({ fileIds: [], token })),
      },
    ],
  ]);
  const feed = new ChangeFeed({
    sources: () => sources,
    pace: () => pace,
    onChanges: () => undefined,
    onGap: () => undefined,
    log: () => undefined,
    timers,
  });
  feed.start();
  const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
  await settled();
  // Asked although the one before it hasn't answered yet.
  expect(quick).toBe(1);
  release();
  await settled();
  /** How long (ms) until it is asked again, at this pace. */
  const until = async (at: number): Promise<number> => {
    pace = at;
    const before = failed;
    let ms = 0;
    while (failed === before && ms < 600_000) {
      timers.fire();
      await settled();
      ms += at;
    }
    return ms;
  };
  for (let time = 0; time < 9; time++) await until(1_000);
  for (const at of [1_000, 10_000, 1_000]) {
    const ms = await until(at);
    expect(ms).toBeGreaterThanOrEqual(180_000);
    expect(ms).toBeLessThanOrEqual(180_000 + 3 * at);
  }
  feed.stop();
});
