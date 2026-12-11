import { describe, expect, it } from 'vitest';
import {
  mergeSpaceItems,
  readSpaceItems,
  writeSpaceItems,
  type ItemTimes,
  type SpaceItem,
} from './space-items.js';

/** D-190 Q12: who created and who last changed each item of a space, merged by time. */
const item = (own: ItemTimes, tasks: Record<string, ItemTimes> = {}): SpaceItem => ({
  ...own,
  tasks: new Map(Object.entries(tasks)),
});
const present = (lists: string[], tasks: Record<string, string>) => ({
  lists: new Set(lists),
  tasks: new Map(Object.entries(tasks)),
});

describe('a space’s items.json (D-190 Q12)', () => {
  it('what changed here since the base is this member’s; the rest keeps who it was', () => {
    const base = new Map([
      [
        'gro1',
        item(
          { c: 1, t: 1, cp: 'sam', tp: 'sam' },
          {
            eg01: { c: 1, t: 1, cp: 'sam', tp: 'sam' },
            mi01: { c: 1, t: 1, cp: 'sam', tp: 'sam' },
          },
        ),
      ],
    ]);
    const mine = new Map([
      [
        'gro1',
        item({ c: 1, t: 1 }, { eg01: { c: 1, t: 5 }, mi01: { c: 1, t: 1 }, te01: { c: 6, t: 6 } }),
      ],
    ]);
    const merged = mergeSpaceItems(
      base,
      mine,
      base,
      'alex',
      present(['gro1'], { eg01: 'gro1', mi01: 'gro1', te01: 'gro1' }),
    );
    const tasks = merged.get('gro1')?.tasks;
    expect(tasks?.get('eg01')).toEqual({ c: 1, cp: 'sam', t: 5, tp: 'alex' });
    expect(tasks?.get('mi01')).toEqual({ c: 1, cp: 'sam', t: 1, tp: 'sam' });
    expect(tasks?.get('te01')).toEqual({ c: 6, cp: 'alex', t: 6, tp: 'alex' });
  });

  it('two copies: the earlier created with its creator, the later change with its person; same either way', () => {
    const a = new Map([
      ['gro1', item({}, { eg01: { c: 2, t: 9, cp: 'alex', tp: 'alex', tb: 'Claude' } })],
    ]);
    const b = new Map([['gro1', item({}, { eg01: { c: 1, t: 4, cp: 'sam', tp: 'sam' } })]]);
    const where = present(['gro1'], { eg01: 'gro1' });
    const one = writeSpaceItems(mergeSpaceItems(null, a, b, undefined, where));
    expect(one).toBe(writeSpaceItems(mergeSpaceItems(null, b, a, undefined, where)));
    expect(readSpaceItems(one).get('gro1')?.tasks.get('eg01')).toEqual({
      c: 1,
      cp: 'sam',
      t: 9,
      tp: 'alex',
      tb: 'Claude',
    });
  });

  it('only what the merged space holds is kept, each task under the list it is in now', () => {
    const mine = new Map([
      ['gro1', item({ c: 1 }, { eg01: { c: 1, t: 1 }, gone: { c: 1, t: 1 } })],
      ['old1', item({ c: 1 })],
    ]);
    const merged = mergeSpaceItems(
      null,
      mine,
      new Map(),
      undefined,
      present(['gro1', 'fla1'], { eg01: 'fla1' }),
    );
    expect([...merged.keys()].sort()).toEqual(['fla1', 'gro1']);
    expect([...(merged.get('fla1')?.tasks.keys() ?? [])]).toEqual(['eg01']);
    expect(merged.get('gro1')?.tasks.size).toBe(0);
  });

  it('another member’s file: bad IDs, times and labels are left out', () => {
    const read = readSpaceItems(
      JSON.stringify({
        flint: 1,
        items: {
          gro1: {
            c: 1,
            t: 'soon',
            cp: 'Sam‮gnp.exe',
            tasks: { eg01: { c: 2, tp: 'sam@example.com' }, '../x': { c: 3 } },
          },
          '../bad': { c: 1 },
        },
      }),
    );
    expect([...read.keys()]).toEqual(['gro1']);
    expect(read.get('gro1')).toEqual(item({ c: 1 }, { eg01: { c: 2, tp: 'sam@example.com' } }));
  });
});
