/**
 * SYNC-01 (docs/04 §7), after the review of 23 Dec 2026: a sync that is cut off never costs a word
 * or a tick. Every list of a merge is written here before any base moves or anything goes up, and
 * whether a list was written is told by its exact text.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cutOffPcs, settle, synced, type CutPc, type Stop } from '../../test/cut-off-pcs.js';
import { bodyOf, expectKept, noteOf, taskList } from '../../test/several-lists.js';
import { madeFrom } from './diff.js';
import { readState } from './state.js';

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

  it('never under a list being typed in: the sync waits for it', async () => {
    const [a, b] = await pair(lists);
    move(a);
    await a.sync();
    b.edit('k1', (text) => text.replace(report, edited));
    b.before = (step) => {
      if (step === 'write k1') b.busy.add('k2');
      return Promise.resolve();
    };
    const was = b.text('k2');
    await b.sync();
    expect(b.text('k2')).toBe(was);
    b.before = null;
    b.busy.clear();
    await settle(b, a);
    expect(bodyOf(a.text('k2'))).toEqual([milk, edited]);
  });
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
});

const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 300);
it('several lists and a note, syncs cut off at any step: no word or tick lost, every PC the same', async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat(), fc.integer({ min: 2, max: 3 }), async (seed, count) => {
      const outcome = await cutOffPcs(seed, { count });
      expectKept(outcome);
      expect([outcome.agree, outcome.quiet]).toEqual([true, true]);
    }),
    { numRuns: RUNS },
  );
}, 120_000);
