/**
 * SYNC-01 (docs/04 §7), after the review of 23 Dec 2026: a sync that is cut off never costs a word
 * or a tick. Every list of a merge is written here before any base moves or anything goes up, and
 * whether a list was written is told by its exact text.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cutOffPcs, settle, synced, CutPc, type Stop } from '../../test/cut-off-pcs.js';
import { SAME_RUNS } from '../../test/same-runs.js';
import { DriveError } from './drive.js';
import { FakeDrive } from './fake-drive.js';
import { bodyOf, expectKept, noteOf, taskList } from '../../test/several-lists.js';
import { madeFrom } from './diff.js';
import { readState } from './state.js';

const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 300);
const report = '- [ ] Report [id:: rep01]';
const edited = '- [ ] Report due Friday [id:: rep01]';
const eggs = '- [ ] Eggs [id:: egg01]';
const milk = '- [ ] Milk [id:: mil01]';
const ticked = (line: string): string =>
  line.replace('[ ]', '[x]').replace(' [id', ' [completion:: 2026-03-10] [id');
const lists = { k1: taskList('k1', report, eggs), k2: taskList('k2', milk) };
const pair = async (texts: Readonly<Record<string, string>>): Promise<[CutPc, CutPc]> =>
  (await synced(texts)) as [CutPc, CutPc];
const move = (pc: CutPc): void => {
  pc.edit('k1', (text) => text.replace(`${report}\n`, ''));
  pc.edit('k2', (text) => `${text}${report}\n`);
};

describe('a sync cut off among several lists', () => {
  it('a task moved here and edited there keeps the edit, wherever it stops', async () => {
    const stops: Stop[] = [{ how: 'locked', list: 'k1' }];
    stops.push({ how: 'locked', list: 'k2' });
    for (let at = 1; at <= 24; at++)
      for (const how of ['offline', 'closed'] as const)
        for (const after of [false, true]) stops.push({ how, at, after });
    for (const stop of stops) {
      const [a, b] = await pair(lists);
      a.edit('k1', (text) => text.replace(report, edited));
      await a.sync();
      move(b);
      await b.sync(stop);
      await settle(b, a);
      for (const pc of [a, b]) {
        expect(bodyOf(pc.text('k1')), JSON.stringify(stop)).toEqual([eggs]);
        expect(bodyOf(pc.text('k2')), JSON.stringify(stop)).toEqual([milk, edited]);
      }
    }
  });

  it('a task edited here and moved there keeps the edit, wherever it stops (in 1.9.1 too)', async () => {
    const stops: Stop[] = [{ how: 'locked', list: 'k1' }];
    stops.push({ how: 'locked', list: 'k2' });
    for (let at = 1; at <= 24; at++)
      for (const how of ['offline', 'closed'] as const)
        for (const after of [false, true]) stops.push({ how, at, after });
    for (const stop of stops) {
      const [a, b] = await pair(lists);
      move(a);
      await a.sync();
      b.edit('k1', (text) => text.replace(report, edited).replace('Eggs', 'Eggs ten'));
      await b.sync(stop);
      await settle(b, a);
      for (const pc of [a, b]) {
        expect(bodyOf(pc.text('k1')), JSON.stringify(stop)).toEqual([
          eggs.replace('Eggs', 'Eggs ten'),
        ]);
        expect(bodyOf(pc.text('k2')), JSON.stringify(stop)).toEqual([milk, edited]);
      }
    }
  });

  it('a full Drive, run after run: both edits are there once it has room', async () => {
    for (const editor of [0, 1]) {
      const [a, b] = await pair(lists);
      const change = (pc: CutPc): void =>
        pc.edit('k1', (text) => text.replace(report, edited).replace('Eggs', 'Eggs ten'));
      if (editor === 0) change(a);
      else move(a);
      await a.sync();
      if (editor === 0) move(b);
      else change(b);
      a.drive.quota = 0;
      for (let run = 0; run < 3; run++) expect(await b.sync()).toBe('quota');
      a.drive.quota = Infinity;
      await settle(b, a);
      for (const pc of [a, b]) expect(bodyOf(pc.text('k2'))).toEqual([milk, edited]);
    }
  });

  it('a locked list keeps none of the others from being written', async () => {
    const [a, b] = await pair({ ...lists, n1: noteOf('n1', 'one') });
    for (const id of ['k1', 'k2']) a.edit(id, (text) => text.replace('[ ]', '[x]'));
    a.edit('n1', (text) => `${text}two\n`);
    await a.sync();
    expect(await b.sync({ how: 'locked', list: 'k1' })).toBe('error');
    expect([b.text('k2'), b.text('n1')]).toEqual([a.text('k2'), a.text('n1')]);
    // Typed on in those meanwhile, and the lock still there.
    b.edit('n1', (text) => text.replace('two', 'two!'));
    await b.sync({ how: 'locked', list: 'k1' });
    await settle(b, a);
    expect(b.text('k1')).toContain('[x] Report');
    for (const pc of [a, b]) expect(bodyOf(pc.text('n1'))).toEqual(['one', 'two!']);
  });
});

describe('a list typed in before what arrived was written', () => {
  const paragraph = 'an old paragraph nobody needs here';
  const cases: [string, string, (text: string) => string, (text: string) => string, string[]][] = [
    [
      'another task ticked the same day',
      taskList('k1', eggs, milk),
      (text) => text.replace(eggs, ticked(eggs)),
      (text) => text.replace(milk, ticked(milk)),
      [ticked(eggs), ticked(milk)],
    ],
    [
      'the same words typed',
      noteOf('k1', 'shopping'),
      (text) => `${text}- milk\n`,
      (text) => `${text}- oat milk\n`,
      ['- milk', '- oat milk'],
    ],
    [
      'the same line changed on both',
      noteOf('k1', 'Dinner on Friday at 7'),
      (text) => text.replace('7', '8'),
      () => noteOf('k1', 'Lunch on Friday, table for 8'),
      ['Lunch on Friday, table for 8', '> Dinner on Friday at 8'],
    ],
    [
      'the same paragraph deleted on both',
      noteOf('k1', 'intro', paragraph, 'end'),
      (text) => text.replace(paragraph, 'call Nino'),
      (text) => text.replace(`${paragraph}\n`, ''),
      ['intro', '> call Nino', 'end'],
    ],
    [
      'the same priority on another task',
      taskList('k1', eggs, milk),
      (text) => text.replace('Eggs', 'Eggs [priority:: high]'),
      (text) => text.replace('Milk', 'Milk [priority:: high]'),
      [
        eggs.replace('Eggs', 'Eggs [priority:: high]'),
        milk.replace('Milk', 'Milk [priority:: high]'),
      ],
    ],
  ];
  for (const [name, start, there, here, wanted] of cases)
    it(`${name}: nothing that arrived is taken for deleted`, async () => {
      for (const stop of [
        { how: 'locked', list: 'k1' },
        { how: 'closed', at: 'write k1' },
      ] as Stop[]) {
        const [a, b] = await pair({ k1: start });
        a.edit('k1', there);
        await a.sync();
        await b.sync(stop);
        b.edit('k1', here);
        await settle(b, a);
        for (const pc of [a, b]) {
          const plain = bodyOf(pc.text('k1')).map((line) =>
            line.startsWith('> [!conflict]') ? null : line,
          );
          for (const line of wanted)
            expect(
              plain.map((each) => each?.replace(/^> /, '')),
              name,
            ).toContain(line.replace(/^> /, ''));
        }
      }
    });

  it('edited in one list, its task on the way to another: the edit goes with it', async () => {
    const [a, b] = await pair(lists);
    move(a);
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited));
    // k1 is written without the task, k2 isn't yet, and is typed in.
    await b.sync({ how: 'closed', at: 'write k2' });
    b.edit('k2', (text) => text.replace('Milk', 'Oat milk'));
    await settle(b, a);
    for (const pc of [a, b])
      expect(bodyOf(pc.text('k2'))).toEqual([milk.replace('Milk', 'Oat milk'), edited]);
  });

  it('the task waiting to be written, moved to a third list meanwhile: what arrived goes with it', async () => {
    const [a, b] = await pair({ ...lists, k3: taskList('k3') });
    a.edit('k1', (text) => text.replace(report, edited));
    await a.sync();
    b.edit('k1', (text) => text.replace(eggs, ticked(eggs)));
    await b.sync({ how: 'locked', list: 'k1' });
    b.edit('k1', (text) => text.replace(`${report}\n`, ''));
    b.edit('k3', (text) => `${text}${report}\n`);
    await settle(b, a);
    for (const pc of [a, b]) {
      expect(bodyOf(pc.text('k1'))).toEqual([ticked(eggs)]);
      expect(bodyOf(pc.text('k3'))).toEqual([edited]);
    }
  });

  it('typed in while the sync read Drive: merged, never written over', async () => {
    const [a, b] = await pair({ n1: noteOf('n1', 'one', 'two', 'three') });
    a.edit('n1', (text) => `${text}four\n`);
    await a.sync();
    b.before = (step) => {
      if (step !== 'drive read') return Promise.resolve();
      b.edit('n1', (text) => (text.includes('one!') ? text : text.replace('one', 'one!')));
      return Promise.resolve();
    };
    await b.sync();
    b.before = null;
    await settle(b, a);
    for (const pc of [a, b])
      expect(bodyOf(pc.text('n1'))).toEqual(['one!', 'two', 'three', 'four']);
  });

  it('two people at the end of one note, one of them during a sync: both lines, no callout', async () => {
    const [a, b] = await pair({ n1: noteOf('n1', 'one') });
    a.edit('n1', (text) => `${text}from A\n`);
    await a.sync();
    b.before = (step) => {
      if (step === 'drive read' && !b.text('n1').includes('from B'))
        b.edit('n1', (text) => `${text}from B\n`);
      return Promise.resolve();
    };
    await b.sync();
    b.before = null;
    await settle(b, a);
    for (const pc of [a, b]) expect(bodyOf(pc.text('n1'))).toEqual(['one', 'from A', 'from B']);
  });

  it('two lines deleted there, one of them here too: the other doesn’t come back unsaid', async () => {
    const [a, b] = await pair({ n1: noteOf('n1', 'one', 'X', 'Y', 'end') });
    a.edit('n1', (text) => text.replace('X\nY\n', ''));
    await a.sync();
    await b.sync({ how: 'closed', at: 'write n1' });
    b.edit('n1', (text) => text.replace('X\n', ''));
    await settle(b, a);
    for (const pc of [a, b]) expect(pc.text('n1')).toContain('[!conflict]');
  });

  it('never under a list being typed in: the sync waits for it', async () => {
    const [a, b] = await pair(lists);
    move(a);
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited));
    b.before = (step) => {
      if (step === 'write k2') b.busy.add('k1');
      return Promise.resolve();
    };
    const was = b.text('k1');
    await b.sync();
    expect(b.text('k1')).toBe(was);
    b.before = null;
    b.busy.clear();
    await settle(b, a);
    expect(bodyOf(a.text('k2'))).toEqual([milk, edited]);
  });
});

describe('a list that leaves while a sync waits to write it, and comes back as it was', () => {
  // k2 only changes, so that the run is noted.
  const start = { n1: noteOf('n1', 'one'), k1: taskList('k1', eggs), k2: taskList('k2', milk) };
  const more = async (): Promise<[CutPc, CutPc]> => {
    const [a, b] = await pair(start);
    a.edit('n1', (text) => `${text}from A\n`);
    a.edit('k1', (text) => text.replace(eggs, ticked(eggs)));
    a.edit('k2', (text) => text.replace(milk, ticked(milk)));
    await a.sync();
    return [a, b];
  };
  const kept = async (a: CutPc, b: CutPc): Promise<void> => {
    await settle(b, a);
    for (const pc of [a, b]) {
      expect(bodyOf(pc.text('n1'))).toEqual(['one', 'from A']);
      expect(bodyOf(pc.text('k1'))).toEqual([ticked(eggs)]);
    }
  };

  it('its delete undone while a sync reads Drive: what arrived is there', async () => {
    for (let at = 1; at <= 12; at++) {
      const [a, b] = await more();
      for (const id of ['n1', 'k1']) b.leave(id, 'deleted');
      let steps = 0;
      b.before = () => {
        if (++steps === at) for (const id of ['n1', 'k1']) b.back(id);
        return Promise.resolve();
      };
      await b.sync();
      b.before = null;
      for (const id of ['n1', 'k1']) b.back(id);
      await kept(a, b);
    }
  });

  it('restored after Flint was closed right before writing it: what arrived is there', async () => {
    for (const at of ['write n1', 'write k1']) {
      const [a, b] = await more();
      for (const id of ['n1', 'k1']) b.leave(id, 'deleted');
      await b.sync({ how: 'closed', at });
      expect(b.state.landing).toHaveLength(3);
      for (const id of ['n1', 'k1']) b.back(id);
      await kept(a, b);
    }
  });

  it('moved to a space and back around an offline sync: what arrived is there', async () => {
    for (const list of ['n1', 'k1']) {
      const [a, b] = await more();
      await b.sync({ how: 'locked', list });
      b.leave(list, 'away');
      await b.sync({ how: 'offline', at: 1 });
      b.back(list);
      await kept(a, b);
    }
  });
});

it('deleted, restored and synced, then deleted again as Flint closes, and restored: it stays', async () => {
  for (const first of [0, 1])
    for (let at = 1; at <= 12; at++)
      for (const after of [false, true]) {
        const pcs = await pair(lists);
        const [a, b] = pcs;
        const one = pcs[first] ?? a;
        one.leave('k1', 'deleted');
        await one.sync();
        one.back('k1');
        await settle(one, one === a ? b : a);
        a.leave('k1', 'deleted');
        await a.sync({ how: 'closed', at, after });
        a.back('k1');
        await settle(a, b);
        for (const pc of pcs)
          expect(pc.lists.has('k1'), `${first}, closed at ${at} ${after}`).toBe(true);
      }
});

it('a task edited here, on its way to a list that then left: the edit is there', async () => {
  const [a, b] = await pair(lists);
  move(a);
  await a.sync();
  b.edit('k1', (text) => text.replace(report, edited));
  await b.sync({ how: 'locked', list: 'k2' });
  // Not taken out of k1 while k2 can't get it.
  expect(b.text('k1')).toContain(edited);
  b.leave('k2', 'away');
  await b.sync({ how: 'offline', at: 1 });
  expect(b.text('k1')).toContain(edited);
  b.back('k2');
  await settle(b, a);
  for (const pc of [a, b]) expect(bodyOf(pc.text('k2'))).toEqual([milk, edited]);
});

it('a task on its way between two lists written, one typed in since, when a third left: the edit is there', async () => {
  // Once stopped after some lists went back, too: the next run goes on from there.
  for (const how of ['away', 'stopped'] as const)
    for (const typed of ['k1', 'k2', 'both'])
      for (const at of [null, 'write k1', 'write k2']) {
        const [a, b] = await pair({ ...lists, n1: noteOf('n1', 'one') });
        move(a);
        a.edit('n1', (text) => `${text}from A\n`);
        await a.sync();
        b.edit('k1', (text) => text.replace(report, edited));
        await b.sync({ how: 'locked', list: 'n1' });
        expect(b.text('k2')).toContain(edited);
        if (typed !== 'k2') b.edit('k1', (text) => text.replace('Eggs', 'Eggs ten'));
        if (typed !== 'k1') b.edit('k2', (text) => text.replace('Milk', 'Milk two'));
        b.leave('n1', 'away');
        if (how === 'stopped') {
          b.state.stopped.push('n1');
          b.back('n1');
          b.lists.delete('n1');
        }
        if (at !== null) await b.sync({ how: 'closed', at });
        await b.sync();
        const where = `${how}, ${typed}, closed at ${at}`;
        expect(b.text('k1') + b.text('k2'), where).toContain('due Friday');
        await settle(b, a);
        for (const pc of [a, b]) {
          const all = pc.text('k1') + pc.text('k2');
          const times = all.split('due Friday').length - 1;
          expect(times, where).toBe(1);
          if (typed !== 'k2') expect(all, where).toContain('Eggs ten');
          if (typed !== 'k1') expect(all, where).toContain('Milk two');
        }
      }
});

it('a second list leaves with the first, the one a task came from: the edit stays where it is now', async () => {
  for (const how of ['away', 'deleted'] as const)
    for (const at of [null, 'write k1', 'write k2'])
      for (const later of at === null ? [false] : [false, true]) {
        const [a, b] = await pair({ ...lists, n1: noteOf('n1', 'one') });
        move(a);
        a.edit('n1', (text) => `${text}from A\n`);
        await a.sync();
        b.edit('k1', (text) => text.replace(report, edited));
        await b.sync({ how: 'locked', list: 'n1' });
        b.leave('n1', 'away');
        // Before the way back starts, or once Flint was closed in the middle of it.
        if (!later) b.leave('k1', how);
        if (at !== null) await b.sync({ how: 'closed', at });
        if (later) b.leave('k1', how);
        await settle(b, a);
        for (const pc of [a, b])
          expect(pc.text('k2'), `${how}, closed at ${at}, ${later}`).toContain('due Friday');
      }
});

it('closed once the lists were written, then the one a task came from leaves: the edit stays', async () => {
  for (const how of ['away', 'deleted'] as const)
    for (const at of ['write k2', 'base k1', 'base k2']) {
      const [a, b] = await pair(lists);
      move(a);
      await a.sync();
      b.edit('k1', (text) => text.replace(report, edited));
      await b.sync({ how: 'closed', at });
      const written = b.text('k2').includes('due Friday');
      b.leave('k1', how);
      await settle(b, a);
      // Not written yet: the edit left with the list it is in, and is there when that is back.
      if (!written) b.back('k1');
      await settle(b, a);
      for (const pc of [a, b])
        expect(pc.text('k1') + pc.text('k2'), `${how}, closed at ${at}`).toContain('due Friday');
    }
});

it('one task whose list left stays, another in the same list goes back: neither edit is lost', async () => {
  const tea = '- [ ] Tea [id:: tea01]';
  // A swaps Report and Tea between the lists, B edits Report in k1; k2, with Tea, leaves unwritten.
  const [a, b] = await pair({ k1: taskList('k1', report, eggs), k2: taskList('k2', milk, tea) });
  a.set('k1', taskList('k1', eggs, tea));
  a.set('k2', taskList('k2', milk, report));
  await a.sync();
  b.edit('k1', (text) => text.replace(report, edited));
  await b.sync({ how: 'locked', list: 'k2' });
  b.leave('k2', 'away');
  await b.sync({ how: 'offline', at: 1 });
  expect(b.text('k1')).toContain('due Friday');
  expect(b.text('k1')).toContain('Tea');
  b.back('k2');
  await settle(b, a);
  for (const pc of [a, b]) {
    expect(pc.text('k1') + pc.text('k2')).toContain('due Friday');
    expect(pc.text('k1') + pc.text('k2')).toContain('Tea');
  }
});

it('closed once all were written, one typed in, the list a task came from leaves: the edit stays', async () => {
  for (const how of ['away', 'deleted'] as const) {
    const [a, b] = await pair({ ...lists, n1: noteOf('n1', 'one') });
    move(a);
    a.edit('n1', (text) => `${text}from A\n`);
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited));
    await b.sync({ how: 'closed', at: 'base k1' });
    expect(b.text('k2')).toContain(edited);
    b.edit('n1', (text) => text.replace('one', 'one more'));
    b.leave('k1', how);
    await settle(b, a);
    for (const pc of [a, b]) expect(pc.text('k2'), how).toContain('due Friday');
  }
});

it('tasks passed around between lists: each is in one of them before every write, edits kept', async () => {
  const task = (id: number, more = ''): string => `- [ ] Task${id}${more} [id:: ring${id}]`;
  const names = ['k1', 'k2', 'k3', 'k4'];
  const place = fc.integer({ min: 0, max: 3 });
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(place, place), { minLength: 4, maxLength: 14 }),
      async (moves) => {
        const at = (side: 0 | 1): Record<string, string> =>
          Object.fromEntries(
            names.map((name, list) => [
              name,
              taskList(
                name,
                ...moves.flatMap((move, id) => (move[side] === list ? [task(id)] : [])),
              ),
            ]),
          );
        const [a, b] = await pair(at(0));
        for (const [name, text] of Object.entries(at(1))) a.set(name, text);
        await a.sync();
        moves.forEach(([from], id) => {
          b.edit(names[from] ?? '', (text) => text.replace(task(id), task(id, ' mine')));
        });
        const all = (pc: CutPc): string => names.map((name) => pc.text(name)).join('');
        // Collected, as a sync catches what is thrown inside it.
        const nowhere: string[] = [];
        b.before = (step) => {
          moves.forEach((_, id) => {
            if (!all(b).includes(`Task${id} mine`)) nowhere.push(`Task${id} before ${step}`);
          });
          return Promise.resolve();
        };
        await b.sync();
        expect(nowhere).toEqual([]);
        b.before = null;
        await settle(b, a);
        for (const pc of [a, b])
          moves.forEach((_, id) => {
            expect(all(pc).split(`Task${id} mine`)).toHaveLength(2);
          });
      },
    ),
    { numRuns: Math.max(200, Math.ceil(RUNS / 10)) },
  );
}, 60_000);

it('a task moved on one PC and edited on the other, the mover’s sync cut off anywhere: the edit stays', async () => {
  for (const [from, to] of [
    ['k1', 'k2'],
    ['k2', 'k1'],
  ] as const)
    for (const [edit, mark] of [
      [edited, 'due Friday'],
      [ticked(report), '- [x] Report'],
      [`${report}\n    a note`, 'a note'],
    ] as const)
      // Within two minutes the writes count as made side by side (D-190 Q9).
      for (const gap of [20_000, 200_000])
        for (const how of ['offline', 'closed'] as const)
          for (let at = 3; at <= 12; at++) {
            const [a, b] = await pair({
              [from]: taskList(from, report, eggs),
              [to]: taskList(to, milk),
            });
            b.edit(from, (text) => text.replace(`${report}\n`, ''));
            b.edit(to, (text) => `${text}${report}\n`);
            a.edit(from, (text) => text.replace(report, edit));
            await b.sync({ how, at });
            for (const pc of [a, b, a]) {
              pc.drive.clock += gap;
              await pc.sync();
            }
            await settle(b, a);
            for (const pc of [a, b])
              expect(
                pc.text('k1') + pc.text('k2'),
                `${from} ${mark} ${gap} ${how} at ${at}`,
              ).toContain(mark);
          }
}, 30_000);

describe('a list deleted on one PC, edited on another that hadn’t seen its latest change', () => {
  const changed = async (more: (a: CutPc) => void = () => undefined): Promise<CutPc[]> => {
    const pcs = await synced({ ...lists, n1: noteOf('n1', 'one', 'two', 'three') }, 3);
    const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
    a.edit('k1', (text) => text.replace(eggs, ticked(eggs)));
    a.edit('n1', (text) => text.replace('one', 'one from A'));
    more(a);
    await a.sync();
    await c.sync();
    a.leave('k1', 'deleted');
    a.leave('n1', 'deleted');
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited));
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    return [b, c, a];
  };
  const both = (pcs: readonly CutPc[], where = ''): void => {
    for (const pc of pcs) {
      expect(bodyOf(pc.text('k1')), where).toEqual([edited, ticked(eggs)]);
      expect(bodyOf(pc.text('n1')), where).toEqual(['one from A', 'two', 'three from B']);
    }
  };

  it('comes back with both changes', async () => {
    const pcs = await changed();
    await settle(...pcs);
    both(pcs);
  });

  it('so too when that sync is cut off anywhere, and once more', async () => {
    for (const how of ['offline', 'closed'] as const)
      for (let at = 1; at <= 26; at++)
        for (const after of [false, true]) {
          const pcs = await changed();
          await pcs[0]?.sync({ how, at, after });
          await pcs[0]?.sync({ how, at: 1 + (at % 9), after });
          await settle(...pcs);
          both(pcs, `${how} at ${at} ${after}`);
        }
  });

  it('a task moved out of it right before is moved, once, with the edit', async () => {
    const pcs = await synced(lists);
    const [a, b] = pcs as [CutPc, CutPc];
    move(a);
    a.leave('k1', 'deleted');
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited).replace('Eggs', 'Eggs ten'));
    await settle(b, a);
    for (const pc of pcs) {
      expect(bodyOf(pc.text('k2'))).toEqual([milk, edited]);
      expect(bodyOf(pc.text('k1'))).toEqual(['- [ ] Eggs ten [id:: egg01]']);
    }
  });

  it('keeps a checkbox line another note has too', async () => {
    const pcs = await synced({
      n1: noteOf('n1', '- [ ] passport', 'end'),
      k1: noteOf('k1', '- [ ] passport'),
    });
    const [a, b] = pcs as [CutPc, CutPc];
    a.edit('n1', (text) => `${text}from A\n`);
    await a.sync();
    a.leave('n1', 'deleted');
    await a.sync();
    b.edit('n1', (text) => text.replace('end', 'the end'));
    await settle(b, a);
    for (const pc of pcs)
      expect(bodyOf(pc.text('n1'))).toEqual(['- [ ] passport', 'the end', 'from A']);
  });

  it('a copy Drive refuses to give holds back that list only, and not for good', async () => {
    const pcs = await changed();
    // OneDrive's isn't read there but put back.
    const refused = FakeDrive.like === 'onedrive' ? 'drive restore' : 'drive read trashed';
    const [b, , a] = pcs as [CutPc, CutPc, CutPc];
    a.edit('k2', (text) => `${text}- [ ] Tea [id:: tea01]\n`);
    await a.sync();
    b.before = (step) =>
      step === refused
        ? Promise.reject(new DriveError('other', 'Drive answered 403'))
        : Promise.resolve();
    await b.sync();
    expect(b.text('k2')).toContain('Tea');
    expect(a.drive.fileNamed('k1')).toBeUndefined();
    for (let run = 0; run < 6; run++) await b.sync();
    expect(a.drive.contents().get('k1')).toContain('due Friday');
    b.before = null;
    // Refused only for a while: nothing is missing.
    const others = await changed();
    let times = 0;
    (others[0] as CutPc).before = (step) =>
      step === refused && times++ < 2
        ? Promise.reject(new DriveError('other', 'Drive answered 403'))
        : Promise.resolve();
    await settle(...others);
    both(others);
  });

  it('a record that names another list’s file is not believed', async () => {
    const pcs = await changed();
    const { drive } = pcs[0] as CutPc;
    const other = drive.fileNamed('k2')?.id ?? '';
    const file = drive.fileNamed('removed.json');
    if (!file) throw new Error('no record');
    const record = JSON.parse(new TextDecoder().decode(drive.read(file))) as {
      removed: Record<string, { file?: string }>;
    };
    for (const each of Object.values(record.removed)) each.file = other;
    const content = new TextEncoder().encode(JSON.stringify(record));
    await drive.as().update(file, content, { device: 'elsewhere' });
    await settle(...pcs);
    both(pcs);
  });

  it('put back by a third PC, changed and deleted again: with what it said last', async () => {
    const pcs = await synced({ ...lists, n1: noteOf('n1', 'one', 'two', 'three') }, 3);
    const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
    a.leave('n1', 'deleted');
    await a.sync();
    a.back('n1');
    a.edit('n1', (text) => text.replace('one', 'one from A'));
    await a.sync();
    await c.sync();
    c.leave('n1', 'deleted');
    await c.sync();
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    await settle(b, a, c);
    for (const pc of pcs)
      expect(bodyOf(pc.text('n1'))).toEqual(['one from A', 'two', 'three from B']);
  });

  it('deleted from Drive’s trash too: this PC’s copy comes back', async () => {
    const pcs = await changed();
    pcs[0]?.drive.emptyTrash();
    await settle(...pcs);
    for (const pc of pcs) expect(pc.text('k1')).toContain('due Friday');
  });
});

describe('an edit this PC’s write replaced, and the list deleted before it was merged back', () => {
  /** B's write lands over A's of the same moment, and B stops at `at`. */
  const replaced = async (at: number): Promise<[CutPc, CutPc]> => {
    const [a, b] = await pair({ n1: noteOf('n1', 'one', '', 'end') });
    a.edit('n1', (text) => text.replace('one', 'one\nfrom A'));
    b.edit('n1', (text) => `${text}from B\n`);
    const { drive } = b;
    drive.gap = async (_file, device) => {
      if (device !== b.device) return;
      drive.gap = null;
      await a.sync();
    };
    await b.sync({ how: 'closed', at });
    drive.gap = null;
    drive.clock += 20_000;
    return [a, b];
  };
  const expectBoth = (pcs: readonly CutPc[], lines: readonly string[], where: string): void => {
    for (const pc of pcs) {
      const body = bodyOf(pc.text('n1')).filter((line) => !line.startsWith('> [!conflict]'));
      for (const line of lines)
        expect(
          body.filter((each) => each.replace(/^> /, '') === line),
          `${where}: ${line}`,
        ).toEqual([expect.any(String)]);
    }
  };

  it('deleted by the other PC, edited here: it comes back with both, wherever each sync stops', async () => {
    for (let at = 1; at <= 16; at++)
      for (const again of [null, 2, 4, 6, 8, 10, 12, 14, 16, 18]) {
        const [a, b] = await replaced(at);
        await a.sync();
        a.leave('n1', 'deleted');
        await a.sync();
        b.edit('n1', (text) => `${text}typed\n`);
        if (again !== null) await b.sync({ how: 'closed', at: again });
        await settle(b, a);
        expectBoth([a, b], ['from A', 'from B', 'typed'], `stops ${at} and ${again}`);
      }
  });

  it('so too when Drive’s version list lags, or refuses for a while', async () => {
    for (let at = 1; at <= 16; at++)
      for (const trouble of ['behind', 'refused'] as const) {
        const [a, b] = await replaced(at);
        await a.sync();
        a.leave('n1', 'deleted');
        await a.sync();
        const { drive } = b;
        if (trouble === 'behind') drive.behind = 1;
        else drive.trashedVersions = false;
        b.edit('n1', (text) => `${text}typed\n`);
        for (let run = 0; run < 2; run++) await b.sync();
        drive.behind = 0;
        drive.trashedVersions = true;
        await settle(b, a);
        expectBoth([a, b], ['from A', 'from B', 'typed'], `stop ${at}, ${trouble}`);
      }
  });

  it('a task both moved there in that moment, one edited it: the edit is there', async () => {
    for (const deleter of ['here', 'there']) {
      const [a, b] = await pair(lists);
      move(b);
      a.edit('k1', (text) => text.replace(`${report}\n`, ''));
      a.edit('k2', (text) => `${text}${edited}\n`);
      const { drive } = b;
      drive.gap = async (file, device) => {
        if (device !== b.device || file.flintId !== 'k2') return;
        drive.gap = null;
        await a.sync();
      };
      drive.behind = 1;
      await b.sync();
      drive.clock += 20_000;
      if (deleter === 'there') {
        await a.sync();
        a.leave('k2', 'deleted');
        await a.sync();
        b.edit('k2', (text) => text.replace(milk, ticked(milk)));
      } else b.leave('k2', 'deleted');
      drive.behind = 0;
      await settle(b, a);
      for (const pc of [a, b]) expect(pc.text('k2'), deleter).toContain('Report due Friday');
    }
  });

  it('Drive gives no versions of a file in its trash: it comes back without them, nothing else waits', async () => {
    const [a, b] = await replaced(8);
    await a.sync();
    a.leave('n1', 'deleted');
    await a.sync();
    a.drive.trashedVersions = false;
    b.edit('n1', (text) => `${text}typed\n`);
    b.set('k1', taskList('k1', eggs));
    expect(await b.sync()).toBe('synced');
    expect(a.drive.contents().get('k1')).toContain('Eggs');
    for (let run = 0; run < 3; run++) await settle(b, a);
    expectBoth([a, b], ['one', 'from B', 'typed'], 'refused');
    for (const pc of [a, b]) expect([pc.state.writes, pc.state.replaced]).toEqual([{}, {}]);
  });

  // (OneDrive gives them all, once the file is put back.)
  it.skipIf(FakeDrive.like === 'onedrive')(
    'and with no conflict; at once when Drive says there are none',
    async () => {
      for (const refusal of [403, 404] as const) {
        const [a, b] = await replaced(8);
        await a.sync();
        a.edit('n1', (text) => `${text}last\n`);
        await a.sync();
        a.leave('n1', 'deleted');
        await a.sync();
        a.drive.trashedVersions = false;
        a.drive.refusal = refusal;
        b.edit('n1', (text) => `${text}typed\n`);
        if (refusal === 404) await b.sync();
        else for (let run = 0; run < 3; run++) await settle(b, a);
        expect(bodyOf(b.text('n1')), String(refusal)).toEqual([
          'one',
          '',
          'end',
          'from B',
          'last',
          'typed',
        ]);
        if (refusal === 404) expect(b.drive.contents().get('n1')).toContain('typed');
      }
    },
  );

  it('deleted here while Drive’s version list lags: it comes back with the other PC’s edit', async () => {
    for (let at = 1; at <= 16; at++) {
      const [a, b] = await replaced(at);
      b.leave('n1', 'deleted');
      b.drive.behind = 1;
      for (let run = 0; run < 3; run++) await b.sync();
      b.drive.behind = 0;
      await settle(b, a);
      expectBoth([a, b], ['from A'], `stop ${at}`);
    }
  });

  it('deleted here, and Drive’s list never catches up: the delete goes through in the end', async () => {
    const [, b] = await replaced(8);
    b.leave('n1', 'deleted');
    b.drive.behind = 1;
    for (let run = 0; run < 25; run++) await b.sync();
    expect(b.drive.fileNamed('n1')).toBeUndefined();
  });
});

it('two lists that swap tasks: both edits are in a list here, wherever it stops', async () => {
  const tea = '- [ ] Tea [id:: tea01]';
  const poured = '- [ ] Tea poured [id:: tea01]';
  for (const at of ['write k1', 'write k2', 'base k1'])
    for (const after of [false, true])
      for (const leaves of ['k1', 'k2']) {
        const [a, b] = await pair({ k1: taskList('k1', report), k2: taskList('k2', tea) });
        a.set('k1', taskList('k1', tea));
        a.set('k2', taskList('k2', report));
        await a.sync();
        b.edit('k1', (text) => text.replace(report, edited));
        b.edit('k2', (text) => text.replace(tea, poured));
        await b.sync({ how: 'closed', at, after });
        const where = `${leaves} leaves, closed at ${at} ${after}`;
        for (const edit of ['due Friday', 'Tea poured'])
          expect(b.text('k1') + b.text('k2'), where).toContain(edit);
        b.leave(leaves, 'away');
        await b.sync({ how: 'offline', at: 1 });
        await b.sync();
        b.back(leaves);
        await settle(b, a);
        for (const pc of [a, b])
          for (const edit of ['due Friday', 'Tea poured'])
            expect(pc.text('k1') + pc.text('k2'), where).toContain(edit);
      }
});

it('a list left after what was typed was merged into what waits: the lists written go back all the way', async () => {
  const [a, b] = await pair(lists);
  move(a);
  a.edit('k2', (text) => text.replace(milk, ticked(milk)));
  await a.sync();
  b.edit('k1', (text) => text.replace(report, edited));
  await b.sync({ how: 'locked', list: 'k2' });
  // Typed in the one that waits, which waits on: merged again.
  b.edit('k2', (text) => text.replace('Milk', 'Milk two'));
  await b.sync({ how: 'locked', list: 'k2' });
  // Not taken out of k1 while k2 can't get it.
  expect(b.text('k1')).toContain(edited);
  b.leave('k2', 'away');
  await b.sync({ how: 'offline', at: 1 });
  expect(b.text('k1')).toContain(edited);
  b.back('k2');
  await settle(b, a);
  for (const pc of [a, b]) expect(pc.text('k1') + pc.text('k2')).toContain('due Friday');
});

describe('what a stopped sync noted, found later', () => {
  /** B, closed before the first of two merged lists was written. */
  const stopped = async (): Promise<[CutPc, CutPc]> => {
    const [a, b] = await pair(lists);
    a.edit('k1', (text) => text.replace(eggs, ticked(eggs)));
    a.edit('k2', (text) => text.replace(milk, ticked(milk)));
    await a.sync();
    b.edit('k1', (text) => `${text}- [ ] Tea [id:: tea01]\n`);
    await b.sync({ how: 'closed', at: 'write k1' });
    expect(b.state.landing).toHaveLength(2);
    return [a, b];
  };

  it('isn’t acted on once the lists were synced since', async () => {
    const [a, b] = await stopped();
    const { saved } = b;
    await settle(b, a);
    b.edit('k1', (text) => text.replace(/.*Tea.*\n/, ''));
    await settle(b, a);
    // The files go back to what they were then; the old note must not.
    const old = JSON.parse(saved ?? '') as { landing: { listId: string; before: string }[] };
    for (const { listId, before } of old.landing) b.set(listId, before);
    b.saved = JSON.stringify({ ...b.state, landing: old.landing });
    b.restart();
    const text = b.text('k1');
    b.drive.offline = true;
    await b.sync();
    expect(b.text('k1')).toBe(text);
    expect(b.state.landing).toEqual([]);
  });

  it('is left out when it isn’t in this form, or is another Drive folder’s', async () => {
    const [, b] = await stopped();
    const state = JSON.parse(b.saved ?? '') as Record<string, unknown>;
    const [first] = state['landing'] as Record<string, unknown>[];
    for (const landing of [null, {}, first, [{ ...first, text: 1 }], [first, null], 'x'])
      expect(readState(JSON.stringify({ ...state, landing })).landing).toEqual([]);
    b.state.folderId = null;
    b.drive.offline = true;
    const text = b.text('k1');
    await b.sync();
    expect([b.text('k1'), b.state.landing]).toEqual([text, []]);
  });

  it('a list deleted since comes back with what arrived; one stopped on this PC doesn’t', async () => {
    const [a, b] = await stopped();
    b.lists.delete('k2');
    await settle(b, a);
    expect(bodyOf(b.text('k2'))).toEqual([ticked(milk)]);
    const [, c] = await stopped();
    c.lists.delete('k2');
    c.state.stopped.push('k2');
    await settle(c);
    expect(c.lists.has('k2')).toBe(false);
  });
});

it('what a text was made from is told by its lines', () => {
  const text = (...lines: string[]): string => lines.map((line) => `${line}\n`).join('');
  const before = text('one', 'apple');
  const written = text('one', 'zebra', 'apple');
  expect(madeFrom(written, written, before)).toBe(true);
  expect(madeFrom(text('one', 'new', 'zebra', 'apple', 'more'), written, before)).toBe(true);
  for (const other of [before, text('one', 'zebra!', 'apple'), text('one', 'apple', 'zebras')])
    expect(madeFrom(other, written, before)).toBe(false);
  // Only taken out: a text that has it all may as well be the one before.
  expect(madeFrom(text('one', 'apple', 'more'), text('one'), before)).toBe(false);
  expect(madeFrom(text('one', 'more'), text('one'), before)).toBe(true);
  // One of the two lines it took out is still there.
  expect(madeFrom(text('one', 'Y'), text('one'), text('one', 'X', 'Y'))).toBe(false);
  expect(madeFrom(text('one', '', 'more'), text('one'), text('one', '', 'X'))).toBe(true);
});

for (const leaving of [false, true])
  it(`several lists and a note, syncs cut off at any step${leaving ? ', lists that leave and come back' : ''}: no word or tick lost, every PC the same`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(), fc.integer({ min: 2, max: 3 }), async (seed, count) => {
        const outcome = await cutOffPcs(seed, { count, leaving });
        expectKept(outcome);
        expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
      }),
      { numRuns: RUNS, ...SAME_RUNS },
    );
  }, 300_000);

it('the same with requests side by side answered in any order (D-198)', async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat(), fc.boolean(), async (seed, leaving) => {
      const outcome = await cutOffPcs(seed, { leaving, uneven: true });
      expectKept(outcome);
      expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
    }),
    { numRuns: Math.ceil(RUNS / 2), ...SAME_RUNS },
  );
}, 300_000);

it('a list deleted and brought back around a stop, or a task moved in it: words the random runs once lost', async () => {
  for (const [seed, count] of [
    // A delete that was cut off, undone, and the list put up by another PC meanwhile.
    [1020744511, 3],
    // Closed while it took over a delete; the list came back, the very same.
    [1776050258, 2],
    // Closed while two lists were written that a task moved between; one changed, a third one left.
    [1888103466, 2],
  ] as const) {
    const outcome = await cutOffPcs(seed, { count, leaving: true });
    expectKept(outcome);
    expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
  }
});

describe('two PCs with the same lists that sync for the first time at once: a file each per list', () => {
  const LIST = taskList('k1', '- [ ] Milk [id:: aaaa1]', '- [ ] Eggs [id:: bbbb1]');
  const NOTE = noteOf('n1', 'one', '', 'two');
  for (const third of [false, true])
    it(`no line only one of them had is lost${third ? ', nor one of a third PC that knew the older file' : ''}`, async () => {
      for (let at = 1; at <= 40; at++) {
        const drive = new FakeDrive();
        const [a, b, c] = ['A', 'B', 'C'].map((name) => new CutPc(name, drive)) as [
          CutPc,
          CutPc,
          CutPc,
        ];
        for (const pc of [a, b, c]) {
          pc.set('k1', LIST);
          pc.set('n1', NOTE);
        }
        a.edit('k1', (text) => `${text}- [ ] from A [id:: aaaa2]\n`);
        a.edit('n1', (text) => text.replace('one', 'one from A'));
        b.edit('k1', (text) => `${text}- [ ] from B [id:: bbbb2]\n`);
        b.edit('n1', (text) => text.replace('two', 'two from B'));
        c.edit('k1', (text) => `${text}- [ ] from C [id:: cccc2]\n`);
        let steps = 0;
        a.before = async () => {
          if (++steps !== at) return;
          a.before = null;
          drive.clock += 1_000;
          await b.sync();
          if (third) await c.sync();
          drive.clock += 1_000;
        };
        await a.sync();
        const reached = a.before === null;
        a.before = null;
        const pcs = third ? [a, b, c] : [a, b];
        await settle(...pcs);
        for (const pc of pcs) {
          const all = pc.text('k1') + pc.text('n1');
          for (const word of [
            'from A',
            'one from A',
            '] from B',
            'two from B',
            ...(third ? ['from C'] : []),
          ])
            expect([at, pc.device, all.includes(word) ? word : 'lost']).toEqual([
              at,
              pc.device,
              word,
            ]);
          expect(pc.text('k1')).toBe(a.text('k1'));
          expect(pc.text('n1')).toBe(a.text('n1'));
          expect(pc.text('k1').match(/Milk/g)).toHaveLength(1);
        }
        if (!reached) break;
      }
    });
});
