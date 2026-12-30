import { describe, expect, it } from 'vitest';
import { mergeMine, pruneMine, readMineFile, writeMineFile, type MineFile } from './mine-file.js';
import { copyMayGo, mergeMoved, sharedHash, type MovedTo } from './moved-copies.js';

const list = (id: string, body: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n${body}`;
const AT = '2026-03-10T09:00:00.000Z';
const COPY = list('gro1', '- [ ] Milk [id:: mi01]\n- [ ] Eggs [id:: eg01]\n');

describe('a copy left behind by your own move (D-224 Q5)', () => {
  it('may go when it is the very text that moved, whatever became of it there', () => {
    const move: MovedTo = { to: 's-work1', at: AT, was: sharedHash(COPY) };
    expect(copyMayGo(COPY, move, list('gro1', ''))).toBe(true);
    // Your own pin on it is no change.
    const pinned = COPY.replace('Milk', 'Milk [pinned:: true]');
    expect(copyMayGo(pinned, move, list('gro1', ''))).toBe(true);
    expect(copyMayGo(`${COPY}- [ ] Tea [id:: te01]\n`, move, COPY)).toBe(false);
  });

  it('may go when all it says is there, under new IDs too', () => {
    const moved = list(
      'new1',
      '- [ ] Bread [id:: br01]\n- [ ] Eggs [id:: xx02]\n- [ ] Milk [id:: xx01]\n',
    );
    expect(copyMayGo(COPY, undefined, moved)).toBe(true);
    expect(copyMayGo(list('gro1', '- [ ] Milk\n- [ ] Milk\n'), undefined, moved)).toBe(false);
    expect(copyMayGo(COPY, undefined, list('new1', '- [ ] Milk\n'))).toBe(false);
    expect(
      copyMayGo(list('n1', 'Sea\n\nCity\n', 'note'), undefined, list('n1', 'City\nSea\n', 'note')),
    ).toBe(true);
  });

  it('stays while the list isn’t here, unless your own drive is about to bring it', () => {
    const move: MovedTo = { to: 'personal', at: AT, was: sharedHash(COPY) };
    expect(copyMayGo(COPY, move, null)).toBe(false);
    expect(copyMayGo(COPY, move, null, true)).toBe(true);
    expect(copyMayGo(COPY, { to: 'personal', at: AT }, null, true)).toBe(false);
    expect(copyMayGo(`${COPY}More\n`, move, null, true)).toBe(false);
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
