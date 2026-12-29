import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countConflicts, findConflicts, resolveConflict } from './conflict.js';
import { diffLines } from './diff.js';
import { mergeLists, mergeFrontmatter } from './merge.js';
import { mergeText } from './text-merge.js';
import { splitLines } from '../format/lines.js';

const labels = { mine: 'WORK-PC', theirs: 'DAVIT-LAPTOP', when: '10 Nov 14:02' };

describe('diffLines (SYNC-01)', () => {
  it('finds the changed lines', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
    ]);
    expect(diffLines(['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(diffLines([], ['a'])).toEqual([{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
    expect(diffLines(['a', 'b', 'c', 'd'], ['b', 'c', 'e'])).toEqual([
      { aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 },
      { aStart: 3, aEnd: 4, bStart: 2, bEnd: 3 },
    ]);
  });

  it('turns any text into any other (random)', () => {
    const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const next = random(7);
    for (let run = 0; run < 300; run++) {
      const make = () =>
        Array.from(
          { length: Math.floor(next() * 12) },
          () => 'abcd'[Math.floor(next() * 4)] as string,
        );
      const a = make();
      const b = make();
      const out: string[] = [];
      let x = 0;
      for (const hunk of diffLines(a, b)) {
        out.push(...a.slice(x, hunk.aStart), ...b.slice(hunk.bStart, hunk.bEnd));
        x = hunk.aEnd;
      }
      out.push(...a.slice(x));
      expect(out).toEqual(b);
    }
  });
});

describe('mergeText (SYNC-01, D-161 Q5)', () => {
  const base = 'Kazbegi weekend\n\nLeave Friday after work.\n\nWhere to stay\n';

  it('takes the side that changed, byte for byte', () => {
    const mine = base.replace('Friday', 'Saturday');
    expect(mergeText(base, mine, base, labels)).toEqual({ text: mine, conflicts: 0 });
    expect(mergeText(base, base, mine, labels)).toEqual({ text: mine, conflicts: 0 });
  });

  it('combines changes to different lines', () => {
    const mine = base.replace('Kazbegi', 'Kazbegi trip');
    const theirs = base.replace('Where to stay', 'Where to stay: the guesthouse');
    expect(mergeText(base, mine, theirs, labels)).toEqual({
      text: 'Kazbegi trip weekend\n\nLeave Friday after work.\n\nWhere to stay: the guesthouse\n',
      conflicts: 0,
    });
  });

  it("keeps both versions of the same lines in a callout below this PC's", () => {
    const mine = base.replace('Leave Friday after work.', 'Leave Friday at six.');
    const theirs = base.replace('Leave Friday after work.', 'Leave Saturday morning instead.');
    const result = mergeText(base, mine, theirs, labels);
    expect(result.conflicts).toBe(1);
    expect(result.text).toBe(
      'Kazbegi weekend\n\nLeave Friday at six.\n' +
        "> [!conflict] Also changed on DAVIT-LAPTOP, 10 Nov 14:02 (the 1 line above is WORK-PC's)\n" +
        '> Leave Saturday morning instead.\n\nWhere to stay\n',
    );
    expect(countConflicts(result.text)).toBe(1);
  });

  it('resolves a conflict three ways', () => {
    const mine = base.replace('Leave Friday after work.', 'Leave Friday at six.');
    const theirs = base.replace('Leave Friday after work.', 'Leave Saturday morning instead.');
    const { text } = mergeText(base, mine, theirs, labels);
    expect(resolveConflict(text, 0, 'theirs')).toBe(theirs);
    expect(resolveConflict(text, 0, 'mine')).toBe(mine);
    expect(resolveConflict(text, 0, 'both')).toBe(
      base.replace(
        'Leave Friday after work.',
        'Leave Friday at six.\nLeave Saturday morning instead.',
      ),
    );
    expect(resolveConflict(text, 1, 'mine')).toBe(text);
  });

  it('records a delete against an edit', () => {
    const mine = base.replace('Leave Friday after work.\n', '');
    const theirs = base.replace('Leave Friday after work.', 'Leave Saturday.');
    const { text } = mergeText(base, mine, theirs, labels);
    const [block] = findConflicts(splitLines(text).map((line) => line.text));
    expect(block?.mineCount).toBe(0);
    expect(block?.lines).toEqual(['Leave Saturday.']);
    expect(resolveConflict(text, 0, 'theirs')).toBe(theirs);
    const other = mergeText(base, theirs, mine, labels).text;
    expect(other).toContain('> (deleted these lines)');
    expect(resolveConflict(other, 0, 'theirs')).toBe(mine);
  });

  it('never puts a callout inside a code block', () => {
    const code = 'Steps\n```bash\nnpm ci\nnpm test\n```\nDone\n';
    const mine = code.replace('npm test', 'npm run test:unit');
    const theirs = code.replace('npm test', 'npm run e2e');
    const { text, conflicts } = mergeText(code, mine, theirs, labels);
    expect(conflicts).toBe(1);
    expect(text).toBe(
      'Steps\n```bash\nnpm ci\nnpm run test:unit\n```\n' +
        "> [!conflict] Also changed on DAVIT-LAPTOP, 10 Nov 14:02 (WORK-PC's version is in the code block above)\n" +
        '> npm run e2e\nDone\n',
    );
    expect(resolveConflict(text, 0, 'theirs')).toBe(text);
    expect(resolveConflict(text, 0, 'mine')).toBe(mine);
  });

  it('keeps line endings and a BOM', () => {
    const crlf = '﻿a\r\nb\r\nc\r\n';
    const result = mergeText(crlf, crlf.replace('a', 'A'), crlf.replace('c', 'C'), labels);
    expect(result.text).toBe('﻿A\r\nb\r\nC\r\n');
  });

  it('two people adding lines at one place keep both, no callout, what is on Drive first (Davit, 11 and 23 Dec 2026)', () => {
    const base = 'Trip\n- Leave at 9\n';
    const alex = 'Trip\n- Leave at 9\n- Bring snacks\n';
    const sam = 'Trip\n- Leave at 9\n- Book the hut\n';
    const one = mergeText(base, alex, sam, labels);
    const other = mergeText(base, sam, alex, labels);
    expect(one).toEqual({
      text: 'Trip\n- Leave at 9\n- Book the hut\n- Bring snacks\n',
      conflicts: 0,
    });
    expect(other).toEqual({
      text: 'Trip\n- Leave at 9\n- Bring snacks\n- Book the hut\n',
      conflicts: 0,
    });
  });

  it('the same lines added on both sides are kept once; lines one side added twice are never merged into one', () => {
    expect(mergeText('a\n', 'a\nx\n', 'a\nx\n', labels)).toEqual({ text: 'a\nx\n', conflicts: 0 });
    // The S3 merge review's 2: Alex moved "- call Bob" under Friday; Sam kept it under Today and
    // added another under Friday. Both of Sam's stay (a callout), never one.
    const base = '## Today\n- call Bob\n- pay rent\n## Friday\n';
    const alex = '## Today\n- pay rent\n## Friday\n- call Bob\n';
    const sam = '## Today\n- call Bob\n- pay rent\n## Friday\n- call Bob\n- book hut\n';
    const merged = mergeText(base, alex, sam, labels);
    const calls = merged.text
      .split('\n')
      .filter((line) => line.replace(/^> ?/, '') === '- call Bob');
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('a new paragraph from each at the end of a note: both kept, no callout (blank lines shared)', () => {
    const base = '# Trip\n\nIntro.\n';
    const alex = '# Trip\n\nIntro.\n\nAlex para.\n';
    const sam = '# Trip\n\nIntro.\n\nSam para.\n';
    const one = mergeText(base, alex, sam, labels);
    expect(one).toEqual({ text: '# Trip\n\nIntro.\n\nSam para.\n\nAlex para.\n', conflicts: 0 });
    expect(mergeText(base, sam, alex, labels)).toEqual({
      text: '# Trip\n\nIntro.\n\nAlex para.\n\nSam para.\n',
      conflicts: 0,
    });
  });

  it('additions that repeat the base’s line beside them are kept whole, also when merged on; a code fence keeps the callout', () => {
    // The S3 merge review's 1: Sam's block holds the base's next line. What Sam's PC then gets
    // (its base is what it uploaded) is the same text: nothing doubles.
    const base = 'Intro\n- item\nend\n';
    const merged = mergeText(
      base,
      'Intro\np\n- item\nend\n',
      'Intro\nm\n- item\n- item\nend\n',
      labels,
    );
    expect(merged).toEqual({ text: 'Intro\nm\n- item\np\n- item\nend\n', conflicts: 0 });
    const sam = 'Intro\nm\n- item\n- item\nend\n';
    expect(mergeText(sam, sam.replace('end', 'end\nlater'), merged.text, labels).text).toBe(
      merged.text.replace('end', 'end\nlater'),
    );
    // 6: a fence in one block: no reordering of lines into or out of code.
    const fenced = mergeText('text\n', 'text\n```\ncode\n```\n', 'text\nmore\n', labels);
    expect(fenced.conflicts).toBe(1);
  });

  it('the same line changed differently on both sides still gets its callout', () => {
    const result = mergeText('Leave at 9.\n', 'Leave at 8.\n', 'Leave at 10.\n', labels);
    expect(result.conflicts).toBe(1);
    expect(result.text).toContain('> Leave at 10.');
  });

  it('a first meeting keeps what both have once', () => {
    const result = mergeText(null, 'a\nb\nc\n', 'a\nx\nc\n', labels);
    expect(result.conflicts).toBe(1);
    expect(result.text.startsWith('a\nb\n> [!conflict]')).toBe(true);
    expect(result.text.endsWith('> x\nc\n')).toBe(true);
  });
});

describe('mergeFrontmatter (SYNC-01)', () => {
  const lines = (text: string) => splitLines(text);
  it('merges key by key', () => {
    const base = lines('---\nflint: 1\nid: n4d8\nmode: note\n---\n');
    const mine = lines('---\nflint: 1\nid: n4d8\nmode: note\ntags: [a]\n---\n');
    const theirs = lines('---\nflint: 1\nid: n4d8\nmode: tasks\n---\n');
    expect(mergeFrontmatter(base, mine, theirs).map((line) => line.text)).toEqual([
      '---',
      'flint: 1',
      'id: n4d8',
      'mode: tasks',
      'tags: [a]',
      '---',
    ]);
  });
});

const context = (touched: Record<string, [number, number]> = {}) => ({
  mineDevice: 'WORK-PC',
  theirsDevice: () => 'DAVIT-LAPTOP',
  when: () => '10 Nov 14:02',
  touched: (side: 'mine' | 'theirs', key: string) => {
    const pair = touched[key];
    return pair ? pair[side === 'mine' ? 0 : 1] : null;
  },
  isTaken: () => false,
  random: (() => {
    let seed = 1;
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  })(),
});

const head = (id: string) => `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n`;

describe('mergeLists, task lists by ID (SYNC-01, D-161 Q2, Q4)', () => {
  const base =
    head('l1') +
    '- [ ] Oat milk [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n- [ ] Light bulbs [id:: cccccc]\n';

  const one = (b: string | null, m: string | null, t: string | null, touched = {}) =>
    mergeLists([{ listId: 'l1', base: b, mine: m, theirs: t }], context(touched));

  it('combines edits to different tasks and keeps untouched lines', () => {
    const mine = base.replace('Oat milk', 'Oat milk, eggs');
    const theirs = base.replace('[priority:: medium]', '[priority:: high]');
    const result = one(base, mine, theirs);
    expect(result.texts.get('l1')).toBe(
      head('l1') +
        '- [ ] Oat milk, eggs [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: high] [id:: bbbbbb]\n- [ ] Light bulbs [id:: cccccc]\n',
    );
  });

  it("adds the other side's new task after the task it follows there", () => {
    const theirs = base.replace(
      '- [ ] Light bulbs',
      '- [ ] Return the parcel [id:: dddddd]\n- [ ] Light bulbs',
    );
    const mine = base + '- [ ] Birthday present [id:: eeeeee]\n';
    expect(one(base, mine, theirs).texts.get('l1')).toBe(
      head('l1') +
        '- [ ] Oat milk [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n- [ ] Return the parcel [id:: dddddd]\n- [ ] Light bulbs [id:: cccccc]\n- [ ] Birthday present [id:: eeeeee]\n',
    );
  });

  it('done wins when both changed the task', () => {
    const mine = base
      .replace('- [ ] Oat milk', '- [x] Oat milk')
      .replace('[id:: aaaaaa]', '[completion:: 2026-11-10T10:00] [id:: aaaaaa]');
    const theirs = base.replace('Oat milk', 'Oat milk (2 l)');
    const text = one(base, mine, theirs, { aaaaaa: [1, 2] }).texts.get('l1') ?? '';
    expect(text).toContain('- [x] Oat milk (2 l) [completion:: 2026-11-10T10:00] [id:: aaaaaa]');
  });

  it('a value changed on both: the later change wins', () => {
    const mine = base.replace('[priority:: medium]', '[priority:: low]');
    const theirs = base.replace('[priority:: medium]', '[priority:: high]');
    expect(one(base, mine, theirs, { bbbbbb: [5, 9] }).texts.get('l1')).toContain(
      'Dry cleaning [priority:: high]',
    );
    expect(one(base, mine, theirs, { bbbbbb: [9, 5] }).texts.get('l1')).toContain(
      'Dry cleaning [priority:: low]',
    );
  });

  it('a title changed on both keeps the other in the body', () => {
    const mine = base.replace('Light bulbs', 'Light bulbs E27');
    const theirs = base.replace('Light bulbs', 'Light bulbs, warm');
    const text = one(base, mine, theirs, { cccccc: [1, 2] }).texts.get('l1') ?? '';
    expect(text).toContain(
      '- [ ] Light bulbs, warm [id:: cccccc]\n    Other version (WORK-PC): Light bulbs E27\n',
    );
  });

  it('edited beats deleted; deleted and untouched goes to Trash', () => {
    const mine = base
      .replace('- [ ] Oat milk [id:: aaaaaa]\n', '')
      .replace('Light bulbs', 'Light bulbs E27');
    const theirs = base
      .replace('Oat milk', 'Oat milk, eggs')
      .replace('- [ ] Light bulbs [id:: cccccc]\n', '');
    const result = one(base, mine, theirs);
    expect(result.texts.get('l1')).toBe(
      head('l1') +
        '- [ ] Oat milk, eggs [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n- [ ] Light bulbs E27 [id:: cccccc]\n',
    );
    const other = one(base, base, theirs.replace('Oat milk, eggs', 'Oat milk'));
    expect(other.trashed.map((entry) => entry.node.key)).toEqual(['cccccc']);
    expect(other.texts.get('l1')).not.toContain('Light bulbs');
  });

  it('the later move wins; one side moving it moves it', () => {
    const theirs =
      head('l1') +
      '- [ ] Light bulbs [id:: cccccc]\n- [ ] Oat milk [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n';
    const mine = base.replace('Oat milk', 'Oat milk, eggs');
    expect(one(base, mine, theirs).texts.get('l1')).toBe(
      head('l1') +
        '- [ ] Light bulbs [id:: cccccc]\n- [ ] Oat milk, eggs [id:: aaaaaa]\n- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n',
    );
  });

  it('a task moved to another list on one PC and edited on the other moves with the edit', () => {
    const other = head('l2') + '- [ ] Watch Dune [id:: ffffff]\n';
    const mineL1 = base.replace('- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n', '');
    const mineL2 = other + '- [ ] Dry cleaning [priority:: medium] [id:: bbbbbb]\n';
    const theirsL1 = base.replace('[priority:: medium]', '[priority:: high]');
    const result = mergeLists(
      [
        { listId: 'l1', base, mine: mineL1, theirs: theirsL1 },
        { listId: 'l2', base: other, mine: mineL2, theirs: other },
      ],
      context(),
    );
    expect(result.texts.get('l1')).not.toContain('Dry cleaning');
    expect(result.texts.get('l2')).toBe(
      other + '- [ ] Dry cleaning [priority:: high] [id:: bbbbbb]\n',
    );
  });

  it('a first meeting: Inbox merges, the same task once, a colliding ID re-IDed (Q2)', () => {
    const mine =
      head('inbox') + '- [ ] Call the bank [id:: aaaaaa]\n- [ ] Same on both [id:: zzzzzz]\n';
    const theirs =
      head('inbox') + '- [ ] Buy stamps [id:: aaaaaa]\n- [ ] Same on both [id:: zzzzzz]\n';
    const result = mergeLists([{ listId: 'inbox', base: null, mine, theirs }], context());
    const text = result.texts.get('inbox') ?? '';
    expect(text.match(/Same on both/g)).toHaveLength(1);
    expect(text).toContain('- [ ] Call the bank [id:: aaaaaa]');
    const incoming = result.reIded.get('aaaaaa');
    expect(incoming).toMatch(/^[a-z0-9]{4,6}$/);
    expect(text).toContain(`- [ ] Buy stamps [id:: ${incoming}]`);
  });

  it('merges subtasks by ID and bodies as text', () => {
    const b =
      head('l1') + '- [ ] Trip [id:: aaaaaa]\n    Pack light.\n    - [ ] Boots [id:: bbbbbb]\n';
    const mine = b.replace('Pack light.', 'Pack light. Bring a jacket.');
    const theirs = b + '    - [ ] Map [id:: cccccc]\n';
    expect(one(b, mine, theirs).texts.get('l1')).toBe(
      head('l1') +
        '- [ ] Trip [id:: aaaaaa]\n    Pack light. Bring a jacket.\n    - [ ] Boots [id:: bbbbbb]\n    - [ ] Map [id:: cccccc]\n',
    );
  });

  it('notes merge as text and keep the frontmatter', () => {
    const note = '---\nflint: 1\nid: n1\nmode: note\n---\n# Trip\n\nLeave Friday.\n';
    const result = mergeLists(
      [
        {
          listId: 'n1',
          base: note,
          mine: note.replace('# Trip', '# Kazbegi trip'),
          theirs: note.replace('Friday', 'Saturday'),
        },
      ],
      context(),
    );
    expect(result.texts.get('n1')).toBe(
      '---\nflint: 1\nid: n1\nmode: note\n---\n# Kazbegi trip\n\nLeave Saturday.\n',
    );
  });
});

describe('a task in two lists here for a moment (a sync stopped, one list locked)', () => {
  it('edited in one, on its way to the other, which is the same on both sides: the edit is kept', () => {
    const list = (id: string, ...lines: string[]): string =>
      `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${lines.map((line) => `${line}\n`).join('')}`;
    const task = '- [ ] Report [id:: rep01]';
    const edited = '- [ ] Report due Friday [id:: rep01]';
    const { texts } = mergeLists(
      [
        { listId: 'a', base: list('a', task), mine: list('a', edited), theirs: list('a') },
        { listId: 'b', base: list('b', task), mine: list('b', task), theirs: list('b', task) },
      ],
      context(),
    );
    expect([texts.get('a'), texts.get('b')]).toEqual([list('a'), list('b', edited)]);
  });
});

describe('a callout naming the person (SPACE-02, docs/04 §9)', () => {
  it('reads “by Nino on NINO-PC”; one without a person still reads, its person null', () => {
    const lines = [
      'Leave at 9.',
      "> [!conflict] Also changed by Nino on NINO-PC, 10 Mar 9:52 (the 1 line above is ALEX-PC's)",
      '> Leave at 10.',
      'Bring snacks.',
      "> [!conflict] Also changed on WORK-PC, 10 Mar 9:53 (the 1 line above is ALEX-PC's)",
      '> Bring water.',
    ];
    const [named, plain] = findConflicts(lines);
    expect(named).toMatchObject({
      person: 'Nino',
      theirs: 'NINO-PC',
      when: '10 Mar 9:52',
      mineCount: 1,
    });
    expect(plain).toMatchObject({ person: null, theirs: 'WORK-PC', mineCount: 1 });
    expect(resolveConflict(lines.join('\n'), 0, 'theirs')).toContain('Leave at 10.');
  });
});

describe('the Completed heading of a list (SYNC-01, D-202)', () => {
  const open = (word: string): string => `- [ ] ${word} [id:: ${word}01]`;
  const done = (word: string): string => `- [x] ${word} [completion:: 2026-03-10] [id:: ${word}01]`;
  const heading = '## Completed';
  const list = (lines: readonly string[]): string =>
    `---\nflint: 1\nid: aaaa\nmode: tasks\n---\n${lines.map((line) => `${line}\n`).join('')}`;
  type Lines = readonly string[];
  // What both had, one PC's, the other's, and both together.
  const cases: [string, Lines, Lines, Lines, Lines][] = [
    [
      'the only task completed there, one added above it here',
      [open('milk')],
      [heading, done('milk')],
      [open('call'), open('milk')],
      [open('call'), heading, done('milk')],
    ],
    [
      'the only task completed there, one added at the end here',
      [open('milk')],
      [heading, done('milk')],
      [open('milk'), open('call')],
      [open('call'), heading, done('milk')],
    ],
    [
      'several added, in their order, after what is open',
      [open('eggs'), open('milk')],
      [open('eggs'), heading, done('milk')],
      [open('eggs'), open('call'), open('milk'), open('mail')],
      [open('eggs'), open('call'), open('mail'), heading, done('milk')],
    ],
    [
      'a heading that was there',
      [open('milk'), heading, done('eggs')],
      [heading, done('milk'), done('eggs')],
      [open('milk'), open('call'), heading, done('eggs')],
      [open('call'), heading, done('milk'), done('eggs')],
    ],
    [
      'a blank line above the heading stays there',
      [open('eggs'), open('milk')],
      [open('eggs'), '', heading, done('milk')],
      [open('eggs'), open('milk'), open('call')],
      [open('eggs'), open('call'), '', heading, done('milk')],
    ],
    [
      'completed there, moved up here',
      [open('eggs'), open('milk')],
      [open('eggs'), heading, done('milk')],
      [open('milk'), open('eggs')],
      [open('eggs'), heading, done('milk')],
    ],
    // A capture goes to the top, and stays there: the one under the task completed didn't move.
    [
      'the top task completed there, one added at the top here',
      [open('milk'), open('plants')],
      [open('plants'), heading, done('milk')],
      [open('call'), open('milk'), open('plants')],
      [open('call'), open('plants'), heading, done('milk')],
    ],
    [
      'so too with a heading that was there',
      [open('milk'), open('plants'), heading, done('eggs')],
      [open('plants'), heading, done('milk'), done('eggs')],
      [open('call'), open('milk'), open('plants'), heading, done('eggs')],
      [open('call'), open('plants'), heading, done('milk'), done('eggs')],
    ],
    [
      'one added right under the task completed',
      [open('milk'), open('plants')],
      [open('plants'), heading, done('milk')],
      [open('milk'), open('call'), open('plants')],
      [open('call'), open('plants'), heading, done('milk')],
    ],
    [
      'both completed one, one added between',
      [open('milk'), open('plants'), open('eggs')],
      [open('plants'), open('eggs'), heading, done('milk')],
      [open('milk'), open('plants'), open('call'), heading, done('eggs')],
      [open('plants'), open('call'), heading, done('milk'), done('eggs')],
    ],
    [
      'opened again there, one added here',
      [heading, done('milk'), done('eggs')],
      [open('milk'), heading, done('eggs')],
      [open('call'), heading, done('milk'), done('eggs')],
      [open('call'), open('milk'), heading, done('eggs')],
    ],
    [
      'an open task someone put under it stays there',
      [heading, open('milk'), done('eggs')],
      [open('call'), heading, open('milk'), done('eggs')],
      [heading, open('milk'), done('eggs'), done('mail')],
      [open('call'), heading, open('milk'), done('eggs'), done('mail')],
    ],
  ];
  it.each(cases)('%s', (_what, base, there, here, wanted) => {
    for (const [mine, theirs] of [
      [here, there],
      [there, here],
    ] as const) {
      const { texts } = mergeLists(
        [{ listId: 'aaaa', base: list(base), mine: list(mine), theirs: list(theirs) }],
        {
          mineDevice: 'A',
          theirsDevice: () => 'B',
          when: () => '10 Mar 09:00',
          touched: () => null,
          isTaken: () => false,
        },
      );
      const lines = (texts.get('aaaa') ?? '').split('\n').slice(5, -1);
      // (Of two added at one place, either may come first.)
      const at = lines.indexOf(heading);
      const sorted = (all: Lines): string[] => {
        const cut = all.indexOf(heading);
        return [...all.slice(0, cut)].sort().concat(heading, [...all.slice(cut + 1)].sort());
      };
      expect(at).toBeGreaterThanOrEqual(0);
      if (/^(opened again|both completed)/.test(_what))
        expect(sorted(lines)).toEqual(sorted(wanted));
      else expect(lines).toEqual(wanted);
    }
  });

  it('a task moved to another list and completed there: it moves, with its subtask, completed', () => {
    const sub = '    - [ ] oat [id:: oat01]';
    const other = (lines: readonly string[]): string => list(lines).replace('id: aaaa', 'id: bbbb');
    const milk = { base: [open('milk'), sub], done: [heading, done('milk'), sub] };
    for (const moverIsMine of [true, false])
      for (const later of ['mine', 'theirs'] as const) {
        const sides = [
          { aaaa: list([]), bbbb: other([open('eggs'), open('milk'), sub]) },
          { aaaa: list(milk.done), bbbb: other([open('eggs')]) },
        ];
        const [mine, theirs] = moverIsMine ? sides : [...sides].reverse();
        const { texts } = mergeLists(
          (['aaaa', 'bbbb'] as const).map((listId) => ({
            listId,
            base: listId === 'aaaa' ? list(milk.base) : other([open('eggs')]),
            mine: mine?.[listId] ?? null,
            theirs: theirs?.[listId] ?? null,
          })),
          {
            mineDevice: 'A',
            theirsDevice: () => 'B',
            when: () => '10 Mar 09:00',
            touched: (side) => (side === later ? 2 : 1),
            isTaken: () => false,
          },
        );
        expect(texts.get('aaaa')).not.toContain('milk');
        expect(texts.get('aaaa')).not.toContain('oat');
        expect(texts.get('bbbb')).toContain(`${done('milk')}\n${sub}`);
      }
  });

  it('whatever two PCs complete, open again, add and move: each task is on its side of it', () => {
    interface Task {
      readonly word: string;
      readonly done: boolean;
    }
    const act = fc.record({
      kind: fc.nat({ max: 4 }),
      at: fc.nat({ max: 20 }),
      to: fc.nat({ max: 20 }),
    });
    type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;
    const written = (tasks: readonly Task[]): string => {
      const under = tasks.filter(({ done: ticked }) => ticked);
      return list([
        ...tasks.filter(({ done: ticked }) => !ticked).map(({ word }) => open(word)),
        ...(under.length > 0 ? [heading, ...under.map(({ word }) => done(word))] : []),
      ]);
    };
    /** As Flint does it: a task ticked goes first under the heading, one opened again last above it. */
    const play = (start: readonly Task[], acts: readonly Act[], who: string): Task[] => {
      let above = start.filter(({ done: ticked }) => !ticked);
      let under = start.filter(({ done: ticked }) => ticked);
      acts.forEach(({ kind, at, to }, n) => {
        const one = above[at % Math.max(1, above.length)];
        const ticked = under[at % Math.max(1, under.length)];
        if (kind === 0) above = [{ word: `${who}${n}`, done: false }, ...above];
        else if (kind === 1 && one) {
          above = above.filter((task) => task !== one);
          under = [{ ...one, done: true }, ...under];
        } else if (kind === 2 && ticked) {
          under = under.filter((task) => task !== ticked);
          above = [...above, { ...ticked, done: false }];
        } else if (kind === 3 && one) {
          above = above.filter((task) => task !== one);
          above.splice(to % (above.length + 1), 0, one);
        } else if (kind === 4) above = [...above, { word: `${who}${n}`, done: false }];
      });
      return [...above, ...under];
    };
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { maxLength: 6 }),
        fc.array(act, { maxLength: 5 }),
        fc.array(act, { maxLength: 5 }),
        (start, here, there) => {
          const base = start.map((ticked, n): Task => ({ word: `s${n}`, done: ticked }));
          const [a, b] = [play(base, here, 'a'), play(base, there, 'b')];
          for (const [mine, theirs] of [
            [a, b],
            [b, a],
          ] as const) {
            const { texts } = mergeLists(
              [
                {
                  listId: 'aaaa',
                  base: written(base),
                  mine: written(mine),
                  theirs: written(theirs),
                },
              ],
              {
                mineDevice: 'A',
                theirsDevice: () => 'B',
                when: () => '10 Mar 09:00',
                touched: () => null,
                isTaken: () => false,
              },
            );
            const lines = (texts.get('aaaa') ?? '').split('\n').slice(5, -1);
            const at = lines.indexOf(heading) < 0 ? lines.length : lines.indexOf(heading);
            expect(lines.slice(0, at).filter((line) => line.startsWith('- [x]'))).toEqual([]);
            expect(lines.slice(at).filter((line) => line.startsWith('- [ ]'))).toEqual([]);
            const words = [...new Set([...mine, ...theirs].map(({ word }) => word))];
            for (const word of words)
              expect([word, lines.filter((line) => line.includes(` ${word} [`)).length]).toEqual([
                word,
                1,
              ]);
          }
        },
      ),
      { numRuns: Number(process.env['FLINT_FUZZ_RUNS'] ?? 1000) },
    );
  }, 60_000);
});

describe('a task the base lacks, compared with the copy last synced (D-208, D-211)', () => {
  const list = (line: string): string => `---\nflint: 1\nid: l1\nmode: tasks\n---\n${line}\n`;
  const merged = (synced: string, theirs: string, syncedUnseen: boolean, known?: string) =>
    mergeLists(
      [
        {
          listId: 'l1',
          base: list(''),
          mine: list(synced),
          theirs: list(theirs),
          synced: list(synced),
          ...(known !== undefined && { known: list(known) }),
        },
      ],
      { ...context(), syncedUnseen },
    ).texts.get('l1') ?? '';
  const report = '- [ ] Call Ana before Bo [id:: rep1]';
  const done = '- [x] Call Ana before Bo [completion:: 2026-03-10] [id:: rep1]';
  const cases: [string, string, string][] = [
    ['another title', report, '- [ ] Call Mia [id:: rep1]'],
    ['the same words in another order', report, '- [ ] Call Bo before Ana [id:: rep1]'],
    ['open there, ticked in that copy', done, report],
  ];
  it.each(cases)('%s: both stay in a space, one in your own lists', (_name, synced, theirs) => {
    const title = (line: string): string => line.replace(/ \[.*$/, '');
    // Not taken for this side's own change either, when that copy is the one known too.
    for (const known of [undefined, synced]) {
      const both = merged(synced, theirs, true, known);
      expect(both).toContain(title(synced));
      expect(both).toContain(title(theirs));
    }
    expect(merged(synced, theirs, false)).toBe(list(theirs));
  });

  it('with more words, or ticked: one task, as changed there', () => {
    for (const theirs of ['- [ ] Call Ana today before Bo [id:: rep1]', done])
      expect(merged(report, theirs, true)).toBe(list(theirs));
  });
});
