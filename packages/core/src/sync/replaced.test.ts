/** D-190 Q9 for personal sync: which versions a write replaced, and merging bookkeeping files. */
import { describe, expect, it } from 'vitest';
import { SIDE_BY_SIDE_MS, mergeJson, madeAtOnce, startedFrom, writtenOver } from './replaced.js';

const version = (id: string, revision: string, minutes: number) => ({
  id,
  revision,
  modifiedTime: Date.UTC(2026, 2, 10, 9, minutes),
});

describe('writtenOver', () => {
  it('a content that was there before and came back since: the one of that time', () => {
    const versions = [
      version('1', 'a', 0),
      version('2', 'b', 10),
      version('3', 'a', 20),
      version('4', 'mine', 30),
      version('5', 'a', 40),
    ];
    const at = (minutes: number) => Date.UTC(2026, 2, 10, 9, minutes);
    expect(writtenOver(versions, { from: 'a', fromTime: at(20) })).toBe(2);
    expect(writtenOver(versions, { from: 'a', fromTime: at(5) })).toBe(0);
    expect(writtenOver(versions, { from: 'a' })).toBe(4);
    // The very version Drive named, whatever the times say.
    expect(writtenOver(versions, { from: 'a', over: '3', fromTime: at(5) })).toBe(2);
    expect(writtenOver(versions, { from: 'a', over: '9', fromTime: at(20) })).toBe(-1);
    expect(writtenOver(versions, { from: 'gone', fromTime: at(20) })).toBe(-1);
  });
});

describe('madeAtOnce', () => {
  it('names what landed between the version written over and this PC’s own', () => {
    const versions = [version('1', 'a', 0), version('2', 'theirs', 30), version('3', 'mine', 30)];
    expect(madeAtOnce(versions, 0, 2)).toEqual([
      { id: '2', revision: 'theirs', had: '1', start: '1' },
    ]);
  });

  it('nothing between, or the version written over no longer stored: nothing', () => {
    const versions = [version('1', 'a', 0), version('2', 'mine', 30)];
    expect(madeAtOnce(versions, 0, 1)).toEqual([]);
    expect(madeAtOnce(versions, -1, 1)).toEqual([]);
  });

  it('names one that landed on this PC’s own right away, not one made later', () => {
    const after = (minutes: number) => [
      version('1', 'a', 0),
      version('2', 'mine', 30),
      version('3', 'theirs', minutes),
    ];
    expect(madeAtOnce(after(31), 0, 1)).toEqual([
      { id: '3', revision: 'theirs', had: '2', start: '1', landed: true },
    ]);
    expect(madeAtOnce(after(40), 0, 1)).toEqual([]);
    // Found late: this PC's own version is what may be missing now.
    expect(madeAtOnce(after(31), 0, 1, { late: true })).toEqual([
      { id: '2', revision: 'mine', had: '1', start: '1' },
    ]);
    expect(madeAtOnce(after(40), 0, 1, { late: true })).toEqual([]);
    // What followed is this PC's own next write.
    expect(madeAtOnce(after(31), 0, 1, { late: true, ours: new Set([2]) })).toEqual([]);
  });

  it('a content that came back later is written over where it last was', () => {
    const versions = [
      version('1', 'a', 0),
      version('2', 'b', 10),
      version('3', 'a', 20),
      version('4', 'mine', 30),
    ];
    expect(madeAtOnce(versions, 2, 3)).toEqual([]);
    expect(madeAtOnce(versions, 0, 3)).toEqual([]);
  });

  it('the merge base is older than every write made side by side', () => {
    const versions = [version('1', 'a', 0), version('2', 'b', 29), version('3', 'c', 30)];
    expect(startedFrom(versions, 1)).toBe(0);
    expect(startedFrom([version('1', 'a', 0), version('2', 'b', 30)], 0)).toBe(0);
    expect(SIDE_BY_SIDE_MS).toBeGreaterThan(60_000);
  });
});

describe('mergeJson', () => {
  it('groups: each side’s new group stays, a group one side deleted goes', () => {
    const old = { id: 'g-old', name: 'Old', lists: ['a'] };
    const home = { id: 'g-home', name: 'Home', lists: ['b'] };
    const work = { id: 'g-work', name: 'Work', lists: ['c'] };
    expect(mergeJson({ groups: [old] }, { groups: [old, home] }, { groups: [work] })).toEqual({
      groups: [home, work],
    });
  });

  it('groups: members added on both sides stay, one taken out goes', () => {
    const group = (...lists: string[]) => ({ groups: [{ id: 'g', name: 'G', lists }] });
    expect(mergeJson(group('a', 'b'), group('a', 'b', 'c'), group('b', 'd'))).toEqual(
      group('b', 'c', 'd'),
    );
  });

  it('deletions: both kept; for one list the later record whole', () => {
    const early = { how: 'deleted', at: 5, device: 'A' };
    const late = { how: 'unsynced', at: 9, device: 'B' };
    expect(
      mergeJson({ removed: {} }, { removed: { x: early, y: early } }, { removed: { x: late } }),
    ).toEqual({ removed: { x: late, y: early } });
  });

  it('task times: the later record of a task, and fields a newer Flint added stay', () => {
    const items = (tasks: object, extra: object = {}) => ({ items: { l: { tasks, ...extra } } });
    expect(
      mergeJson(
        items({ t1: { c: 1, t: 1 } }),
        items({ t1: { c: 1, t: 4 }, t2: { c: 3, t: 3 } }),
        items({ t1: { c: 1, t: 6, tb: 'agent' } }, { future: true }),
      ),
    ).toEqual(items({ t1: { c: 1, t: 6, tb: 'agent' }, t2: { c: 3, t: 3 } }, { future: true }));
  });

  it('a key named like Object’s own is only data', () => {
    const theirs = JSON.parse('{"items":{"__proto__":{"x":1}}}') as unknown;
    const out = mergeJson({ items: {} }, { items: { a: {} } }, theirs) as { items: object };
    expect(Object.keys(out.items).sort()).toEqual(['__proto__', 'a']);
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});
