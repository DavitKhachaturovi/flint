import { describe, expect, it } from 'vitest';
import {
  mergeSpaceRemoved,
  readSpaceRemoved,
  withUnshared,
  writeSpaceRemoved,
} from './space-removed.js';

/** D-190 Q15: a space's removed.json, the lists members took out of it. */
describe('a space’s removed.json (D-190 Q15)', () => {
  it('records who took a list out and when; reads back as written; a second take-out keeps the first', () => {
    const once = withUnshared(undefined, ['gro1'], 'Alex@Example.com', 1000);
    expect(readSpaceRemoved(once).get('gro1')).toEqual({
      how: 'unshared',
      at: 1000,
      by: 'alex@example.com',
    });
    expect(writeSpaceRemoved(readSpaceRemoved(once))).toBe(once);
    const twice = withUnshared(once, ['gro1', 'rep1'], 'sam@example.com', 2000);
    expect(readSpaceRemoved(twice).get('gro1')?.by).toBe('alex@example.com');
    expect(readSpaceRemoved(twice).get('rep1')?.by).toBe('sam@example.com');
  });

  it('copies merge per list, the later record winning, the same either way round', () => {
    const a = readSpaceRemoved(withUnshared(undefined, ['gro1'], 'alex@example.com', 1000));
    const b = readSpaceRemoved(withUnshared(undefined, ['gro1', 'rep1'], 'sam@example.com', 2000));
    expect(writeSpaceRemoved(mergeSpaceRemoved(a, b))).toBe(
      writeSpaceRemoved(mergeSpaceRemoved(b, a)),
    );
    expect(mergeSpaceRemoved(a, b).get('gro1')?.by).toBe('sam@example.com');
  });

  it('another member’s file: bad IDs, kinds, times and names are dropped, never trusted', () => {
    const read = readSpaceRemoved(
      JSON.stringify({
        flint: 1,
        removed: {
          gro1: { how: 'unshared', at: 1000, by: 'alex@example.com' },
          '../x': { how: 'unshared', at: 1000, by: 'alex@example.com' },
          rep1: { how: 'deleted', at: 1000, by: 'alex@example.com' },
          not1: { how: 'unshared', at: 'yesterday', by: 'alex@example.com' },
          bad1: { how: 'unshared', at: 1000, by: 'Sam‮gnp.exe' },
        },
      }),
    );
    expect([...read.keys()]).toEqual(['gro1']);
    expect(readSpaceRemoved('not json').size).toBe(0);
    expect(readSpaceRemoved(undefined).size).toBe(0);
  });

  it('over the cap the newest records are kept, never the first by ID; another copy’s times no later than its upload', () => {
    const removed: Record<string, unknown> = {};
    for (let n = 0; n < 10_000; n++)
      removed[`a${String(n).padStart(5, '0')}`] = { how: 'unshared', at: 1, by: 'x@example.com' };
    removed['zzz1'] = { how: 'unshared', at: 5000, by: 'alex@example.com' };
    const read = readSpaceRemoved(JSON.stringify({ flint: 1, removed }));
    expect(read.size).toBe(10_000);
    expect(read.get('zzz1')?.by).toBe('alex@example.com');
    const future = withUnshared(undefined, ['gro1'], 'alex@example.com', 9_999_999_999_999);
    expect(readSpaceRemoved(future, 1000).get('gro1')?.at).toBe(1000);
  });
});
