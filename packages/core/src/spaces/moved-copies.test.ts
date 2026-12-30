import { describe, expect, it } from 'vitest';
import { mergeMine, pruneMine, readMineFile, writeMineFile, type MineFile } from './mine-file.js';
import {
  copyMayGo,
  followMoves,
  mergeMoved,
  sharedHash,
  wholeHash,
  type MovedTo,
} from './moved-copies.js';

const list = (id: string, body: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n${body}`;
const AT = '2026-03-10T09:00:00.000Z';
const NOW = new Date('2026-03-10T10:00:00.000Z');
const go = (
  copy: string,
  move: MovedTo | undefined,
  moved: string | null,
  offered = false,
  known?: (task: string, field: 'pinned' | 'reminder') => boolean,
): boolean => copyMayGo({ copy, move, moved, offered, now: NOW, ...(known && { known }) });
const COPY = list('gro1', '- [ ] Milk [id:: mi01]\n- [ ] Eggs [id:: eg01]\n');

describe('a copy left behind by your own move (D-224 Q5)', () => {
  it('may go when it is the very text that moved, whatever became of it there', () => {
    const move: MovedTo = { to: 's-work1', at: AT, was: sharedHash(COPY) };
    expect(go(COPY, move, list('gro1', ''))).toBe(true);
    expect(go(`${COPY}- [ ] Tea [id:: te01]\n`, move, COPY)).toBe(false);
  });

  it('may go when all it says is there, under new IDs too', () => {
    const moved = list(
      'new1',
      '- [ ] Bread [id:: br01]\n- [ ] Eggs [id:: xx02]\n- [ ] Milk [id:: xx01]\n',
    );
    expect(go(COPY, undefined, moved)).toBe(true);
    expect(go(list('gro1', '- [ ] Milk\n- [ ] Milk\n'), undefined, moved)).toBe(false);
    expect(go(COPY, undefined, list('new1', '- [ ] Milk\n'))).toBe(false);
    expect(
      go(list('n1', 'Sea\n\nCity\n', 'note'), undefined, list('n1', 'City\nSea\n', 'note')),
    ).toBe(true);
  });

  it('stays while the list isn’t here, unless your own drive is about to bring it', () => {
    const move: MovedTo = { to: 'personal', at: AT, was: sharedHash(COPY), all: wholeHash(COPY) };
    expect(go(COPY, move, null)).toBe(false);
    expect(go(COPY, move, null, true)).toBe(true);
    expect(go(COPY, { to: 'personal', at: AT }, null, true)).toBe(false);
    expect(go(`${COPY}More\n`, move, null, true)).toBe(false);
  });

  it('stays with a pin or a reminder that the moved list never heard of', () => {
    const move: MovedTo = { to: 's-work1', at: AT, was: sharedHash(COPY), all: wholeHash(COPY) };
    const later = COPY.replace('Milk', 'Milk [reminder:: 2026-03-11T09:00]');
    expect(go(later, move, COPY)).toBe(false);
    expect(go(COPY.replace('Milk', 'Milk [pinned:: true]'), move, COPY)).toBe(false);
    // It went along, was done there, was taken off there, or rang already.
    expect(go(later, move, later)).toBe(true);
    expect(go(later, move, COPY.replace('[ ] Milk', '[x] Milk'))).toBe(true);
    expect(go(later, move, COPY, false, (id, field) => id === 'mi01' && field === 'reminder')).toBe(
      true,
    );
    expect(go(COPY.replace('Milk', 'Milk [reminder:: 2026-03-09T09:00]'), move, COPY)).toBe(true);
    // Under new IDs the task is known by its words.
    const renewed = COPY.replace('mi01', 'xx01').replace('gro1', 'new1');
    expect(go(later, { ...move, as: 'new1' }, renewed)).toBe(false);
  });

  it('is looked for where the list went on to, also back in the same space', async () => {
    const moves: Record<string, Record<string, MovedTo>> = {
      's-home1': { gro1: { to: 's-work1', at: AT } },
      's-work1': { gro1: { to: 's-home1', as: 'new1', at: AT }, oth1: { to: 'personal', at: AT } },
      's-loop1': { a001: { to: 's-loop2', at: AT } },
      's-loop2': { a001: { to: 's-loop1', at: AT } },
    };
    const follow = (space: string, id: string) =>
      followMoves(space, id, (each) => Promise.resolve(new Map(Object.entries(moves[each] ?? {}))));
    expect(await follow('s-home1', 'gro1')).toMatchObject({ to: 's-home1', as: 'new1' });
    expect(await follow('s-work1', 'oth1')).toMatchObject({ to: 'personal', as: 'oth1' });
    expect(await follow('s-home1', 'none')).toEqual({ to: null, as: 'none' });
    // Records that go round end somewhere.
    expect((await follow('s-loop1', 'a001')).as).toBe('a001');
  });

  it('is told by your own file: the later word counts, and it is forgotten after 90 days', () => {
    const now = new Date('2026-03-11T09:00:00.000Z');
    const file = (moved: Record<string, MovedTo>): MineFile => ({
      space: 's-home1',
      tasks: new Map(),
      moved: new Map(Object.entries(moved)),
    });
    const went: MovedTo = { to: 's-work1', as: 'new1', at: AT };
    const back: MovedTo = { to: 's-home1', at: '2026-03-10T10:00:00.000Z' };
    const [a, b] = [file({ gro1: went }), file({ gro1: back, oth1: went })];
    expect(mergeMine(a, b)).toEqual(mergeMine(b, a));
    expect(mergeMine(a, b).moved?.get('gro1')).toEqual(back);
    const read = readMineFile(writeMineFile(b), 's-home1', now);
    expect(read.kind === 'ok' && read.file.moved).toEqual(b.moved);
    expect(pruneMine(b, new Date('2026-07-01T00:00:00.000Z')).moved).toBeUndefined();
    expect(mergeMoved(new Map([['x', went]]), new Map())).toEqual(new Map([['x', went]]));
  });

  it('believes no broken or future record', () => {
    const text = JSON.stringify({
      flint: 1,
      space: 's-home1',
      tasks: {},
      moved: {
        '../x': { to: 's-work1', at: AT },
        bad1: { to: '../../etc', at: AT },
        bad2: { to: 's-work1' },
        far1: { to: 's-work1', at: '2099-01-01T00:00:00.000Z', was: 'x', as: '../y' },
      },
    });
    const now = new Date('2026-03-11T09:00:00.000Z');
    const read = readMineFile(text, 's-home1', now);
    expect(read.kind === 'ok' && [...(read.file.moved ?? [])]).toEqual([
      ['far1', { to: 's-work1', at: now.toISOString() }],
    ]);
  });
});
