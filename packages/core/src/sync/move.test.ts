/** SYNC-01 (D-197): your own lists moved between Google Drive and OneDrive, the other PCs following. */
import { describe, expect, it } from 'vitest';
import { CutPc, type Stop } from '../../test/cut-off-pcs.js';
import { numbers } from '../../test/several-lists.js';
import { DriveError } from './drive.js';
import { FakeDrive } from './fake-drive.js';
import { MoveError, sideOf } from './move.js';

type Where = 'google' | 'microsoft';

const note = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${lines.join('\n')}\n`;
const task = (id: string, text: string, done = false): string =>
  `- [${done ? 'x' : ' '}] ${text} [id:: ${id}]`;
const list = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${lines.join('\n')}\n`;

const NOTE = note('n1', 'one', '', 'two', '', 'three');
const LIST = list('k1', task('t1', 'Milk'), task('t2', 'Eggs'));

function places() {
  FakeDrive.like = 'google';
  const google = new FakeDrive();
  FakeDrive.like = 'onedrive';
  const microsoft = new FakeDrive();
  FakeDrive.like = 'google';
  return { google, microsoft };
}

function pcOf(name: string, both: ReturnType<typeof places>, at: Where = 'google'): CutPc {
  const pc = new CutPc(name, both[at]);
  pc.places = both;
  pc.state.provider = at;
  return pc;
}

/** Two or three PCs with a list, a note and a list to delete, all synced on Google Drive. */
async function start(names: readonly string[] = ['DESKTOP', 'LAPTOP']) {
  const both = places();
  const pcs = names.map((name) => pcOf(name, both));
  const [first] = pcs as [CutPc];
  first.lists.set('n1', { name: 'Trip', text: NOTE });
  first.lists.set('k1', { name: 'Groceries', text: LIST });
  first.lists.set('n2', { name: 'Old', text: note('n2', 'old') });
  for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
  return { both, pcs };
}

async function settle(pcs: readonly CutPc[]): Promise<void> {
  for (let round = 0; round < 5; round++) for (const pc of pcs) await pc.sync();
}

/** Goes on with a move until it is through, as Flint does after a restart or back online. */
async function through(run: () => Promise<void>, pc: CutPc): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt++)
    try {
      await run();
      return;
    } catch (error) {
      if (error instanceof MoveError && !['unsettled', 'busy'].includes(error.problem)) throw error;
      if (String(error).includes('closed')) pc.restart();
    }
  throw new Error('never through');
}

const textsOf = (pcs: readonly CutPc[]): string[][] =>
  pcs.map((pc) => [...pc.lists.keys()].sort().map((id) => `${id}: ${pc.text(id)}`));

const both = (pcs: readonly CutPc[]): void => {
  const [first, ...others] = textsOf(pcs);
  for (const other of others) expect(other).toEqual(first);
};

describe('moving your own lists (D-197)', () => {
  it('copies every file, marks the old place, and this PC goes on at the new one', async () => {
    const { both: at, pcs } = await start();
    const [a] = pcs as [CutPc];
    const before = textsOf([a]);
    await a.move('microsoft');
    expect(a.state.provider).toBe('microsoft');
    expect(a.state.folderPath).toContain('Flint');
    expect(at.microsoft.contents()).toEqual(at.google.contents());
    expect(at.microsoft.contents('meta').has('items.json')).toBe(
      at.google.contents('meta').has('items.json'),
    );
    const old = JSON.parse(at.google.contents('meta').get('compat.json') ?? '{}') as object;
    expect(old).toMatchObject({
      sync: 2,
      moved: { provider: 'microsoft', account: 'you@example.com', device: 'DESKTOP' },
    });
    const now = JSON.parse(at.microsoft.contents('meta').get('compat.json') ?? '{}') as object;
    expect(now).toMatchObject({ sync: 1 });
    expect(now).not.toHaveProperty('filling');
    // Nothing is taken for new, changed or deleted, and nothing is written again.
    a.uploads = 0;
    expect(await a.sync()).toBe('synced');
    expect(textsOf([a])).toEqual(before);
    expect(a.uploads).toBe(0);
  });

  it('the other PC pauses, says where, and goes along with what it had not sent yet', async () => {
    const { pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    a.edit('k1', (text) => text.replace('[ ] Milk', '[x] Milk'));
    a.leave('n2', 'deleted');
    await a.move('microsoft');
    expect(await b.sync()).toBe('moved');
    expect(b.text('n1')).toContain('three from B');
    await b.follow('microsoft');
    await settle(pcs);
    both(pcs);
    expect(a.text('n1')).toBe(NOTE.replace('three', 'three from B'));
    expect(b.text('k1')).toContain('[x] Milk');
    expect(b.lists.has('n2')).toBe(false);
  });

  it('a Flint from before this pauses too, by the sync version', async () => {
    const { both: at, pcs } = await start();
    await (pcs[0] as CutPc).move('microsoft');
    const compat = JSON.parse(at.google.contents('meta').get('compat.json') ?? '{}') as {
      sync: number;
    };
    expect(compat.sync).toBeGreaterThan(1);
  });

  it('written to the old place after it was copied: not taken for deleted in the new one', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
    // B's sync began before the mark, and writes only once A is done.
    const google = at.google.as();
    b.before = async (step) => {
      if (step !== 'drive update n1') return;
      b.before = null;
      await a.move('microsoft');
    };
    await b.sync();
    expect(at.google.contents().get('Trip')).toContain('late from B');
    expect(at.microsoft.contents().get('Trip')).not.toContain('late from B');
    expect(google).toBeDefined();
    await b.follow('microsoft');
    await settle(pcs);
    both(pcs);
    expect(a.text('n1')).toBe(NOTE.replace('three', 'three\nlate from B'));
  });

  it('written there between the copy and the mark, by a PC never seen again: it is copied too', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    b.edit('n1', (text) => text.replace('three', 'three\nlast from B'));
    a.before = async (step) => {
      const marked = at.google.contents('meta').get('compat.json')?.includes('"moved"');
      if (step !== 'drive update compat.json' || at.microsoft.contents().size < 3 || marked) return;
      a.before = null;
      await b.sync();
    };
    await a.move('microsoft');
    expect(at.google.contents().get('Trip')).toContain('last from B');
    await a.sync();
    expect(a.text('n1')).toBe(NOTE.replace('three', 'three\nlast from B'));
  });

  it('a list made at the old place after it was copied goes up; one deleted before, edited here, comes back whole', async () => {
    const { pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    a.edit('n2', (text) => text.replace('old', 'old\nlast from A'));
    await a.sync();
    a.leave('n2', 'deleted');
    b.edit('n2', (text) => text.replace('old', 'older'));
    b.lists.set('n3', { name: 'New', text: note('n3', 'new') });
    b.before = async (step) => {
      if (step !== 'drive create') return;
      b.before = null;
      await a.move('microsoft');
    };
    await b.sync();
    await b.follow('microsoft');
    await settle(pcs);
    both(pcs);
    expect(a.text('n3')).toBe(note('n3', 'new'));
    expect(a.text('n2')).toContain('older');
    expect(a.text('n2')).toContain('last from A');
  });

  it('back to the place it left: what was there is replaced, a PC that never moved catches up', async () => {
    const { both: at, pcs } = await start(['DESKTOP', 'LAPTOP', 'TABLET']);
    const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
    c.edit('k1', (text) => text.replace('Eggs', 'Eggs ten'));
    await a.move('microsoft');
    await b.follow('microsoft');
    a.leave('n2', 'deleted');
    a.edit('n1', (text) => text.replace('one', 'one later'));
    await settle([a, b]);
    expect(await c.sync()).toBe('moved');
    await a.move('google');
    expect([...at.google.contents().keys()].sort()).toEqual(['Groceries', 'Trip']);
    expect(await b.sync()).toBe('moved');
    await b.follow('google');
    await settle(pcs);
    both(pcs);
    expect(c.lists.has('n2')).toBe(false);
    expect(c.text('n1')).toContain('one later');
    expect(a.text('k1')).toContain('Eggs ten');
  });

  it('a place another PC uses is never emptied: both have everything', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    const other = pcOf('TABLET', at, 'microsoft');
    other.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
    await other.sync();
    await a.move('microsoft');
    await b.follow('microsoft');
    await settle([...pcs, other]);
    both([...pcs, other]);
    expect([...other.lists.keys()].sort()).toEqual(['k1', 'n1', 'n2', 'n9']);
  });

  it('cancelled: as it was, here and there', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    a.before = (step) => {
      if (step === 'drive create' && at.microsoft.contents().size > 0) a.giveUp = true;
      return Promise.resolve();
    };
    await expect(a.move('microsoft')).rejects.toMatchObject({ problem: 'cancelled' });
    a.before = null;
    expect(at.microsoft.names()).toEqual([]);
    expect(a.state.moving).toBeNull();
    a.edit('n1', (text) => text.replace('one', 'one more'));
    await settle(pcs);
    both(pcs);
    expect(b.text('n1')).toContain('one more');
  });

  it('no room there: said whose, nothing changed, and it goes through once there is', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    at.microsoft.quota = 200;
    const error = await a.move('microsoft').catch((each: unknown) => each);
    expect(error).toBeInstanceOf(DriveError);
    expect(error).toMatchObject({ problem: 'quota' });
    expect(sideOf(error)).toBe('to');
    expect(await b.sync()).toBe('synced');
    await a.cancel('microsoft');
    expect(at.microsoft.names()).toEqual([]);
    expect(await a.sync()).toBe('synced');
    at.microsoft.quota = Number.POSITIVE_INFINITY;
    await a.move('microsoft');
    expect(at.microsoft.contents()).toEqual(at.google.contents());
  });

  it('not this account: said, and nothing changes', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    await a.move('microsoft');
    FakeDrive.like = 'onedrive';
    b.places = { google: at.google, microsoft: new FakeDrive() };
    FakeDrive.like = 'google';
    await expect(b.follow('microsoft')).rejects.toMatchObject({ problem: 'not-there' });
    expect(b.state.provider).toBe('google');
    b.places = at;
    await b.follow('microsoft');
    await settle(pcs);
    both(pcs);
  });

  it('left half-way by a PC that is gone: another one brings it to an end after an hour', async () => {
    const { both: at, pcs } = await start();
    const [a, b] = pcs as [CutPc, CutPc];
    // Marked, and never finished.
    let marked = false;
    a.before = (step) => {
      if (step === 'drive update compat.json') marked = true;
      return marked && step === 'drive create'
        ? Promise.reject(new Error('gone'))
        : Promise.resolve();
    };
    await a.move('microsoft').catch(() => undefined);
    expect(marked).toBe(true);
    expect(await b.sync()).toBe('moved');
    await expect(b.follow('microsoft')).rejects.toMatchObject({ problem: 'busy' });
    await expect(b.move('microsoft')).rejects.toMatchObject({ problem: 'moved' });
    b.restart();
    at.google.clock += 2 * 60 * 60_000;
    at.microsoft.clock += 2 * 60 * 60_000;
    await b.move('microsoft');
    await settle([b]);
    a.before = null;
    a.restart();
    await through(() => a.move('microsoft'), a);
    await settle(pcs);
    both(pcs);
    expect(a.text('n1')).toBe(NOTE);
  });
});

describe('a move stopped at any step', () => {
  for (const how of ['offline', 'closed'] as const)
    for (const after of [false, true])
      it(`${how}${after ? ', the request having landed' : ''}: it goes on, and nothing is lost or doubled`, async () => {
        let stops = 0;
        for (let at = 1; at <= 140; at++) {
          const { both: drives, pcs } = await start();
          const [a, b] = pcs as [CutPc, CutPc];
          a.edit('k1', (text) => text.replace('[ ] Milk', '[x] Milk'));
          b.edit('n1', (text) => text.replace('three', 'three from B'));
          const error = await a
            .move('microsoft', { how, at, after })
            .catch((each: unknown) => each);
          if (error !== undefined) stops++;
          if (String(error).includes('closed')) a.restart();
          // The other PC goes on meanwhile, wherever it finds the lists.
          const status = await b.sync();
          b.edit('n1', (text) => text.replace('one', 'one again'));
          if (status === 'moved') await b.follow('microsoft').catch(() => undefined);
          await b.sync();
          if (a.state.provider === 'google') await through(() => a.move('microsoft'), a);
          if (b.state.provider === 'google') {
            expect(await b.sync(), `${at}`).toBe('moved');
            await through(() => b.follow('microsoft'), b);
          }
          await settle(pcs);
          both(pcs);
          expect(a.text('n1'), `${at}`).toBe(
            NOTE.replace('three', 'three from B').replace('one', 'one again'),
          );
          expect(a.text('k1')).toBe(LIST.replace('[ ] Milk', '[x] Milk'));
          expect([...drives.microsoft.contents().keys()].sort()).toEqual([
            'Groceries',
            'Old',
            'Trip',
          ]);
        }
        expect(stops).toBeGreaterThan(40);
      }, 60_000);

  it('following stopped at any step: the same', async () => {
    for (const how of ['offline', 'closed'] as const)
      for (let at = 1; at <= 40; at++) {
        const { pcs } = await start();
        const [a, b] = pcs as [CutPc, CutPc];
        b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
        b.before = async (step) => {
          if (step !== 'drive update n1') return;
          b.before = null;
          await a.move('microsoft');
        };
        await b.sync();
        b.edit('k1', (text) => text.replace('Eggs', 'Eggs ten'));
        const error = await b
          .follow('microsoft', { how, at, after: at % 2 === 0 })
          .catch((each: unknown) => each);
        if (String(error).includes('closed')) b.restart();
        if (b.state.provider === 'google') await through(() => b.follow('microsoft'), b);
        await settle(pcs);
        both(pcs);
        expect(a.text('n1'), `${how} ${at}`).toBe(NOTE.replace('three', 'three\nlate from B'));
        expect(a.text('k1')).toBe(LIST.replace('Eggs', 'Eggs ten'));
      }
  }, 60_000);
});

const RUNS = Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 400) / 5);
const SEED = Number(process.env['FLINT_FUZZ_SEED'] ?? 1);

it(`any order of typing, syncing, moving and following, cut off anywhere: nothing lost (${RUNS} runs)`, async () => {
  const counts = { moves: 0, follows: 0, cuts: 0 };
  for (let run = 0; run < RUNS; run++) {
    const next = numbers(SEED * 100_003 + run);
    const below = (count: number): number => Math.floor(next() * count);
    const { pcs } = await start(below(3) === 0 ? ['A', 'B', 'C'] : ['A', 'B']);
    // D-199: copies side by side, answered in any order.
    const draw = numbers(run);
    if (run % 2 === 1) for (const pc of pcs) pc.turns = () => Math.floor(draw() * 6);
    const typed: { id: string; word: string }[] = [];
    const stop = (): Stop | null => {
      if (below(3) > 0) return null;
      counts.cuts++;
      return {
        how: below(2) === 0 ? 'offline' : 'closed',
        at: 1 + below(70),
        after: below(2) === 0,
      };
    };
    const tried = async (pc: CutPc, what: () => Promise<unknown>): Promise<void> => {
      try {
        await what();
      } catch (error) {
        if (
          !(error instanceof MoveError) &&
          !(error instanceof DriveError) &&
          !String(error).includes('closed')
        )
          throw error;
      }
      // Flint starts again now and then, and always once it was closed.
      pc.restart();
    };
    const other = (pc: CutPc): Where => (pc.state.provider === 'google' ? 'microsoft' : 'google');
    for (let step = 0; step < 16; step++) {
      const pc = pcs[below(pcs.length)] as CutPc;
      const what = below(10);
      if (what < 4) {
        const id = ['n1', 'n2', 'k1'][below(3)] as string;
        const word = `w${run}x${step}y`;
        const at = { n1: 'one', n2: 'old', k1: 'Milk' }[id] ?? '';
        pc.edit(id, (text) => text.replace(at, `${at} ${word}`));
        if (pc.text(id).includes(word)) typed.push({ id, word });
      } else if (what < 7) await tried(pc, () => pc.sync(stop()));
      else if (what === 7) {
        counts.moves++;
        await tried(pc, () => pc.move(other(pc), stop()));
      } else {
        counts.follows++;
        await tried(pc, () => pc.follow(other(pc), stop()));
      }
    }
    // Everyone gets to where the lists are, as Flint does by itself or asks for.
    for (let round = 0; round < 8; round++)
      for (const pc of pcs) {
        if (pc.state.moving)
          await tried(pc, () => pc.move(pc.state.moving?.to.provider ?? 'google'));
        const status = await pc.sync();
        if (status === 'moved') await tried(pc, () => pc.follow(other(pc)));
      }
    await settle(pcs);
    const where = new Set(pcs.map((pc) => pc.state.provider));
    expect(where.size, `run ${run}: one place`).toBe(1);
    const [first, ...others] = textsOf(pcs);
    for (const each of others) expect(each, `run ${run}`).toEqual(first);
    for (const { id, word } of typed)
      expect(pcs[0]?.text(id), `run ${run}: ${word}`).toContain(word);
    for (const pc of pcs)
      expect([...pc.lists.keys()].sort(), `run ${run}`).toEqual(['k1', 'n1', 'n2']);
  }
  expect(Math.min(counts.moves, counts.follows, counts.cuts)).toBeGreaterThan(RUNS / 4);
}, 150_000);
