/**
 * SPACE-02 (D-211): a task deleted, or gone with its list, that a member puts back who never saw its
 * latest change: that change isn't one they took out.
 */
import { describe, expect, it } from 'vitest';
import {
  cutOffMembers,
  members,
  settleRounds,
  type CutMember,
} from '../../test/cut-off-members.js';
import { bodyOf, expectKept, taskList } from '../../test/several-lists.js';

const report = '- [ ] Report [id:: rep01]';
const draft = '- [ ] Report draft [id:: rep01]';
const eggs = '- [ ] Eggs [id:: egg01]';
const milk = '- [ ] Milk [id:: mil01]';
const tick = (text: string): string =>
  text.replace(/^- \[ \] (Report.*) \[id/m, '- [x] $1 [completion:: 2026-03-10] [id');

/** What isn't in everyone's lists, or not the same for all. */
function missing(all: readonly CutMember[], ...wanted: string[]): string[] {
  const texts = all.map((each) =>
    [...each.files.keys()]
      .sort()
      .flatMap((name) => bodyOf(each.files.get(name)))
      .join('\n'),
  );
  return [
    ...wanted.filter((words) => texts.some((text) => !text.includes(words))),
    ...(new Set(texts).size > 1 ? ['not the same for all'] : []),
  ];
}

it('found by random runs: retitled and moved, its list deleted and back after a stop', async () => {
  const outcome = await cutOffMembers(1292928735, { count: 3, leaving: true, races: true });
  expectKept(outcome);
  expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
});

describe('Flint closed anywhere in the round that sends the delete, then undone', () => {
  const cases: [string, (alex: CutMember) => void, (alex: CutMember) => () => void][] = [
    [
      'retitled and moved to a list that is deleted',
      (alex) => {
        alex.edit('B', (text) => text.replace(`${report}\n`, ''));
        alex.edit('A', (text) => `${text}${draft}\n`);
      },
      (alex) => {
        alex.leave('A', 'deleted');
        return () => void alex.back('A');
      },
    ],
    [
      'retitled where it is, deleted there with another list',
      (alex) => alex.edit('B', (text) => text.replace(report, draft)),
      (alex) => {
        alex.leave('A', 'deleted');
        alex.edit('B', (text) => text.replace(`${draft}\n`, ''));
        return () => {
          alex.back('A');
          alex.edit('B', (text) => `${text}${draft}\n`);
        };
      },
    ],
  ];
  it.each(cases)(
    '%s: both changes stay',
    async (_name, change, remove) => {
      const lost: string[] = [];
      for (let at = 1; at <= 12; at++)
        for (const after of [false, true]) {
          const all = await members({ A: taskList('A', eggs), B: taskList('B', milk, report) });
          const [alex, sam] = all as [CutMember, CutMember];
          change(alex);
          await alex.round();
          const undo = remove(alex);
          await alex.round({ how: 'closed', at, after });
          alex.cloud.clock += 200_000;
          // Sam, who saw none of it, ticks the task.
          sam.edit('B', tick);
          await sam.round();
          undo();
          await settleRounds(alex, sam);
          for (const words of missing(all, 'Report draft', '[x] Report'))
            lost.push(`${after ? 'after' : 'before'} step ${at}: ${words}`);
        }
      expect(lost).toEqual([]);
    },
    60_000,
  );
});

describe('an old copy restored here, of a list another member’s edit had brought back', () => {
  it('found by random runs', async () => {
    const outcome = await cutOffMembers(527980212, { count: 3, leaving: true, races: true });
    expectKept(outcome);
    expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
  });

  it('Flint closed anywhere in the round that takes the list back: the edit stays', async () => {
    const lost: string[] = [];
    for (let at = 1; at <= 14; at++)
      for (const after of [false, true]) {
        const all = await members({ A: taskList('A', eggs), B: taskList('B', milk, report) });
        const [alex, sam] = all as [CutMember, CutMember];
        alex.leave('B', 'deleted');
        await alex.round();
        sam.edit('B', (text) => tick(text.replace(report, draft)));
        await sam.round();
        alex.edit('A', (text) => text.replace('Eggs', 'Eggs ten'));
        await alex.round({ how: 'closed', at, after });
        alex.back('B');
        await settleRounds(alex, sam);
        for (const words of missing(all, 'Eggs ten', 'Milk', '[x] Report draft'))
          lost.push(`${after ? 'after' : 'before'} step ${at}: ${words}`);
      }
    expect(lost).toEqual([]);
  }, 60_000);

  it('closed again before its next write lands: the edit stays all the same', async () => {
    const lost: string[] = [];
    for (let first = 2; first <= 6; first++)
      for (let second = 1; second <= 14; second++)
        for (const after of [false, true]) {
          const all = await members({ A: taskList('A', eggs), B: taskList('B', milk, report) });
          const [alex, sam] = all as [CutMember, CutMember];
          alex.leave('B', 'deleted');
          await alex.round();
          sam.edit('B', (text) => tick(text.replace(report, draft)));
          await sam.round();
          alex.edit('A', (text) => text.replace('Eggs', 'Eggs ten'));
          await alex.round({ how: 'closed', at: first });
          sam.edit('A', (text) => `${text}- [ ] Tea [id:: tea01]\n`);
          await sam.round();
          alex.back('B');
          await alex.round({ how: 'closed', at: second, after });
          await settleRounds(alex, sam);
          for (const words of missing(all, 'Tea', '[x] Report draft'))
            lost.push(`${first}, ${after ? 'after' : 'before'} ${second}: ${words}`);
        }
    expect(lost).toEqual([]);
  }, 60_000);
});
