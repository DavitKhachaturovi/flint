/** SYNC-01 (D-197): what the third review of switching found, one case each. */
import { describe, expect, it } from 'vitest';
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
const isMarked = (drive: FakeDrive): boolean =>
  drive.contents('meta').get('compat.json')?.includes('"moved"') === true;

describe('a move into a place in use, cut off and gone on with', () => {
  it('an edit made there meanwhile stays', async () => {
    const bad: string[] = [];
    for (let at = 10; at <= 70; at++) {
      const { both, pcs } = await start(['A', 'B']);
      const [a, b] = pcs as [CutPc, CutPc];
      const t = pcOf('TABLET', both, 'microsoft');
      t.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
      await t.sync();
      const error = await a
        .move('microsoft', { how: 'closed', at, after: true })
        .then(() => null, String);
      if (error === null) break;
      a.restart();
      tick(both, 5 * 60_000);
      await t.sync();
      if (!t.lists.has('n1')) continue;
      t.edit('n1', (text) => text.replace('one', 'one from the tablet'));
      await t.sync();
      const was = isMarked(both.google);
      if (!was) {
        b.edit('n1', (text) => text.replace('three', 'three from B'));
        await b.sync();
      }
      await a.move('microsoft').catch(() => a.restart());
      for (const pc of pcs)
        if ((await pc.sync()) === 'moved') await pc.follow('microsoft').catch(() => pc.restart());
      await settle([...pcs, t]);
      for (const pc of [...pcs, t])
        if (
          !pc.text('n1').includes('from the tablet') ||
          (!was && !pc.text('n1').includes('from B'))
        )
          bad.push(
            `${at} ${pc.device}${was ? ' (marked)' : ''}: ${pc.text('n1').split('---')[2]?.replaceAll('\n', '|')}`,
          );
    }
    expect(bad).toEqual([]);
  });
});

it('a place opened a day after its mark, edited, and then the first PC comes back', async () => {
  const bad: string[] = [];
  for (let at = 20; at <= 90; at++) {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    // B's sync began before the mark: its edit lands right after it.
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    let error: string | null = null;
    b.before = async (step) => {
      if (step !== 'drive update n1') return;
      b.before = null;
      error = await a
        .move('microsoft', { how: 'closed', at, after: true })
        .then(() => null, String);
    };
    await b.sync();
    if (error === null) break;
    a.restart();
    if (!isMarked(both.google)) continue;
    tick(both, 25 * HOUR);
    // A new PC starts with OneDrive.
    const t = pcOf('TABLET', both, 'microsoft');
    await settle([t]);
    if (!t.lists.has('n1')) continue;
    t.edit('n1', (text) => text.replace('one', 'one from the tablet'));
    await settle([t]);
    await a.move('microsoft').catch(() => a.restart());
    for (let round = 0; round < 3; round++)
      for (const pc of pcs)
        if ((await pc.sync()) === 'moved') await pc.follow('microsoft').catch(() => pc.restart());
    await settle([...pcs, t]);
    for (const pc of [...pcs, t])
      for (const word of ['from the tablet', 'from B'])
        if (!pc.text('n1').includes(word)) bad.push(`${at} ${pc.device} lacks "${word}"`);
  }
  expect(bad).toEqual([]);
});

it('a late edit, going along cut off at any step, and the lists come back', async () => {
  const bad: string[] = [];
  for (const how of ['offline', 'closed'] as const)
    for (let at = 1; at <= 40; at++) {
      const { both, pcs } = await start(['A', 'B']);
      const [a, b] = pcs as [CutPc, CutPc];
      b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
      b.before = async (step) => {
        if (step !== 'drive update n1') return;
        b.before = null;
        await a.move('microsoft');
      };
      await b.sync();
      const error = await b.follow('microsoft', { how, at, after: true }).then(() => null, String);
      if (error === null) break;
      b.restart();
      if (b.state.provider !== 'google') continue;
      tick(both, HOUR);
      await a.sync();
      await a.move('google');
      await settle(pcs);
      for (const pc of pcs)
        if (!pc.text('n1').includes('late from B')) bad.push(`${how} ${at} ${pc.device}`);
    }
  expect(bad).toEqual([]);
});

for (const [name, ahead] of [
  ['its clock right, the first PC asleep for over an hour', 0],
  ['its clock two hours ahead', 2 * HOUR],
  ['its clock two hours behind', -2 * HOUR],
] as const)
  it(`a PC paused at the place that is filled again, ${name}`, async () => {
    const bad: string[] = [];
    let ran = 0;
    for (let at = 1; at <= 110; at++)
      for (const mid of [1, 5, 9]) {
        const { both, pcs } = await start(['A', 'C'], 'microsoft');
        const [a, c] = pcs as [CutPc, CutPc];
        await a.move('google');
        expect(await c.sync()).toBe('moved');
        tick(both, 5 * HOUR);
        // C looks at OneDrive while A switches back; A goes on in the middle of what C does.
        let steps = 0;
        let mover: Promise<unknown> | null = null;
        let error = 'never';
        if (ahead === 0) {
          // A was closed there, slept, and wakes while C clears the place away.
          const first = await a
            .move('microsoft', { how: 'closed', at, after: true })
            .then(() => null, String);
          if (first === null) continue;
          a.restart();
          if (isMarked(both.google)) continue;
          tick(both, 2 * HOUR);
          c.before = async () => {
            if (++steps === mid) {
              error = 'ok';
              mover = a.move('microsoft').catch((e: Error) => (error = e.message));
              await mover;
            }
          };
          await c.sync();
          c.before = null;
        } else {
          a.before = async () => {
            if (++steps !== at) return;
            a.before = null;
            for (const drive of [both.google, both.microsoft]) drive.clock += ahead;
            await c.sync();
            for (const drive of [both.google, both.microsoft]) drive.clock -= ahead;
          };
          error = await a.move('microsoft').then(
            () => 'ok',
            (e: Error) => e.message,
          );
          a.before = null;
          if (mid > 1) continue;
        }
        ran++;
        if (error !== 'ok') a.restart();
        for (let round = 0; round < 6; round++)
          for (const pc of pcs) {
            tick(both, 60_000);
            if (pc.state.moving)
              await pc.move(pc.state.moving.to.provider).catch(() => pc.restart());
            const to = pc.state.provider === 'google' ? 'microsoft' : 'google';
            if ((await pc.sync()) === 'moved') await pc.follow(to).catch(() => pc.restart());
          }
        await settle(pcs);
        const why = [
          ...pcs.flatMap((pc) => pc.state.notices.map((id) => `${pc.device} stopped ${id}`)),
          ...pcs
            .filter((pc) => pc.lists.size !== 3)
            .map((pc) => `${pc.device} has ${pc.lists.size}`),
          ...(a.state.provider === c.state.provider ? [] : ['two places']),
          ...(await Promise.all(pcs.map((pc) => pc.sync()))).filter((each) => each !== 'synced'),
        ];
        if (why.length > 0) bad.push(`at ${at}/${mid} (${error}): ${why.join(', ')}`);
      }
    expect(ran).toBeGreaterThan(5);
    expect(bad).toEqual([]);
  });

it('both places in use, a PC of each switches to the other at once: one place is left open', async () => {
  const bad: string[] = [];
  for (let at = 1; at <= 60; at++) {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    const t = pcOf('TABLET', both, 'microsoft');
    t.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
    await t.sync();
    let steps = 0;
    let during = '';
    a.before = async (step) => {
      if (++steps !== at) return;
      a.before = null;
      during = step;
      await t.move('google').catch(() => t.restart());
    };
    await a.move('microsoft').catch(() => a.restart());
    a.before = null;
    if (during === '') break;
    for (let round = 0; round < 8; round++)
      for (const pc of [a, b, t]) {
        tick(both, 2 * HOUR);
        if (pc.state.moving) await pc.move(pc.state.moving.to.provider).catch(() => pc.restart());
        const to = pc.state.provider === 'google' ? 'microsoft' : 'google';
        if ((await pc.sync()) === 'moved') await pc.follow(to).catch(() => pc.restart());
      }
    const says = await Promise.all([a, b, t].map((pc) => pc.sync()));
    if (says.some((each) => each !== 'synced')) bad.push(`${at} (${during}): ${says.join(', ')}`);
  }
  expect(bad).toEqual([]);
});

for (const who of ['doesn’t sync the list', 'synced just before the edit'] as const)
  it(`a list both places had, edited at the old one, the lists back since; the mover ${who}`, async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    const t = pcOf('TABLET', both, 'microsoft');
    t.lists.set('n1', { name: 'Trip', text: NOTE.replace('one', 'one on the tablet') });
    await t.sync();
    const edit = async (): Promise<void> => {
      b.edit('n1', (text) => text.replace('three', 'three\nfrom B'));
      await b.sync();
    };
    if (who === 'doesn’t sync the list') {
      a.state.stopped.push('n1');
      a.saved = JSON.stringify(a.state);
      a.restart();
      await a.sync();
      await edit();
    } else
      a.before = async (step) => {
        if (step !== 'drive folder' || !b.bases.has('n1')) return;
        // The new place's folder is looked for once this PC has synced the old one.
        if (++folders < 2) return;
        a.before = null;
        await edit();
      };
    let folders = 0;
    await a.move('microsoft');
    expect(b.text('n1')).toContain('from B');
    expect(both.google.contents().get('Trip')).toContain('from B');
    tick(both, HOUR);
    await a.sync();
    await a.move('google');
    await settle(pcs);
    if ((await t.sync()) === 'moved') await t.follow('google');
    await settle([...pcs, t]);
    expect(b.text('n1')).toContain('from B');
  });

it('a late edit is to be brought along; a paused PC two hours ahead syncs at that moment', async () => {
  const bad: string[] = [];
  for (const skew of [2 * HOUR, -2 * HOUR])
    for (let at = 1; at <= 60; at++) {
      const { both, pcs } = await start(['A', 'B'], 'microsoft');
      const [a, b] = pcs as [CutPc, CutPc];
      b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
      b.before = async (step) => {
        if (step !== 'drive update n1') return;
        b.before = null;
        await a.move('google');
      };
      await b.sync();
      tick(both, 5 * HOUR);
      let steps = 0;
      let during = '';
      a.before = async (step) => {
        if (++steps !== at) return;
        a.before = null;
        during = step;
        for (const drive of [both.google, both.microsoft]) drive.clock += skew;
        await b.sync();
        for (const drive of [both.google, both.microsoft]) drive.clock -= skew;
      };
      await a.move('microsoft').catch(() => a.restart());
      a.before = null;
      if (during === '') break;
      for (let round = 0; round < 4; round++)
        for (const pc of pcs) {
          tick(both, 60_000);
          if (pc.state.moving) await pc.move(pc.state.moving.to.provider).catch(() => pc.restart());
          if (pc === a && a.state.provider === 'google')
            await a.move('microsoft').catch(() => a.restart());
          await pc.sync();
        }
      if (!b.text('n1').includes('late from B')) bad.push(`${skew / HOUR} h, ${at} (${during})`);
    }
  expect(bad).toEqual([]);
});
