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
