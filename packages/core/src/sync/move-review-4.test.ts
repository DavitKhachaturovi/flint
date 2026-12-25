/** SYNC-01 (D-197): what the fourth review of switching found, one case each. */
import { expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { FakeDrive } from './fake-drive.js';

type Where = 'google' | 'microsoft';
type Both = { google: FakeDrive; microsoft: FakeDrive };
const note = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${lines.join('\n')}\n`;
const NOTE = note('n1', 'one', '', 'two', '', 'three');
const HOUR = 3_600_000;
function pcOf(name: string, both: Both, at: Where): CutPc {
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
  first.lists.set('n2', { name: 'Plans', text: note('n2', 'plans') });
  first.lists.set('n4', { name: 'Books', text: note('n4', 'books') });
  for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
  return { both, pcs };
}
async function settle(pcs: readonly CutPc[]): Promise<void> {
  for (let round = 0; round < 5; round++) for (const pc of pcs) await pc.sync();
}
const tick = (both: Both, ms: number): void => {
  for (const drive of [both.google, both.microsoft]) drive.clock += ms;
};

for (const to of ['microsoft', 'google'] as const)
  it(`copying into ${to}, in use, takes over an hour; another PC goes along and edits`, async () => {
    const from = to === 'google' ? 'microsoft' : 'google';
    const bad: string[] = [];
    let ran = 0;
    for (let at = 1; at <= 60; at++) {
      const { both, pcs } = await start(['A', 'B'], from);
      const [a, b] = pcs as [CutPc, CutPc];
      const t = pcOf('TABLET', both, to);
      t.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
      await t.sync();
      let steps = 0;
      let during = '';
      let edited = false;
      a.before = async (step) => {
        if (++steps !== at) return;
        a.before = null;
        during = step;
        tick(both, 61 * 60_000);
        if ((await b.sync()) !== 'moved') return;
        await b.follow(to).catch(() => b.restart());
        if (b.state.provider !== to) return;
        await b.sync();
        b.edit('n1', (text) => text.replace('one', 'one from B'));
        b.edit('n4', (text) => text.replace('books', 'books from B'));
        await b.sync();
        edited = true;
        tick(both, 5_000);
      };
      await a.move(to).catch(() => a.restart());
      a.before = null;
      if (during === '') break;
      if (!edited) continue;
      ran++;
      for (let round = 0; round < 6; round++)
        for (const pc of [a, b, t]) {
          tick(both, 60_000);
          if (pc.state.moving) await pc.move(to).catch(() => pc.restart());
          if ((await pc.sync()) === 'moved') await pc.follow(to).catch(() => pc.restart());
        }
      const twins = both[to].names().filter((name) => /^(Trip|Books|Plans)/.test(name)).length;
      const lost = [b.text('n1').includes('one from B'), b.text('n4').includes('books from B')];
      if (lost.includes(false) || twins !== 3)
        bad.push(`${at} (${during}): kept ${lost.join()}, ${twins} files for 3 lists`);
    }
    expect(ran).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

it('a list deleted on a PC that stayed paused while the lists went and came back', async () => {
  const { both, pcs } = await start(['A', 'B']);
  const [a, b] = pcs as [CutPc, CutPc];
  await a.move('microsoft');
  expect(await b.sync()).toBe('moved');
  b.leave('n2', 'deleted');
  tick(both, HOUR);
  await a.sync();
  await a.move('google');
  await settle(pcs);
  expect([a.lists.has('n2'), b.lists.has('n2')]).toEqual([false, false]);
});

it('the same, going along instead', async () => {
  const { pcs } = await start(['A', 'B']);
  const [a, b] = pcs as [CutPc, CutPc];
  await a.move('microsoft');
  expect(await b.sync()).toBe('moved');
  b.leave('n2', 'deleted');
  await b.follow('microsoft');
  await settle(pcs);
  expect([a.lists.has('n2'), b.lists.has('n2')]).toEqual([false, false]);
});

it('the last write took long: the provider noted when it began', async () => {
  const { both, pcs } = await start(['A', 'B']);
  const [a, b] = pcs as [CutPc, CutPc];
  // An upload of 70 minutes, whose time is that of its start.
  a.state.ahead = 70 * 60_000;
  a.saved = JSON.stringify(a.state);
  a.restart();
  let during = '';
  let took = '';
  a.before = async (step) => {
    const marked = both.google.contents('meta').get('compat.json')?.includes('"moved"');
    if (!marked || during !== '') return;
    during = step;
    await b.sync();
    took = await b.follow('microsoft').then(
      () => 'took over',
      (error: Error) => error.message,
    );
  };
  await a.move('microsoft').catch(() => undefined);
  expect(took).toBe('A');
});
