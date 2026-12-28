/**
 * SPACE-02 (docs/04 §9), after the review of 23 Dec 2026: a round that stops while its lists are put
 * in place, or finds one locked, never costs a word or a tick.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cutOffMembers,
  members,
  settleRounds,
  type CutMember,
  type RoundStop,
} from '../../test/cut-off-members.js';
import { SAME_RUNS } from '../../test/same-runs.js';
import { SpaceStoreError } from './store.js';
import { bodyOf, expectKept, noteOf, taskList } from '../../test/several-lists.js';

const eggs = '- [ ] Eggs [id:: egg01]';
const milk = '- [ ] Milk [id:: mil01]';
const ticked = (line: string): string =>
  line.replace('[ ]', '[x]').replace(' [id', ' [completion:: 2026-03-10] [id');
const pair = async (texts: Readonly<Record<string, string>>): Promise<[CutMember, CutMember]> =>
  (await members(texts)) as [CutMember, CutMember];

describe('a list typed in before what arrived was written', () => {
  const paragraph = 'an old paragraph nobody needs here';
  const cases: [string, string, (text: string) => string, (text: string) => string, string[]][] = [
    [
      'another task ticked the same day',
      taskList('A', eggs, milk),
      (text) => text.replace(eggs, ticked(eggs)),
      (text) => text.replace(milk, ticked(milk)),
      [ticked(eggs), ticked(milk)],
    ],
    [
      'the same words typed',
      noteOf('A', 'shopping'),
      (text) => `${text}- milk\n`,
      (text) => `${text}- oat milk\n`,
      ['shopping', '- milk', '- oat milk'],
    ],
    [
      'the same line changed on both',
      noteOf('A', 'Dinner on Friday at 7'),
      (text) => text.replace('7', '8'),
      () => noteOf('A', 'Lunch on Friday, table for 8'),
      ['Lunch on Friday, table for 8', '> Dinner on Friday at 8'],
    ],
    [
      'the same paragraph deleted on both',
      noteOf('A', 'intro', paragraph, 'end'),
      (text) => text.replace(paragraph, 'call Nino'),
      (text) => text.replace(`${paragraph}\n`, ''),
      ['intro', '> call Nino', 'end'],
    ],
  ];
  for (const [name, start, there, here, wanted] of cases)
    it(`${name}: nothing that arrived is taken for deleted`, async () => {
      for (const stop of [
        { how: 'locked', list: 'A' },
        { how: 'closed', at: 'write A' },
      ] as RoundStop[]) {
        const [alex, sam] = await pair({ A: start });
        alex.edit('A', there);
        await alex.round();
        await sam.round(stop);
        sam.edit('A', here);
        await settleRounds(sam, alex);
        for (const each of [alex, sam])
          expect(
            bodyOf(each.files.get('A')).filter((line) => !line.includes('[!conflict]')),
          ).toEqual(wanted);
      }
    });
});

it('a deleted list restored while its return waits to be written: what arrived is there', async () => {
  const start = { A: noteOf('A', 'one'), B: taskList('B', eggs) };
  for (const stop of [
    { how: 'closed', at: 'write A' },
    { how: 'closed', at: 'write B' },
    // Right after its own upload, and right before what arrived is noted.
    { how: 'closed', at: 'store revisions' },
    { how: 'closed', at: 'meta' },
    { how: 'undone', at: 0 },
  ] as const) {
    const [alex, sam] = await pair(start);
    alex.edit('A', (text) => `${text}from Alex\n`);
    alex.edit('B', (text) => text.replace(eggs, ticked(eggs)));
    await alex.round();
    for (const name of ['A', 'B']) sam.leave(name, 'deleted');
    if (stop.how === 'undone')
      sam.before = (step) => {
        if (step === 'store write') for (const name of ['A', 'B']) sam.back(name);
        return Promise.resolve();
      };
    await sam.round(stop.how === 'closed' ? stop : null);
    sam.before = null;
    for (const name of ['A', 'B']) sam.back(name);
    await settleRounds(sam, alex);
    for (const each of [alex, sam]) {
      expect(
        bodyOf(each.files.get('A')).map((line) => line.replace(/^> /, '')),
        String(stop.at),
      ).toEqual(expect.arrayContaining(['one', 'from Alex']));
      expect(bodyOf(each.files.get('B')), String(stop.at)).toEqual([ticked(eggs)]);
    }
  }
});

it('a deleted list restored, its delete sent and two rounds cut off: what arrived is there', async () => {
  const missing: string[] = [];
  for (const typed of [true, false])
    for (let first = 1; first <= 9; first++)
      for (let second = 1; second <= 14; second++) {
        const [alex, sam] = await pair({ A: taskList('A', eggs, milk), B: noteOf('B', 'one') });
        const later = (): void => void (sam.cloud.clock += 200_000);
        alex.edit('A', (text) => text.replace('Milk', 'Milk from Alex'));
        await alex.round();
        later();
        sam.leave('A', 'deleted');
        sam.edit('B', (text) => `${text}two\n`);
        await sam.round({ how: 'closed', at: first });
        sam.back('A');
        later();
        if (typed) sam.edit('A', (text) => text.replace(/^- .*Milk.*$/m, ticked));
        await sam.round({ how: 'closed', at: second });
        await settleRounds(sam, alex);
        for (const each of [alex, sam]) {
          const lines = bodyOf(each.files.get('A')).join('\n');
          if (!lines.includes('from Alex') || (typed && !lines.includes('[x] Milk')))
            missing.push(`${first}, ${second}, ${typed ? 'ticked' : 'as it was'}: ${lines}`);
        }
      }
  expect(missing).toEqual([]);
}, 60_000);

describe('a deleted list brought back by Undo while another member’s round is under way (D-208)', () => {
  const start = { A: taskList('A', eggs, milk), N: noteOf('N', 'one', 'two') };
  const typed = (member: CutMember): void => {
    member.edit('A', (text) => text.replace('Eggs', 'Eggs ten').replace(/^- .*Milk.*$/m, ticked));
    member.edit('N', (text) => text.replace('two', 'two, typed'));
  };
  /** Sam's delete is sent; the Undo's round lands before step `at` of the other's. */
  const missing = async (who: 'Alex' | 'Sam', gap: number, at: number): Promise<string[]> => {
    const [alex, sam] = await pair(start);
    if (who === 'Sam') alex.edit('A', (text) => `${text}- [ ] Tea [id:: tea01]\n`);
    for (const name of ['A', 'N']) sam.leave(name, 'deleted');
    await sam.round();
    sam.cloud.clock += gap;
    for (const name of ['A', 'N']) sam.back(name);
    typed(who === 'Alex' ? alex : sam);
    const [first, second] = who === 'Alex' ? [alex, sam] : [sam, alex];
    let steps = 0;
    first.before = async () => {
      if (++steps === at) await second.round();
    };
    await first.round();
    first.before = null;
    await settleRounds(sam, alex);
    return [alex, sam].flatMap((each) => {
      const all = [...bodyOf(each.files.get('A')), ...bodyOf(each.files.get('N'))].join('\n');
      const wanted = ['Eggs ten', '[x] Milk', 'two, typed', ...(who === 'Sam' ? ['Tea'] : [])];
      return wanted.filter((words) => !all.includes(words));
    });
  };
  it.each(['Alex', 'Sam'] as const)('what %s typed and ticked stays', async (who) => {
    const lost: string[] = [];
    for (const gap of [5_000, 200_000])
      for (let at = 1; at <= 12; at++)
        for (const words of await missing(who, gap, at)) lost.push(`${gap}, step ${at}: ${words}`);
    expect(lost).toEqual([]);
  });
});

it('a locked list keeps none of the lists after it from being written, round after round', async () => {
  const [alex, sam] = await pair({
    A: noteOf('A', 'one'),
    B: taskList('B', eggs, milk),
    C: noteOf('C', 'one'),
  });
  for (const name of ['A', 'C']) alex.edit(name, (text) => `${text}two\n`);
  alex.edit('B', (text) => text.replace(eggs, ticked(eggs)));
  await alex.round();
  for (const again of [1, 2, 3]) {
    expect((await sam.round({ how: 'locked', list: 'A' }))?.message).toBe('EBUSY');
    expect(bodyOf(sam.files.get('B'))[0]).toBe(ticked(eggs));
    expect(bodyOf(sam.files.get('C'))[1]).toBe('two');
    sam.edit('C', (text) => `${text}typed ${again}\n`);
    sam.edit('A', (text) => `${text}typed ${again}\n`);
  }
  sam.edit('B', (text) => text.replace(milk, ticked(milk)));
  await settleRounds(sam, alex);
  for (const each of [alex, sam]) {
    expect(bodyOf(each.files.get('B'))).toEqual([ticked(eggs), ticked(milk)]);
    for (const name of ['A', 'C'])
      expect(bodyOf(each.files.get(name))).toEqual(['one', 'two', 'typed 1', 'typed 2', 'typed 3']);
  }
});

describe('a list one member deleted, edited by another who hadn’t seen its latest change', () => {
  const report = '- [ ] Report [id:: rep01]';
  const edited = '- [ ] Report due Friday [id:: rep01]';
  const start = {
    A: taskList('A', report, eggs),
    B: taskList('B', milk),
    N: noteOf('N', 'one', 'two', 'three'),
  };
  /** Alex changes A and N, sends them, deletes both; Sam, who saw none of it, edits both. */
  const changed = async (): Promise<[CutMember, CutMember]> => {
    const [alex, sam] = await pair(start);
    alex.edit('A', (text) => text.replace(eggs, ticked(eggs)));
    alex.edit('N', (text) => text.replace('one', 'one from Alex'));
    await alex.round();
    for (const name of ['A', 'N']) alex.leave(name, 'deleted');
    await alex.round();
    sam.edit('A', (text) => text.replace(report, edited));
    sam.edit('N', (text) => text.replace('three', 'three from Sam'));
    return [alex, sam];
  };
  const both = (all: readonly CutMember[], where = ''): void => {
    for (const each of all) {
      expect(bodyOf(each.files.get('A')), where).toEqual([edited, ticked(eggs)]);
      expect(bodyOf(each.files.get('N')), where).toEqual([
        'one from Alex',
        'two',
        'three from Sam',
      ]);
    }
  };

  it('comes back with both changes, wherever that round stops', { timeout: 30_000 }, async () => {
    const all = await changed();
    await settleRounds(all[1], all[0]);
    both(all);
    for (let at = 1; at <= 16; at++)
      for (const after of [false, true]) {
        const [alex, sam] = await changed();
        await sam.round({ how: 'closed', at, after });
        await settleRounds(sam, alex);
        both([alex, sam], `closed at ${at} ${after}`);
      }
  });

  it('long ago, in a busy space: found without reading every version', async () => {
    const [alex, sam] = await changed();
    for (let n = 0; n < 60; n++) {
      alex.edit('B', (text) => text.replace(/Milk\S*/, `Milk${n}`));
      await alex.round();
    }
    const before = sam.cloud.calls.length;
    await sam.round();
    const reads = sam.cloud.calls.slice(before).filter((call) => call.includes('readRevision'));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.length).toBeLessThan(16);
    await settleRounds(alex, sam);
    both([alex, sam]);
  });

  it('keeps a checkbox line another note has too', async () => {
    const [alex, sam] = await pair({
      A: noteOf('A', '- [ ] passport', 'end'),
      B: noteOf('B', '- [ ] passport'),
    });
    alex.edit('A', (text) => `${text}from Alex\n`);
    await alex.round();
    alex.leave('A', 'deleted');
    await alex.round();
    sam.edit('A', (text) => text.replace('end', 'the end'));
    await settleRounds(sam, alex);
    for (const each of [alex, sam])
      expect(bodyOf(each.files.get('A'))).toEqual(['- [ ] passport', 'the end', 'from Alex']);
  });

  it('older versions the provider refuses to give don’t stop the space for good', async () => {
    const [alex, sam] = await changed();
    sam.before = (step) =>
      step === 'store revision'
        ? Promise.reject(new SpaceStoreError('other', '403'))
        : Promise.resolve();
    for (let round = 0; round < 6; round++) await sam.round();
    expect(sam.shared().get('A')).toContain('due Friday');
    // Refused only for a while: nothing is missing.
    const all = await changed();
    let times = 0;
    all[1].before = (step) =>
      step === 'store revision' && times++ < 2
        ? Promise.reject(new SpaceStoreError('other', '403'))
        : Promise.resolve();
    await settleRounds(all[1], all[0]);
    both(all);
    expect(alex.files.size).toBeGreaterThan(0);
  });

  it('a task moved out of it right before is moved, once, with the edit', async () => {
    const [alex, sam] = await pair(start);
    alex.edit('B', (text) => `${text}${report}\n`);
    alex.leave('A', 'deleted');
    await alex.round();
    sam.edit('A', (text) => text.replace(report, edited).replace('Eggs', 'Eggs ten'));
    await settleRounds(sam, alex);
    for (const each of [alex, sam]) {
      expect(bodyOf(each.files.get('B'))).toEqual([milk, edited]);
      expect(bodyOf(each.files.get('A'))).toEqual(['- [ ] Eggs ten [id:: egg01]']);
    }
  });
});

it(
  'a pinned task another member moved to another list: the pin goes with it, wherever that round stops',
  { timeout: 30_000 },
  async () => {
    const pinned = '- [ ] Eggs [reminder:: 2026-03-12T09:00] [pinned:: true] [id:: egg01]';
    for (const [from, to] of [
      ['A', 'B'],
      ['B', 'A'],
      ['A', 'C'],
    ] as const)
      for (let at = 1; at <= 14; at++)
        for (const after of at === 14 ? [false, true] : [false]) {
          const [alex, sam] = await pair({
            A: taskList('A', from === 'A' ? eggs : milk),
            B: taskList('B', from === 'B' ? eggs : milk.replace('mil01', 'mil02')),
          });
          sam.edit(from, (text) => text.replace(eggs, pinned));
          await sam.round();
          alex.edit(from, (text) => text.replace(`${eggs}\n`, ''));
          alex.edit(to, (text) => `${text === '' ? taskList(to) : text}${eggs}\n`);
          await alex.round();
          await sam.round({ how: 'closed', at, after });
          await settleRounds(sam, alex);
          const where = `${from} to ${to}, ${after ? 'after' : 'before'} step ${at}`;
          expect(sam.files.get(to), where).toContain(pinned);
          expect(alex.files.get(to), where).not.toContain('pinned');
          // Cleared where it is now, it stays cleared.
          sam.edit(to, (text) => text.replace(pinned, eggs));
          await settleRounds(sam, alex);
          expect(sam.files.get(to), where).not.toContain('pinned');
        }
  },
);

it('found by random runs: a list back as an old copy between two cut-off rounds', async () => {
  const outcome = await cutOffMembers(1523950243, { count: 3, leaving: true });
  expectKept(outcome);
  expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
});

const RUNS = Math.ceil(Number(process.env['FLINT_FUZZ_RUNS'] ?? 300) / 3);
for (const [leaving, races] of [
  [false, false],
  [true, false],
  [true, true],
] as const)
  it(`several lists and a note, rounds cut off at any step${leaving ? ', lists that leave and come back' : ''}${races ? ', rounds that overlap' : ''}: no word or tick lost, everyone the same`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(), fc.integer({ min: 2, max: 3 }), async (seed, count) => {
        const outcome = await cutOffMembers(seed, { count, leaving, races });
        expectKept(outcome);
        expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
      }),
      { numRuns: RUNS, ...SAME_RUNS },
    );
  }, 300_000);
