/**
 * D-190 Q9, the review of 22 Dec 2026: two members' writes landing at the same moment, merged with
 * the real space merge. Something happened half a minute before each race, so the writes' common
 * start is older than what they both had read: nothing may double, come back or be called a conflict.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeSpaceStore } from './fake-store.js';
import { readSpaceArchive, writeSpaceArchive } from './space-archive.js';
import { spaceMerge3 } from './space-merge.js';
import { SpaceStoreError, type SpaceStore } from './store.js';
import { readPendingWrite, writeSafely, type PendingWrite } from './write-safely.js';
import type { ZipCodec } from './zip.js';

const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) => new Uint8Array(inflateRawSync(data, { maxOutputLength: size })),
};
const context = (device: string) => ({
  mineDevice: device,
  theirsDevice: () => 'another',
  when: () => '10 Mar 09:00',
  touched: () => null,
  isTaken: () => false,
});
const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 1500);

type Lists = Record<string, string>;
const head = (id: string, mode: string): string => `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const tasks = (...lines: string[]): string =>
  head('l1', 'tasks') + lines.map((line) => `${line}\n`).join('');
const note = (...lines: string[]): string => `${head('n1', 'note')}${lines.join('\n')}\n`;
const task = (id: string, title = id, done = false): string =>
  `- [${done ? 'x' : ' '}] ${title} [id:: ${id}]`;

const SPACE_JSON = `{"flint":1,"id":"s-home1","name":"Home"}`;
const pack = (lists: Lists): Uint8Array =>
  writeSpaceArchive(
    { lists: new Map(Object.entries(lists)), meta: new Map([['space.json', SPACE_JSON]]) },
    codec,
  );
const unpack = (bytes: Uint8Array | undefined): Lists =>
  Object.fromEntries(readSpaceArchive(bytes ?? new Uint8Array(), codec).lists);

/** `before` → `recent` 30 s before the race; then Alex writes over Sam's write of that moment. */
async function raced(before: Lists, recent: Lists, alex: Lists, sam: Lists): Promise<Lists> {
  const cloud = new FakeSpaceStore();
  const store = cloud.as('alex@example.com');
  const { id } = await store.create('Home.flintspace', 'x/y', pack(before));
  cloud.clock += 60 * 60 * 1000;
  cloud.writeNow(id, pack(recent));
  cloud.clock += 30_000;
  cloud.beforeWrite = () => {
    cloud.beforeWrite = null;
    cloud.writeNow(id, pack(sam));
  };
  await writeSafely(store, id, pack(recent), pack(alex), spaceMerge3(codec, context('ALEX-PC')));
  return unpack(cloud.content(id));
}

const list = (...lines: string[]): Lists => ({ Home: tasks(...lines) });
const page = (...lines: string[]): Lists => ({ Plan: note(...lines) });
const [eggs, milk, tea] = [task('eggs1'), task('milk1'), task('tea01')];

describe('a race right after another change', () => {
  const cases: [string, Lists, Lists, Lists, Lists, Lists][] = [
    [
      'a task just added is retitled',
      list(eggs),
      list(eggs, milk),
      list(eggs, task('milk1', 'oat milk')),
      list(eggs, milk, tea),
      list(eggs, task('milk1', 'oat milk'), tea),
    ],
    [
      'a task just added is ticked',
      list(eggs),
      list(eggs, milk),
      list(eggs, task('milk1', 'milk1', true)),
      list(eggs, milk, tea),
      list(eggs, task('milk1', 'milk1', true), tea),
    ],
    [
      'a task just added is deleted',
      list(eggs),
      list(eggs, milk),
      list(eggs),
      list(eggs, milk, tea),
      list(eggs, tea),
    ],
    [
      'a task just ticked is unticked',
      list(eggs, milk),
      list(eggs, task('milk1', 'milk1', true)),
      list(eggs, milk),
      list(eggs, task('milk1', 'milk1', true), tea),
      list(eggs, milk, tea),
    ],
    [
      'a task just moved is moved back',
      list(eggs, milk, tea),
      list(milk, eggs, tea),
      list(eggs, milk, tea),
      list(milk, eggs, tea, task('jam01')),
      list(eggs, milk, tea, task('jam01')),
    ],
    [
      'a list just added is deleted',
      list(eggs),
      { ...list(eggs), ...page('One') },
      list(eggs),
      { ...list(eggs, tea), ...page('One') },
      list(eggs, tea),
    ],
    [
      'a list just renamed, renamed again by the other',
      { A: tasks(eggs) },
      { B: tasks(eggs) },
      { B: tasks(eggs, tea) },
      { C: tasks(eggs) },
      { C: tasks(eggs, tea) },
    ],
    [
      'a note’s line just typed, the next one typed',
      page('One', '', 'End'),
      page('One', 'Two', '', 'End'),
      page('One', 'Two', 'Three', '', 'End'),
      page('One', 'Two', '', 'End', 'More'),
      page('One', 'Two', 'Three', '', 'End', 'More'),
    ],
    [
      'a note’s line just changed, changed again',
      page('One', '', 'End'),
      page('Uno', '', 'End'),
      page('Unos', '', 'End'),
      page('Uno', '', 'End', 'More'),
      page('Unos', '', 'End', 'More'),
    ],
    [
      'a note’s line just added, deleted',
      page('One', '', 'End'),
      page('One', 'Two', '', 'End'),
      page('One', '', 'End'),
      page('One', 'Two', '', 'End', 'More'),
      page('One', '', 'End', 'More'),
    ],
    [
      'a task just added, retitled by the other',
      list(eggs),
      list(eggs, milk),
      list(eggs, milk, tea),
      list(eggs, task('milk1', 'oat milk')),
      list(eggs, task('milk1', 'oat milk'), tea),
    ],
  ];
  // Changes a comparison of lines alone wouldn't see: Sam only adds a line elsewhere, or a task.
  const base = page('One', '    code', '- item', '> said', 'Two', 'Three', '', 'End');
  const more = page('One', '    code', '- item', '> said', 'Two', 'Three', '', 'End', 'More');
  const formats: [string, string[]][] = [
    ['a line of code indented more', ['One', '        code', '- item', '> said', 'Two', 'Three']],
    ['a list item indented', ['One', '    code', '  - item', '> said', 'Two', 'Three']],
    ['a line of code no longer indented', ['One', 'code', '- item', '> said', 'Two', 'Three']],
    ['a quote removed', ['One', '    code', '- item', 'said', 'Two', 'Three']],
    ['two lines swapped', ['One', '    code', '- item', '> said', 'Three', 'Two']],
  ];
  for (const [name, lines] of formats) {
    cases.push([
      `${name}, a line added by the other`,
      base,
      base,
      page(...lines, '', 'End'),
      more,
      page(...lines, '', 'End', 'More'),
    ]);
    cases.push([
      `${name}, a task added by the other`,
      { ...base, ...list(eggs) },
      { ...base, ...list(eggs) },
      { ...page(...lines, '', 'End'), ...list(eggs) },
      { ...base, ...list(eggs, milk) },
      { ...page(...lines, '', 'End'), ...list(eggs, milk) },
    ]);
  }
  for (const [name, before, recent, alex, sam, expected] of cases)
    it(name, async () => {
      expect(await raced(before, recent, alex, sam)).toEqual(expected);
    });

  it('Sam wrote without having seen the change before: it isn’t taken for deleted', async () => {
    const result = await raced(
      list(eggs),
      list(eggs, milk),
      list(eggs, milk, tea),
      list(eggs, task('jam01')),
    );
    for (const id of ['eggs1', 'milk1', 'tea01', 'jam01']) expect(result['Home']).toContain(id);
  });
});

describe('a round that stopped, with the real merge', () => {
  /** Alex's upload lands (over Sam's of that moment, if any), and his check never runs. */
  async function stopped(sam: Lists | null, after: Lists | null, sent = list(eggs, milk)) {
    const cloud = new FakeSpaceStore();
    const store = cloud.as('alex@example.com');
    const start = pack(list(eggs));
    const { id } = await store.create('Home.flintspace', 'x/y', start);
    cloud.clock += 60 * 60 * 1000;
    let pending: PendingWrite | null = null;
    const journal = {
      read: () => Promise.resolve(readPendingWrite(pending)),
      write: (value: PendingWrite | null) => {
        pending = value;
        return Promise.resolve();
      },
    };
    if (sam)
      cloud.beforeWrite = () => {
        cloud.beforeWrite = null;
        cloud.writeNow(id, pack(sam));
      };
    const cut = {
      ...store,
      conditionalWrites: false,
      revisions: () => Promise.reject(new SpaceStoreError('offline')),
    };
    const merge = spaceMerge3(codec, context('ALEX-PC'));
    await writeSafely(cut, id, start, pack(sent), merge, { journal }).catch(() => undefined);
    if (after) cloud.writeNow(id, pack(after));
    // The next round starts from the base saved before; meanwhile Alex retitled his new task.
    const next = async (mine: Lists): Promise<Lists> => {
      await writeSafely(store, id, start, pack(mine), merge, {
        journal,
        sent: { content: pack(sent), landed: () => Promise.resolve() },
      });
      expect(pending).toBeNull();
      return unpack(cloud.content(id));
    };
    return { cloud, next };
  }
  const oat = task('milk1', 'oat milk');

  it('a task that went up and was retitled since stays one task', async () => {
    const { next } = await stopped(null, null);
    expect(await next(list(eggs, oat))).toEqual(list(eggs, oat));
  });

  it('what it replaced comes back, and a later change here wins over it', async () => {
    const { next } = await stopped(list(eggs, tea), null);
    expect(await next(list(task('eggs1', 'eggs1', true), oat))).toEqual(
      list(task('eggs1', 'eggs1', true), tea, oat),
    );
  });

  it('its own write replaced in turn, before anyone looked: still there', async () => {
    const { next } = await stopped(null, list(eggs, tea));
    const result = await next(list(eggs));
    for (const id of ['eggs1', 'milk1', 'tea01']) expect(result['Home']).toContain(id);
  });
  it('a list its write replaced, back as an old copy here: a tick in it stays', async () => {
    const back = { ...list(eggs, tea), Work: head('w1', 'tasks') + `${milk}\n` };
    const ticked = {
      ...list(eggs),
      Work: `${head('w1', 'tasks')}${task('milk1', 'milk1', true)}\n`,
    };
    const { next } = await stopped(ticked, null, list(eggs, tea));
    expect((await next(back))['Work']).toContain('[x] milk1');
  });

  it('a task its write replaced, put back since and retitled: there once', async () => {
    const green = task('tea01', 'green tea');
    const { next } = await stopped(list(eggs, tea), list(eggs, milk, green));
    expect(await next(list(eggs, milk))).toEqual(list(eggs, milk, green));
  });

  it('the revision all started from no longer stored: merged against what is known', async () => {
    const cloud = new FakeSpaceStore();
    const store = cloud.as('alex@example.com');
    const { id } = await store.create('Home.flintspace', 'x/y', pack(list(eggs)));
    cloud.writeNow(id, pack(list(eggs, milk)));
    const oldest = (await store.revisions(id))[0]?.revision;
    const trimmed = {
      ...store,
      conditionalWrites: false,
      readRevision: (file: string, revision: string) =>
        revision === oldest
          ? Promise.reject(new SpaceStoreError('gone'))
          : store.readRevision(file, revision),
    };
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, pack(list(eggs, milk, tea)));
    };
    const merge = spaceMerge3(codec, context('ALEX-PC'));
    const jam = task('jam01');
    await writeSafely(trimmed, id, pack(list(eggs, milk)), pack(list(eggs, milk, jam)), merge);
    const result = unpack(cloud.content(id))['Home'] ?? '';
    for (const word of ['eggs1', 'milk1', 'tea01', 'jam01']) expect(result).toContain(word);
  });
});

describe('fuzzed with the real merge', () => {
  it('members at the same moment: no task or line lost, none doubled', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(
          fc.array(fc.constantFrom('task', 'line', 'end', 'retitle'), {
            minLength: 1,
            maxLength: 2,
          }),
          {
            minLength: 2,
            maxLength: 4,
          },
        ),
        async (s, plans) => {
          const cloud = new FakeSpaceStore();
          const real = cloud.as('alex@example.com');
          const { id } = await real.create(
            'Home.flintspace',
            'x/y',
            pack({ Home: tasks(eggs), Plan: note('One', '', 'End') }),
          );
          const step = (): Promise<unknown> => s.schedule(Promise.resolve());
          const slow: SpaceStore = {
            ...real,
            conditionalWrites: false,
            read: async (file) => (await step(), real.read(file)),
            revisions: async (file) => (await step(), real.revisions(file)),
            readRevision: async (file, revision) => (
              await step(),
              real.readRevision(file, revision)
            ),
            write: async (file, content, expected) => {
              await step();
              if ((await real.info(file)).revision !== expected)
                throw new SpaceStoreError('changed');
              await step();
              cloud.writeNow(file, content);
              await step();
              return real.info(file);
            },
          };
          const added: string[] = [];
          await s.waitFor(
            Promise.all(
              plans.map(async (plan, who) => {
                const merge = spaceMerge3(codec, context(`PC-${who}`));
                // Its journal, kept between its rounds as the app keeps it.
                let pending: PendingWrite | null = null;
                const journal = {
                  read: () => Promise.resolve(readPendingWrite(pending)),
                  write: (value: PendingWrite | null) => {
                    pending = value;
                    return Promise.resolve();
                  },
                };
                // Each device's own copy, as a round leaves it.
                let base = (await slow.read(id)).content;
                for (const [n, kind] of plan.entries()) {
                  const word = `w${who}n${n}x`;
                  const mine = { ...unpack(base) };
                  if (kind === 'task') mine['Home'] += `${task(word)}\n`;
                  else if (kind === 'line')
                    mine['Plan'] = (mine['Plan'] ?? '').replace('End', `${word}\n\nEnd`);
                  else if (kind === 'end') mine['Plan'] += `\n${word}\n`;
                  else mine['Home'] = (mine['Home'] ?? '').replace('eggs1 [', `eggs1 ${word} [`);
                  if (kind !== 'retitle') added.push(word);
                  for (;;) {
                    try {
                      base = (await writeSafely(slow, id, base, pack(mine), merge, { journal }))
                        .content;
                      break;
                    } catch (error) {
                      if (!(error instanceof SpaceStoreError)) throw error;
                    }
                  }
                }
              }),
            ),
          );
          const result = unpack(cloud.content(id));
          const ids = [...(result['Home'] ?? '').matchAll(/\[id:: (\w+)\]/g)].map((m) => m[1]);
          const words = added.filter((word) => (result['Home'] ?? '').includes(`[id:: ${word}]`));
          // Every task once, and nothing under an ID nobody gave it.
          expect([...ids].sort()).toEqual(['eggs1', ...words].sort());
          // Two members, one change each: a real conflict is one callout, never one inside another
          // (more changes at one spot in the same moment may nest them, as ever).
          if (plans.length === 2 && plans.every((plan) => plan.length === 1))
            expect(`${result['Home'] ?? ''}${result['Plan'] ?? ''}`).not.toMatch(/^[ \t]*> ?>/m);
          for (const word of added)
            expect(`${result['Home'] ?? ''}${result['Plan'] ?? ''}`).toContain(word);
        },
      ),
      { numRuns: Math.ceil(RUNS / 5) },
    );
  }, 120_000);
});

describe('a task moved to a list only its mover has, at the moment the other adds to it', () => {
  // The same two writes, merged back by both devices, whoever's lands first.
  const taskA = '- [ ] Report [id:: rep01]\n  s1\n';
  const listOf = (id: string, body: string): string => head(id, 'tasks') + body;
  const before = { A: listOf('a1', `${taskA}${eggs}\n`) };
  const moved = { A: listOf('a1', `${eggs}\n`), B: listOf('b1', `${taskA}  from mover\n`) };
  const typed = { A: listOf('a1', `${taskA}  by other\n${eggs}\n`) };

  it('each line of its body is there once, on every device the same', async () => {
    for (const [first, second] of [
      [moved, typed],
      [typed, moved],
    ] as const)
      for (const slow of [false, true]) {
        const cloud = new FakeSpaceStore();
        const real = cloud.as('alex@example.com');
        const { id } = await real.create('Home.flintspace', 'x/y', pack(before));
        cloud.clock += 60 * 60 * 1000;
        // Both checked the revision before either write landed.
        let checked = 0;
        let release = (): void => undefined;
        const both = new Promise<void>((resolve) => (release = resolve));
        const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));
        const write = async (lists: Lists, who: number): Promise<void> => {
          let writes = 0;
          const store: SpaceStore = {
            ...real,
            conditionalWrites: false,
            write: async (file, content, expected) => {
              if ((await real.info(file)).revision !== expected)
                throw new SpaceStoreError('changed');
              if (writes++ === 0) {
                if (++checked === 2) release();
                await both;
                for (let turn = 0; turn < who * 3; turn++) await Promise.resolve();
              }
              cloud.writeNow(file, content);
              if (slow) await pause();
              return real.info(file);
            },
          };
          await writeSafely(
            store,
            id,
            pack(before),
            pack(lists),
            spaceMerge3(codec, context(`PC-${who}`)),
          );
        };
        await Promise.all([write(first, 0), write(second, 1)]);
        const result = unpack(cloud.content(id));
        expect(result['A']).not.toContain('rep01');
        const body = (result['B'] ?? '').split('\n').map((line) => line.trim());
        for (const line of ['s1', 'from mover', 'by other'])
          expect(body.filter((each) => each === line)).toHaveLength(1);
      }
  });
});
