/** SYNC-01 (D-197): what the second review of switching found, one case each. */
import { describe, expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { FakeDrive } from './fake-drive.js';

type Where = 'google' | 'microsoft';
const note = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${lines.join('\n')}\n`;
const task = (id: string, text: string): string => `- [ ] ${text} [id:: ${id}]`;
const list = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${lines.join('\n')}\n`;
const NOTE = note('n1', 'one', '', 'two', '', 'three');
const LIST = list('k1', task('t1', 'Milk'), task('t2', 'Eggs'));

function pcOf(name: string, both: { google: FakeDrive; microsoft: FakeDrive }, at: Where): CutPc {
  const pc = new CutPc(name, both[at]);
  pc.places = both;
  pc.state.provider = at;
  pc.saved = JSON.stringify(pc.state);
  return pc;
}
async function start(names: readonly string[], at: Where = 'google') {
  const both = { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
  const pcs = names.map((name) => pcOf(name, both, at));
  const [first] = pcs as [CutPc];
  first.lists.set('n1', { name: 'Trip', text: NOTE });
  first.lists.set('k1', { name: 'Groceries', text: LIST });
  for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
  return { both, pcs };
}
async function settle(pcs: readonly CutPc[]): Promise<void> {
  for (let round = 0; round < 5; round++) for (const pc of pcs) await pc.sync();
}
const tick = (both: { google: FakeDrive; microsoft: FakeDrive }, ms: number): void => {
  for (const drive of [both.google, both.microsoft]) drive.clock += ms;
};
/** `b` syncs, and `a` moves all lists away right before that step of it. */
async function lateWrite(a: CutPc, b: CutPc, step: string, to: Where): Promise<void> {
  b.before = async (at) => {
    if (at !== step) return;
    b.before = null;
    await a.move(to);
  };
  await b.sync();
  expect(b.before).toBeNull();
}

describe('what was brought along by its own PC and deleted since stays deleted', () => {
  it('a task', async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    b.edit('k1', (text) => `${text}${task('t7', 'late from B')}\n`);
    await lateWrite(a, b, 'drive update k1', 'microsoft');
    await b.follow('microsoft');
    await settle(pcs);
    expect(a.text('k1')).toContain('late from B');
    tick(both, 86_400_000);
    a.edit('k1', () => LIST);
    await settle(pcs);
    expect(b.text('k1')).toBe(LIST);
    tick(both, 86_400_000);
    await a.move('google');
    expect(await b.sync()).toBe('moved');
    await b.follow('google');
    await settle(pcs);
    expect(a.text('k1')).toBe(LIST);
  });

  it('a list', async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    b.lists.set('n3', { name: 'New', text: note('n3', 'new') });
    await lateWrite(a, b, 'drive create', 'microsoft');
    await b.follow('microsoft');
    await settle(pcs);
    expect(a.lists.has('n3')).toBe(true);
    tick(both, 86_400_000);
    a.leave('n3', 'deleted');
    await settle(pcs);
    expect(b.lists.has('n3')).toBe(false);
    await a.move('google');
    await b.sync();
    await b.follow('google');
    await settle(pcs);
    expect([a.lists.has('n3'), b.lists.has('n3')]).toEqual([false, false]);
  });
});

describe('a switch back that was cut off, and goes on after the lists changed', () => {
  for (const who of ['the same PC', 'another PC'] as const)
    it(who, async () => {
      const bad: string[] = [];
      for (let at = 1; at <= 60; at++) {
        const { both, pcs } = await start(['A', 'B'], 'microsoft');
        const [a, b] = pcs as [CutPc, CutPc];
        await a.move('google');
        await b.sync();
        await b.follow('google');
        a.edit('k1', (text) => `${text}${task('t5', 'Soap')}\n`);
        a.edit('n1', (text) => text.replace('two', 'two and a half'));
        await settle(pcs);
        tick(both, 86_400_000);
        const error = await a
          .move('microsoft', { how: 'closed', at, after: true })
          .then(() => null, String);
        if (error === null) break;
        a.restart();
        if (both.google.contents('meta').get('compat.json')?.includes('"moved"')) continue;
        tick(both, 86_400_000);
        // Life goes on at Google: a task done with and deleted, another changed.
        const wanted = [
          list('k1', task('t2', 'Eggs ten')),
          note('n1', 'one', '', 'two', '', 'three'),
        ];
        b.edit('k1', () => wanted[0] ?? '');
        b.edit('n1', () => wanted[1] ?? '');
        await b.sync();
        const mover = who === 'the same PC' ? a : b;
        const other = mover === a ? b : a;
        const result = await mover.move('microsoft').then(() => 'ok', String);
        if (other.state.moving) await other.move('microsoft').catch(() => other.restart());
        if ((await other.sync()) === 'moved')
          await other.follow('microsoft').catch(() => other.restart());
        await settle(pcs);
        const has = [a.text('k1'), a.text('n1')];
        if (JSON.stringify(has) !== JSON.stringify(wanted))
          bad.push(`closed at ${at} (${result}):\n${has.join('')}`);
      }
      expect(bad).toEqual([]);
    });
});

it('cancelled on the way into a place in use: that place is as it was', async () => {
  const { both, pcs } = await start(['A']);
  const [a] = pcs as [CutPc];
  const other = pcOf('TABLET', both, 'microsoft');
  other.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
  await other.sync();
  a.before = (step) => {
    if (step === 'state' && both.microsoft.contents().size > 2) a.giveUp = true;
    return Promise.resolve();
  };
  await expect(a.move('microsoft')).rejects.toMatchObject({ problem: 'cancelled' });
  a.before = null;
  expect([...both.microsoft.contents().keys()]).toEqual(['Tablet']);
});

it('a write of another PC under a late edit that is brought along stays (Google)', async () => {
  const { both, pcs } = await start(['A', 'B', 'C'], 'microsoft');
  const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
  b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
  await lateWrite(a, b, 'drive update n1', 'google');
  await c.sync();
  await c.follow('google');
  await settle([a, c]);
  c.edit('n1', (text) => text.replace('one', 'one from C'));
  // C's write lands between A's check and A's write of the late edit.
  both.google.gap = async (file, device) => {
    if (device !== 'A' || file.flintId !== 'n1') return;
    both.google.gap = null;
    await c.sync();
  };
  await a.move('microsoft');
  expect(both.google.gap).toBeNull();
  for (const pc of [b, c]) if ((await pc.sync()) === 'moved') await pc.follow('microsoft');
  await settle(pcs);
  for (const pc of pcs) {
    expect(pc.text('n1')).toContain('late from B');
    expect(pc.text('n1')).toContain('one from C');
  }
});

for (const order of ['newest first', 'any order'] as const)
  it(`two PCs switch to Google at once, its list in ${order}`, async () => {
    const bad: string[] = [];
    for (let at = 1; at < 60; at++) {
      const { both, pcs } = await start(['A', 'B'], 'microsoft');
      const [a, b] = pcs as [CutPc, CutPc];
      const real = both.google.list.bind(both.google);
      let turn = 0;
      both.google.list = (folder) => {
        const files = real(folder);
        if (order === 'newest first') return files.reverse();
        return ++turn % 2 === 0 ? files : files.reverse();
      };
      let steps = 0;
      let other: Promise<unknown> = Promise.resolve();
      const errors: string[] = [];
      const wait = async (): Promise<void> => {
        for (let each = 0; each < 6; each++) await Promise.resolve();
      };
      a.before = async () => {
        if (++steps === at)
          other = b.move('google').catch((e: Error) => errors.push(`B ${e.message}`));
        await wait();
      };
      b.before = wait;
      await a.move('google').catch((e: Error) => errors.push(`A ${e.message}`));
      await other;
      a.before = b.before = null;
      for (const pc of pcs) pc.restart();
      const says: string[] = [];
      for (let round = 0; round < 6; round++)
        for (const pc of pcs) {
          tick(both, 86_400_000);
          if (pc.state.moving) await pc.move('google').catch(() => pc.restart());
          if ((await pc.sync()) === 'moved') await pc.follow('google').catch(() => pc.restart());
        }
      for (const pc of pcs) says.push(`${pc.device} at ${pc.state.provider}: ${await pc.sync()}`);
      const compats = both.google.names().filter((name) => name === 'compat.json').length;
      if (
        new Set(pcs.map((pc) => pc.state.provider)).size > 1 ||
        says.some((each) => !each.endsWith('synced'))
      )
        bad.push(`${at}: ${says.join(', ')} (${compats} compat.json) ${errors.join('; ')}`);
    }
    expect(bad).toEqual([]);
  });

it('a sync that listed the files while a move had emptied the place keeps its lists', async () => {
  const { both, pcs } = await start(['A', 'B']);
  const [a, b] = pcs as [CutPc, CutPc];
  await a.move('microsoft');
  // B hasn't seen the mark. A goes back, and ends it between B's list of files and its look at
  // `compat.json`: nothing is there, and nobody seems to be moving anything.
  let ended = false;
  const list = both.google.list.bind(both.google);
  both.google.list = (folder) => {
    const files = list(folder);
    return ended ? files : files.filter((file) => file.kind !== 'list');
  };
  b.before = async (step) => {
    if (step !== 'drive read') return;
    b.before = null;
    ended = true;
    await a.move('google');
  };
  await b.sync();
  expect(ended).toBe(true);
  await settle(pcs);
  expect(b.state.stopped).toEqual([]);
  b.edit('n1', (text) => text.replace('one', 'one from B'));
  await settle(pcs);
  expect(a.text('n1')).toContain('one from B');
});

it('taking over a move is cut off, and the PC that began it comes back: no list goes', async () => {
  for (let at = 1; at <= 60; at++) {
    const { both, pcs } = await start(['A', 'B', 'C'], 'microsoft');
    const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
    // B stops right after its mark.
    let marked = false;
    b.before = () => {
      marked = both.microsoft.contents('meta').get('compat.json')?.includes('"moved"') === true;
      return marked ? Promise.reject(new Error('closed')) : Promise.resolve();
    };
    await b.move('google').catch(() => undefined);
    b.before = null;
    b.restart();
    expect(marked).toBe(true);
    c.edit('n1', (text) => text.replace('three', 'three from C'));
    tick(both, 2 * 3_600_000);
    const cut = await a
      .move('google', { how: 'offline', at, after: true })
      .then(() => null, String);
    a.restart();
    for (let round = 0; round < 6; round++)
      for (const pc of pcs) {
        tick(both, 200_000);
        if (pc.state.moving) await pc.move('google').catch(() => pc.restart());
        if ((await pc.sync()) === 'moved') await pc.follow('google').catch(() => pc.restart());
      }
    await settle(pcs);
    for (const pc of pcs) {
      expect([at, pc.state.provider, pc.state.stopped]).toEqual([at, 'google', []]);
      expect(pc.text('n1')).toContain('three from C');
    }
    if (cut === null) break;
  }
});
