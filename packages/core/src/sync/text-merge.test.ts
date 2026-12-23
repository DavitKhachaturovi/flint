/**
 * SYNC-01, SPACE-02 (Davit's test of two PCs in one note, 23 Dec 2026): changes at different lines
 * combine also when the lines touch, and lines both added at one place keep the order they came in.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { additions, edits, START, Typing, type Edit } from '../../test/outline-typing.js';
import { mergeLines, mergeText } from './text-merge.js';

const RUNS = Number(process.env.FLINT_FUZZ_RUNS ?? 2000);
const TIMEOUT = Math.max(20_000, RUNS * 5);
const labels = { mine: 'PC-A', theirs: 'PC-B', when: '10 Mar 10:00' };
const merge = (base: string, mine: string, theirs: string): string[] =>
  mergeText(base, mine, theirs, labels).text.split('\n');

describe('two PCs in one note', () => {
  it('lines both added at the end: Drive’s first, then this PC’s, each block whole', () => {
    expect(merge('one', 'one\napple', 'one\nzebra 1\nzebra 2')).toEqual([
      'one',
      'zebra 1',
      'zebra 2',
      'apple',
    ]);
    expect(merge('one\nlast', 'one\nzebra\nlast', 'one\n\napple\nlast')).toEqual([
      'one',
      '',
      'apple',
      'zebra',
      'last',
    ]);
  });

  it('a line in common in what both added is no conflict', () => {
    expect(
      merge(
        'fly\nall right',
        'fly\nall right\n\nso slow\nin a hole\nout of control',
        'fly\nall right\nin a hole\nlosing it',
      ),
    ).toEqual([
      'fly',
      'all right',
      'in a hole',
      'losing it',
      '',
      'so slow',
      'in a hole',
      'out of control',
    ]);
  });

  it('both started with the same line: it is there once', () => {
    expect(merge('one', 'one\nmilk\nbread', 'one\nmilk\neggs')).toEqual([
      'one',
      'milk',
      'eggs',
      'bread',
    ]);
    expect(merge('one', 'one\nmilk\nbread', 'one\nmilk')).toEqual(['one', 'milk', 'bread']);
  });

  it('paragraphs both added at the end stay apart; a line one side has twice stays twice', () => {
    expect(merge('Intro.', 'Intro.\n\nAlex para.', 'Intro.\n\nSam para.')).toEqual([
      'Intro.',
      '',
      'Sam para.',
      '',
      'Alex para.',
    ]);
    // Alex moved "call Bob" down; Sam kept it and added another where Alex put it.
    const merged = merge(
      'call Bob\npay rent',
      'pay rent\ncall Bob',
      'call Bob\npay rent\ncall Bob\nbook hut',
    );
    expect(merged.filter((line) => line === 'call Bob')).toHaveLength(2);
  });

  it('a line edited here, one added right under or above it there: both, no conflict', () => {
    expect(merge('one\ntwo\nthree', 'one\ntwo!\nthree', 'one\ntwo\nnew\nthree')).toEqual([
      'one',
      'two!',
      'new',
      'three',
    ]);
    expect(merge('one\ntwo\nthree', 'one\nnew\ntwo\nthree', 'one\ntwo!\nthree')).toEqual([
      'one',
      'new',
      'two!',
      'three',
    ]);
    // Finishing the last line while the other PC writes on below it.
    expect(merge('one\ntw', 'one\ntwo is done\nand more', 'one\ntw\nbelow')).toEqual([
      'one',
      'two is done',
      'and more',
      'below',
    ]);
  });

  it('the same line edited on both still gets its callout, and so do lines with a code fence', () => {
    expect(merge('one\ntwo', 'one\ntwo A', 'one\ntwo B').join('\n')).toContain('[!conflict]');
    expect(merge('one\ntwo\nthree', 'one\n2\n3', 'one\ntwo\nnew\nthree').join('\n')).toContain(
      '[!conflict]',
    );
    expect(merge('one', 'one\n```\ncode\n```', 'one\nnew').join('\n')).toContain('[!conflict]');
  });

  it('a line added under an item that became another one keeps the callout', () => {
    const under = (was: string, now: string): string =>
      merge(`${was}\n- end`, `${was}\n  - his number 555\n- end`, `${now}\n- end`).join('\n');
    for (const [was, now] of [
      ['- call Bob', '- call Ann'],
      ['- Milk', '- Mushrooms'],
      ['- [ ] ნინოს დარეკვა', '- [ ] ლუკას დარეკვა'],
      ['- 🎒', '- ⛺'],
    ] as const)
      expect(under(was, now)).toContain('[!conflict]');
    // Finished, corrected, added to or ticked, it is the same item.
    for (const [was, now] of [
      ['- cal', '- call Bob'],
      ['- buy tickest', '- buy tickets'],
      ['- Milk', '- Oat milk, 2 l'],
      ['- [ ] call Bob', '- [x] call Bob'],
      ['- ნინო', '- ნინოს დარეკვა'],
    ] as const)
      expect(under(was, now)).toBe(`${now}\n  - his number 555\n- end`);
  });

  it('a nested line stays under its parent when the other PC adds an item there', () => {
    expect(merge('- A\n- B', '- A\n- B\n  - of B', '- A\n- B\n- C')).toEqual([
      '- A',
      '- B',
      '  - of B',
      '- C',
    ]);
    // Drive's own nested lines first, then this PC's, then Drive's next item.
    expect(merge('- A', '- A\n  - mine', '- A\n  - drive\n    - deep\n- C')).toEqual([
      '- A',
      '  - drive',
      '    - deep',
      '  - mine',
      '- C',
    ]);
    // Drive edited the parent and added an item under it, all one change.
    expect(merge('- A\n- B', '- A\n- B\n  - of B', '- A\n- B!\n- C')).toEqual([
      '- A',
      '- B!',
      '  - of B',
      '- C',
    ]);
    // This PC added under A and edited B, where Drive added an item between them.
    expect(merge('- A\n- B', '- A\n  - of A\n- B!', '- A\n- New\n- B')).toEqual([
      '- A',
      '  - of A',
      '- New',
      '- B!',
    ]);
  });

  it('a line added right under one the other side deleted keeps the callout', () => {
    const cases = [
      // An item with a line added under it; the last line of a section; the last line of the note.
      ['- A\n- B\n- C', '- A\n- B\n  - on B\n- C', '- A\n- C', 'on B'],
      ['# T\n## Old\n- x\n## Next', '# T\n## Old\n- x\n- y\n## Next', '# T\n## Next', 'y'],
      ['- A\n- B\n- C', '- A\n- B\n  - on B\n- C', '- A\n- C\n- D', 'on B'],
    ] as const;
    for (const [base, mine, theirs, added] of cases)
      for (const [here, there] of [
        [mine, theirs],
        [theirs, mine],
      ] as const) {
        const result = mergeText(base, here, there, labels);
        expect(result.conflicts).toBe(1);
        expect(result.text).toContain(added);
      }
    // A blank line taken out above it is no reason for one.
    expect(merge('one\n\n', 'one\n\ntwo', 'one\n')).toEqual(['one', 'two']);
  });

  it('the same line moved, or added beside a change, on both sides is there once', () => {
    expect(merge('call Bob\nq', 'q\ncall Bob', 'q\ncall Bob\nz')).toEqual(['q', 'call Bob', 'z']);
    expect(merge('a\nb', 'a\nb\nmilk', 'a\nb2\nmilk')).toEqual(['a', 'b2', 'milk']);
    expect(merge('a\nb', 'a\nb2\nmilk', 'a\nb\nmilk\neggs')).toEqual(['a', 'b2', 'milk', 'eggs']);
    // The end of Drive's changed lines is what this PC added.
    expect(merge('a\nb', 'a\nb\nmilk', 'a\nb2\neggs\nmilk')).toEqual(['a', 'b2', 'eggs', 'milk']);
    expect(merge('a\nb', 'a\nmilk\nb', 'a\nmilk\nb2')).toEqual(['a', 'milk', 'b2']);
    // Two copies in the note, each side moving another one: both stay.
    const two = merge('P\nq\nP\nr', 'q\nP\nr\nP', 'P\nq\nr\nP');
    expect(two.filter((line) => line === 'P').length).toBeGreaterThanOrEqual(2);
  });

  it('undo of an agent’s change keeps the callout for lines added at one place (D-185)', () => {
    expect(mergeLines(['one'], ['one', 'a'], ['one', 'b'], labels, 'callout').conflicts).toBe(1);
  });
});

/**
 * Several PCs in one note, through a Drive that takes a write only over its newest copy. Every line
 * typed is its own text, so what became of each is known; blank lines are typed too.
 */
type Step =
  | { readonly kind: 'add'; readonly pc: number; readonly at: number; readonly blank: boolean }
  | { readonly kind: 'append'; readonly pc: number }
  /** A line many notes have more than once (a rule, the same item). */
  | { readonly kind: 'repeat'; readonly pc: number; readonly at: number; readonly text: string }
  | { readonly kind: 'edit'; readonly pc: number; readonly at: number }
  | { readonly kind: 'remove'; readonly pc: number; readonly at: number }
  | { readonly kind: 'sync'; readonly pc: number };

const REPEATED = ['---', '- item'];

const steps = (pcs: number, repeats = false): fc.Arbitrary<Step[]> => {
  const pc = fc.nat({ max: pcs - 1 });
  const at = fc.nat({ max: 30 });
  return fc.array(
    fc.oneof(
      { weight: 4, arbitrary: fc.record({ kind: fc.constant('append' as const), pc }) },
      {
        weight: 3,
        arbitrary: fc.record({ kind: fc.constant('add' as const), pc, at, blank: fc.boolean() }),
      },
      {
        weight: repeats ? 3 : 0,
        arbitrary: fc.record({
          kind: fc.constant('repeat' as const),
          pc,
          at,
          text: fc.constantFrom(...REPEATED),
        }),
      },
      { weight: 2, arbitrary: fc.record({ kind: fc.constant('edit' as const), pc, at }) },
      { weight: 1, arbitrary: fc.record({ kind: fc.constant('remove' as const), pc, at }) },
      { weight: 5, arbitrary: fc.record({ kind: fc.constant('sync' as const), pc }) },
    ),
    { minLength: 4, maxLength: 40 },
  );
};

interface Played {
  readonly notes: string[][];
  readonly conflicts: number;
  /** Lines typed and never edited or removed by anyone, in the order each PC appended them. */
  readonly untouched: Set<string>;
  readonly appended: string[][];
  /** Each repeated line: how often it was typed, by PC. */
  readonly repeated: Map<string, number[]>;
}

function play(pcs: number, script: readonly Step[], start: readonly string[]): Played {
  let drive = [...start];
  const sides = Array.from({ length: pcs }, () => ({ base: [...start], note: [...start] }));
  const untouched = new Set<string>(start.filter((line) => line !== ''));
  const appended: string[][] = sides.map(() => []);
  const repeated = new Map(REPEATED.map((line) => [line, sides.map(() => 0)]));
  let counter = 0;
  let conflicts = 0;
  const sync = (index: number): void => {
    const side = sides[index];
    if (!side) return;
    const merged = mergeLines(side.base, side.note, drive, labels);
    conflicts += merged.conflicts;
    side.note = merged.lines;
    drive = [...merged.lines];
    side.base = [...merged.lines];
  };
  for (const step of script) {
    const side = sides[step.pc];
    if (!side) continue;
    if (step.kind === 'sync') {
      sync(step.pc);
      continue;
    }
    const text = `pc${step.pc} line ${++counter}`;
    if (step.kind === 'append') {
      side.note.push(text);
      untouched.add(text);
      appended[step.pc]?.push(text);
    } else if (step.kind === 'repeat') {
      side.note.splice(step.at % (side.note.length + 1), 0, step.text);
      const typed = repeated.get(step.text);
      if (typed) typed[step.pc] = (typed[step.pc] ?? 0) + 1;
    } else if (step.kind === 'add') {
      const at = step.at % (side.note.length + 1);
      side.note.splice(at, 0, ...(step.blank ? ['', text] : [text]));
      untouched.add(text);
    } else {
      const at = side.note.length === 0 ? -1 : step.at % side.note.length;
      const old = side.note[at];
      if (old === undefined || old === '' || old.startsWith('>') || REPEATED.includes(old))
        continue;
      untouched.delete(old);
      if (step.kind === 'remove') side.note.splice(at, 1);
      else side.note[at] = `${old} (edited ${counter})`;
    }
  }
  // Everyone in turn, twice: what is on Drive then is what everyone has.
  for (let round = 0; round < 2; round++) for (let pc = 0; pc < pcs; pc++) sync(pc);
  return { notes: sides.map((side) => side.note), conflicts, untouched, appended, repeated };
}

describe('several PCs in one note, merging at any moment', () => {
  const start = ['# Trip', '', 'Leave Friday', '', 'Where to stay', ''];

  it(
    'no line is lost or doubled, and every PC ends with the same note',
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 2, max: 4 }), steps(4), (pcs, script) => {
          const { notes, untouched, conflicts } = play(pcs, script, start);
          for (const note of notes) expect(note).toEqual(notes[0]);
          const count = (lines: readonly string[], line: string): number =>
            lines.filter((each) => each === line).length;
          const note = notes[0] ?? [];
          const bare = note.map((line) => line.replace(/^(?:> ?)+/, ''));
          for (const line of untouched) {
            expect([line, count(bare, line) > 0]).toEqual([line, true]);
            // A callout (the same line edited on two PCs) may quote a line that is also in the note.
            expect([line, count(conflicts > 0 ? note : bare, line) <= 1]).toEqual([line, true]);
          }
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it(
    'only adding lines, anywhere: never a conflict, and each PC’s lines keep their order',
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 2, max: 4 }), steps(4), (pcs, script) => {
          const adding = script.filter((step) => step.kind !== 'edit' && step.kind !== 'remove');
          const { notes, conflicts, appended } = play(pcs, adding, start);
          expect(conflicts).toBe(0);
          for (const mine of appended) {
            const places = mine.map((line) => (notes[0] ?? []).indexOf(line));
            expect(places).toEqual([...places].sort((a, b) => a - b));
          }
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it(
    'lines a note has several times are neither lost nor doubled',
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 2, max: 4 }), steps(4, true), (pcs, script) => {
          const { notes, untouched, conflicts, repeated } = play(pcs, script, start);
          for (const note of notes) expect(note).toEqual(notes[0]);
          const note = notes[0] ?? [];
          const count = (line: string): number => note.filter((each) => each === line).length;
          if (conflicts > 0) return;
          for (const line of untouched) expect([line, count(line)]).toEqual([line, 1]);
          for (const [line, typed] of repeated) {
            // Typed on two PCs at the same place it may be there once; never fewer than one PC typed.
            expect(count(line)).toBeGreaterThanOrEqual(Math.max(...typed));
            expect(count(line)).toBeLessThanOrEqual(typed.reduce((sum, each) => sum + each, 0));
          }
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );
});

describe('an outline several PCs type in: nested lines, repeated ones, moves', () => {
  const play = (pcs: number, script: readonly { pc: number; edits: readonly Edit[] }[]): void => {
    const typing = new Typing();
    let drive = [...START];
    let conflicts = 0;
    const sides = Array.from({ length: pcs }, () => ({ base: [...START], note: [...START] }));
    const sync = (index: number): void => {
      const side = sides[index];
      if (!side) return;
      const merged = mergeLines(side.base, side.note, drive, labels);
      conflicts += merged.conflicts;
      drive = side.note = side.base = merged.lines;
    };
    for (const { pc, edits: some } of script) {
      const side = sides[pc % pcs];
      if (!side) continue;
      for (const edit of some) side.note = typing.apply(side.note, edit, pc % pcs);
      sync((pc >> 2) % pcs);
    }
    for (let round = 0; round < 2; round++) for (let pc = 0; pc < pcs; pc++) sync(pc);
    for (const side of sides) expect(side.note).toEqual(sides[0]?.note);
    typing.check(sides[0]?.note ?? [], conflicts);
    if (script.every(({ edits: some }) => some.every((edit) => ADDING.includes(edit.kind))))
      expect(conflicts).toBe(0);
  };
  const ADDING: readonly string[] = ['append', 'item', 'child', 'repeat'];
  const script = (edit: fc.Arbitrary<Edit>) =>
    fc.array(
      fc.record({ pc: fc.nat({ max: 15 }), edits: fc.array(edit, { minLength: 1, maxLength: 3 }) }),
      { minLength: 2, maxLength: 12 },
    );

  for (const [name, edit] of [
    ['only adding', additions],
    ['any edit', edits],
  ] as const)
    it(
      `${name}: nothing lost or doubled, every nested line under its own parent`,
      () => {
        fc.assert(fc.property(fc.integer({ min: 2, max: 3 }), script(edit), play), {
          numRuns: RUNS,
        });
      },
      TIMEOUT,
    );
});
