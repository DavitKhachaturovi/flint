/**
 * SYNC-01 (D-190, docs/04 §7): Flint is closed right after it wrote a merged list here, before that
 * was noted, and the very task that tells it was written is changed before the next sync. Flint looks
 * at those lists first when it starts, and keeps what it finds.
 */
import { describe, expect, it } from 'vitest';
import { CutPc, cutOffPcs, settle, type Scene, type Stop } from '../../test/cut-off-pcs.js';
import { bodyOf, expectKept, taskList } from '../../test/several-lists.js';
import { FakeDrive } from './fake-drive.js';

const gamma = '- [ ] gamma [id:: ccc001]';
const alpha = '- [ ] alpha [id:: aaa001]';
const typed = '- [ ] gamma typed [id:: ccc001]';
const tick = (line: string): string =>
  line.replace('[ ]', '[x]').replace(' [id', ' [completion:: 2026-03-10] [id');

describe('a task on its way to another list, typed in here, this PC cut off while it writes them', () => {
  const stops: Stop[] = (['write k1', 'write k2'] as const).flatMap((at) =>
    [false, true].map((after) => ({ how: 'closed' as const, at, after })),
  );
  for (const like of ['google', 'onedrive'] as const)
    it.each(stops)(
      `its old copy ticked: the words typed stay (${like}, $at, $after)`,
      async (stop) => {
        const drive = like === 'google' ? new FakeDrive() : FakeDrive.oneDrive();
        const [here, there] = [new CutPc('A', drive), new CutPc('B', drive)];
        here.set('k1', taskList('k1', alpha));
        here.set('k2', taskList('k2', gamma));
        await settle(here, there);
        // Moved there, and cut off with the task in both lists in Drive.
        there.set('k1', taskList('k1', alpha, gamma));
        there.set('k2', taskList('k2'));
        await there.sync({ how: 'closed', at: 'drive update k1', after: true });
        here.set('k2', taskList('k2', typed));
        await here.sync(stop);
        here.edit('k2', (text) => text.replace(gamma, tick(gamma)).replace(typed, tick(typed)));
        await settle(here, there);
        for (const pc of [here, there]) {
          const all = [...bodyOf(pc.text('k1')), ...bodyOf(pc.text('k2'))].join('\n');
          expect(all).toContain('typed');
          expect(all).toContain('[x] gamma');
        }
      },
    );
});

it('what the first look finds is kept while a list is held by another program', async () => {
  const drive = new FakeDrive();
  const [here, there] = [new CutPc('A', drive), new CutPc('B', drive)];
  for (const [id, line] of [
    ['k1', alpha],
    ['k2', gamma],
  ] as const)
    here.set(id, taskList(id, line));
  await settle(here, there);
  there.set('k1', taskList('k1', tick(alpha)));
  there.set('k2', taskList('k2', gamma.replace('gamma', 'gamma there')));
  await there.sync();
  here.set('k2', taskList('k2', gamma, '- [ ] here [id:: her001]'));
  await here.sync({ how: 'closed', at: 'write k2' });
  const known = (): unknown[] => here.state.landing.map(({ listId, written }) => [listId, written]);
  expect(known()).toEqual([
    ['k1', true],
    ['k2', false],
  ]);
  // Saved: it is known after the next start as well, whatever is typed until then.
  here.edit('k1', () => taskList('k1', tick(alpha).replace('alpha', 'alpha typed')));
  here.restart();
  expect(known()).toEqual([
    ['k1', true],
    ['k2', false],
  ]);
  await settle(here, there);
  for (const pc of [here, there]) {
    expect(bodyOf(pc.text('k1'))).toEqual([tick(alpha).replace('alpha', 'alpha typed')]);
    expect(bodyOf(pc.text('k2')).join()).toContain('gamma there');
    expect(bodyOf(pc.text('k2')).join()).toContain('here [id');
  }
});

it('a list deleted there and edited here gets a new file: what is in that is read, whatever its version is called', async () => {
  // Google names a version by its content: the new file with the old text has the old one's name.
  const apart: string[] = [];
  for (let at = 1; at <= 24; at++)
    for (const after of [false, true]) {
      const drive = new FakeDrive();
      const [here, there] = [new CutPc('A', drive), new CutPc('B', drive)];
      here.set('k1', taskList('k1', alpha, gamma));
      await settle(here, there);
      there.leave('k1', 'deleted');
      drive.clock += 200_000;
      await there.sync();
      here.set('k1', taskList('k1', gamma));
      drive.clock += 200_000;
      await here.sync({ how: 'closed', at, after });
      there.back('k1');
      await settle(there, here);
      if (here.text('k1') !== there.text('k1')) apart.push(`${at}${after ? ', after' : ''}`);
    }
  expect(apart).toEqual([]);
}, 60_000);

describe('found by random runs: nothing typed or ticked is lost', () => {
  const found: [number, Scene][] = [
    [308828520, {}],
    [308828520, { uneven: true }],
    [417905071, { leaving: true }],
    [1356471, { leaving: true }],
    [1907709852, {}],
    [321799256, { count: 3, leaving: true }],
    [1174041279, { leaving: true }],
    [2115285266, { leaving: true }],
    [1859432948, { count: 3, leaving: true }],
  ];
  it.each(found)('%i %o', async (seed, scene) => {
    const outcome = await cutOffPcs(seed, scene);
    expectKept(outcome);
    expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
  });
});
