import { describe, expect, it } from 'vitest';
import {
  mergeSpaceGroups,
  readSpaceGroups,
  writeSpaceGroups,
  type SpaceGroup,
} from './space-groups.js';

/** SPACE-02: a space's groups merged three ways by ID, as personal sync merges groups (D-161 Q3). */
const group = (id: string, name: string, ...lists: string[]): SpaceGroup => ({ id, name, lists });

describe('a space’s groups (SPACE-02)', () => {
  it('a group made on one side arrives; members added on both sides are all kept', () => {
    const base = [group('g-home', 'Home', 'gro1')];
    const mine = [group('g-home', 'Home', 'gro1', 'fla1'), group('g-trip', 'Trip', 'trp1')];
    const theirs = [group('g-home', 'Home', 'gro1', 'car1')];
    expect(mergeSpaceGroups(base, mine, theirs)).toEqual([
      // (In the order the space has them, then this side's new ones: D-206.)
      group('g-home', 'Home', 'gro1', 'car1', 'fla1'),
      group('g-trip', 'Trip', 'trp1'),
    ]);
  });

  it('deleted on one side and unchanged on the other: gone; changed there: kept', () => {
    const base = [group('g-home', 'Home', 'gro1')];
    expect(mergeSpaceGroups(base, [], [group('g-home', 'Home', 'gro1')])).toEqual([]);
    expect(mergeSpaceGroups(base, [], [group('g-home', 'House', 'gro1')])).toEqual([
      group('g-home', 'House', 'gro1'),
    ]);
  });

  it('a rename on one side is taken; on both, this side’s', () => {
    const base = [group('g-home', 'Home')];
    expect(
      mergeSpaceGroups(base, [group('g-home', 'Home')], [group('g-home', 'House')])[0]?.name,
    ).toBe('House');
    expect(
      mergeSpaceGroups(base, [group('g-home', 'Flat')], [group('g-home', 'House')])[0]?.name,
    ).toBe('Flat');
  });

  it('a list moved into different groups on each side ends up in one', () => {
    const base = [group('g-a', 'A'), group('g-b', 'B')];
    const merged = mergeSpaceGroups(
      base,
      [group('g-a', 'A', 'gro1'), group('g-b', 'B')],
      [group('g-a', 'A'), group('g-b', 'B', 'gro1')],
    );
    expect(merged.flatMap((each) => each.lists)).toEqual(['gro1']);
  });

  it('another member’s file: bad names, IDs and doubles are left out', () => {
    const read = readSpaceGroups(
      JSON.stringify({
        flint: 1,
        groups: [
          { id: 'g-ok', name: 'Fine', lists: ['gro1', 'gro1', '../x', 7] },
          { id: 'g-ok', name: 'Twice', lists: [] },
          { id: '../g', name: 'Bad ID', lists: [] },
          { id: 'g-rtl', name: 'Sam‮gnp.exe', lists: [] },
          { id: 'g-long', name: 'x'.repeat(500), lists: [] },
        ],
      }),
    );
    expect(read).toEqual([group('g-ok', 'Fine', 'gro1')]);
    expect(readSpaceGroups(writeSpaceGroups(read))).toEqual(read);
    expect(readSpaceGroups('not json')).toEqual([]);
  });
});
