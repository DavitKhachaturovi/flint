/**
 * SYNC-01 (D-197, D-199): moving into a place in use, taking over and cancelling, at every moment
 * another PC can do something in between: what the review of D-199 found.
 */
import { expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { bodyOf, taskList } from '../../test/several-lists.js';
import { DriveError } from './drive.js';
import { FakeDrive } from './fake-drive.js';

type Where = 'google' | 'microsoft';
const HOUR = 3_600_000;
const other = (where: Where): Where => (where === 'google' ? 'microsoft' : 'google');

function two() {
  const both = { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
  const tick = (ms: number): void => {
    for (const drive of [both.google, both.microsoft]) drive.clock += ms;
  };
  const make = (device: string, where: Where): CutPc => {
    const pc = new CutPc(device, both[where]);
    pc.places = both;
    pc.state.provider = where;
    pc.saved = JSON.stringify(pc.state);
    return pc;
  };
  const synced = async (pcs: readonly CutPc[], rounds = 2): Promise<void> => {
    for (let round = 0; round < rounds; round++)
      for (const pc of pcs) {
        tick(200_000);
        await pc.sync();
      }
  };
  /** Every PC gets to where the lists are, as Flint does by itself or asks for. */
  const together = async (pcs: readonly CutPc[]): Promise<void> => {
    for (let round = 0; round < 8; round++)
      for (const pc of pcs) {
        tick(200_000);
        const { moving } = pc.state;
        if (moving) await pc.move(moving.to.provider).catch(() => undefined);
        if ((await pc.sync()) === 'moved')
          await pc.follow(other(pc.state.provider)).catch(() => undefined);
      }
  };
  return { both, tick, make, synced, together };
}

for (const at of ['google', 'microsoft'] as const)
  for (const inUse of [true, false])
    it(`an edit sent from ${at} just as the lists move away${inUse ? ' to a place in use' : ''}: kept, whenever it lands`, async () => {
      const lost: string[] = [];
      let tried = 0;
      for (let moment = 1; moment < 400; moment++) {
        const { tick, make, synced, together } = two();
        const [a, b] = [make('A', at), make('B', at)];
        const pcs = [a, b];
        if (inUse) {
          const tablet = make('T', other(at));
          tablet.set('k9', taskList('k9', '- [ ] tablet [id:: tab001]'));
          pcs.push(tablet);
        }
        for (const id of ['k1', 'k2', 'k3', 'k4', 'k5'])
          a.set(id, taskList(id, `- [ ] one [id:: one0${id}]`));
        await synced(pcs);
        a.edit('k5', (text) => `${text}- [ ] typed [id:: typ001]\n`);
        let moving: Promise<void> = Promise.resolve();
        let landed = false;
        a.before = async (each) => {
          if (each !== 'drive update k5') return;
          a.before = null;
          // A's request is on its way while B moves the lists; it lands at one of B's steps.
          let go = (): void => undefined;
          const gate = new Promise<void>((done) => (go = done));
          let steps = 0;
          b.before = async () => {
            tick(100);
            if (++steps !== moment) return;
            landed = true;
            go();
            for (let turn = 0; turn < 40; turn++) await Promise.resolve();
          };
          moving = b
            .move(other(at))
            .catch(() => undefined)
            .finally(go);
          await gate;
        };
        await a.sync();
        await moving;
        b.before = null;
        if (!landed) break;
        tried++;
        await together(pcs);
        const without = pcs.filter((pc) => !pc.text('k5').includes('typed'));
        if (without.length > 0) lost.push(`${moment}: ${without.map((pc) => pc.device).join()}`);
      }
      expect(tried).toBeGreaterThan(30);
      expect(lost).toEqual([]);
    }, 100_000);

it('a move into a place in use cut off at any step, the lists moved back meanwhile: nothing of either is lost', async () => {
  const lost: string[] = [];
  let cut = 0;
  for (let step = 1; step < 200; step++)
    for (const after of [false, true]) {
      const { make, synced, together } = two();
      const [a, tablet] = [make('A', 'google'), make('T', 'microsoft')];
      const same = '- [ ] same [id:: sam001]';
      a.set('k1', taskList('k1', same, '- [ ] mine [id:: min001]'));
      tablet.set('k1', taskList('k1', same, '- [ ] tablet [id:: tab001]'));
      await synced([a, tablet]);
      const says = await a
        .move('microsoft', { how: 'closed', at: step, after })
        .then(() => 'done', String);
      if (!says.includes('closed')) continue;
      cut++;
      await synced([tablet], 1);
      await tablet.move('google').catch(() => undefined);
      await together([tablet, a]);
      for (const pc of [a, tablet])
        for (const word of ['mine', 'tablet'])
          if (!pc.text('k1').includes(word)) lost.push(`${step} ${after}: ${word} on ${pc.device}`);
    }
  expect(cut).toBeGreaterThan(40);
  expect(lost).toEqual([]);
}, 60_000);

it('a PC asleep for hours while it clears the new place: what another one finished meanwhile stays', async () => {
  const bad: string[] = [];
  let slept = 0;
  for (let step = 1; step < 90; step++) {
    const { tick, make, synced, together } = two();
    const [a, b] = [make('A', 'google'), make('B', 'google')];
    for (const id of ['k1', 'k2', 'k3', 'k4'])
      a.set(id, taskList(id, `- [ ] one [id:: one0${id}]`));
    await synced([a, b]);
    // There and back: old copies are in the other place.
    for (const to of ['microsoft', 'google'] as const) {
      await a.move(to);
      await together([b, a]);
    }
    let steps = 0;
    let asleep = false;
    a.before = async (what) => {
      // (A request already under way lands whenever it does.)
      if (++steps !== step || what === 'drive trash') return;
      a.before = null;
      asleep = true;
      slept++;
      tick(3 * HOUR);
      await b.move('microsoft').catch(() => undefined);
      b.edit('k1', (text) => `${text}- [ ] later [id:: lat001]\n`);
      await b.sync();
    };
    await a.move('microsoft').catch(() => undefined);
    a.before = null;
    if (!asleep) continue;
    await together([a, b]);
    for (const pc of [a, b]) {
      if (pc.lists.size !== 4) bad.push(`${step}: ${pc.device} has ${[...pc.lists.keys()].join()}`);
      if (!pc.text('k1').includes('later')) bad.push(`${step}: later on ${pc.device}`);
      if (pc.state.notices.length > 0) bad.push(`${step}: ${pc.device} stopped`);
    }
  }
  expect(slept).toBeGreaterThan(30);
  expect(bad).toEqual([]);
}, 60_000);

it('a move cancelled after copies whose answers never came: nothing of it is left there', async () => {
  const { both, tick, make } = two();
  const a = make('A', 'google');
  for (const id of ['k1', 'k2', 'k3', 'k4', 'k5'])
    a.set(id, taskList(id, `- [ ] one [id:: one0${id}]`, `- [ ] two [id:: two0${id}]`));
  await a.sync();
  await a.sync();
  const { microsoft } = both;
  const create = microsoft.create.bind(microsoft);
  microsoft.create = (...args) => {
    const made = create(...args);
    if (args[1] === 'list') throw new DriveError('offline');
    return made;
  };
  await expect(a.move('microsoft')).rejects.toMatchObject({ problem: 'offline' });
  expect(microsoft.contents().size).toBeGreaterThan(0);
  microsoft.create = create;
  await a.cancel('microsoft');
  expect(microsoft.names()).toEqual([]);
  // Weeks later, tasks and lists deleted since: none of them comes back with the switch.
  for (const id of ['k1', 'k2']) a.edit(id, (text) => text.replace(/.*two.*\n/, ''));
  for (const id of ['k3', 'k4', 'k5']) a.leave(id, 'deleted');
  for (let day = 0; day < 3; day++) {
    tick(24 * HOUR);
    await a.sync();
  }
  await a.move('microsoft');
  for (let run = 0; run < 3; run++) await a.sync();
  expect([...a.lists.keys()]).toEqual(['k1', 'k2']);
  for (const id of ['k1', 'k2']) expect(bodyOf(a.text(id))).toHaveLength(1);
});

it('that move cut off twice, the lists moved back meanwhile: nothing is lost either', async () => {
  const lost: string[] = [];
  let cut = 0;
  for (let first = 1; first < 60; first++)
    for (let second = 1; second < 60; second++) {
      const { both, tick, make, synced, together } = two();
      const [a, tablet] = [make('A', 'google'), make('T', 'microsoft')];
      for (const pc of [a, tablet]) pc.turns = () => (tick(50), 0);
      for (const pc of [a, tablet]) pc.set('k1', taskList('k1', '- [ ] one [id:: one001]'));
      await synced([a, tablet]);
      a.edit('k1', (text) => `${text}- [ ] typed [id:: typ001]\n`);
      await a.sync();
      const has = (place: Where, name: string, what: string): boolean =>
        both[place].contents('meta').get(name)?.includes(what) === true;
      const cutAt = (at: number): Promise<void> =>
        a.move('microsoft', { how: 'closed', at }).catch(() => a.restart());
      await cutAt(first);
      // Marked already, or this cut is of no interest whatever the second is.
      if (a.state.provider !== 'google' || !has('google', 'compat.json', '"moved": {')) break;
      await cutAt(second);
      if (a.state.provider !== 'google') break;
      if (!both.microsoft.contents('meta').has('moved.json')) continue;
      cut++;
      tick(200_000);
      await tablet.sync();
      await tablet.move('google').catch(() => undefined);
      await together([a, tablet]);
      for (const pc of [a, tablet])
        if (!pc.text('k1').includes('typed'))
          lost.push(`${first}, ${second}: on ${pc.device}, knew ${String(a.state.moving?.mine)}`);
    }
  expect(cut).toBeGreaterThan(40);
  expect(lost).toEqual([]);
}, 60_000);
