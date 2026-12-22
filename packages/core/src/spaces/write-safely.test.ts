import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeSpaceStore } from './fake-store.js';
import { SpaceStoreError } from './store.js';
import {
  WRITE_TRIES,
  readPendingWrite,
  writeSafely,
  type Merge3,
  type PendingWrite,
  type WriteJournal,
} from './write-safely.js';

/**
 * D-190 Q9: a space's file written whole without losing another member's write, on a store whose
 * writes are only checked before writing (Drive) and on one whose writes are conditional (OneDrive).
 */
/** CI sets FLINT_FUZZ_RUNS higher. */
const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 500);
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);
const lines = (bytes: Uint8Array | null): Set<string> =>
  new Set(
    decode(bytes ?? new Uint8Array())
      .split('\n')
      .filter((line) => line !== ''),
  );
const text = (set: Set<string>): Uint8Array => encode([...set].sort().join('\n'));

/** A merge of line sets: added on either side kept, removed on either side gone. */
const merge: Merge3 = (base, mine, theirs) => {
  const was = lines(base);
  const ours = lines(mine);
  const their = lines(theirs);
  const out = new Set<string>();
  for (const line of ours) if (their.has(line) || !was.has(line)) out.add(line);
  for (const line of their) if (!was.has(line) && !out.has(line)) out.add(line);
  return text(out);
};

async function setup(conditional: boolean) {
  const cloud = new FakeSpaceStore();
  cloud.conditionalWrites = conditional;
  const alex = cloud.as('alex@example.com');
  const created = await alex.create(
    'Home.flintspace',
    'application/vnd.flintnotes.space',
    text(new Set(['start'])),
  );
  await alex.share([created.id], 'sam@example.com');
  return {
    cloud,
    alex,
    sam: cloud.as('sam@example.com'),
    id: created.id,
    base: text(new Set(['start'])),
  };
}

describe('writing a space file safely (D-190 Q9)', () => {
  for (const conditional of [false, true]) {
    const kind = conditional ? 'OneDrive (conditional)' : 'Drive (checked before writing)';

    it(`${kind}: a plain write lands once`, async () => {
      const { cloud, alex, id, base } = await setup(conditional);
      const done = await writeSafely(alex, id, base, text(new Set(['start', 'eggs'])), merge);
      expect(done.wrote).toBe(true);
      expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'eggs']));
    });

    it(`${kind}: Sam writing in the gap is never lost`, async () => {
      const { cloud, alex, id, base } = await setup(conditional);
      let raced = false;
      cloud.beforeWrite = () => {
        if (raced) return;
        raced = true;
        cloud.writeNow(id, text(new Set(['start', 'milk'])));
      };
      const done = await writeSafely(alex, id, base, text(new Set(['start', 'eggs'])), merge);
      expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'eggs', 'milk']));
      expect(lines(done.content)).toEqual(new Set(['start', 'eggs', 'milk']));
    });

    it(`${kind}: written by Sam since it was read: merged, nothing lost`, async () => {
      const { cloud, alex, sam, id, base } = await setup(conditional);
      // Sam writes between Alex's read and write: Alex's write is refused as changed, merged again.
      const read = alex.read.bind(alex);
      let first = true;
      const racing = {
        ...alex,
        conditionalWrites: alex.conditionalWrites,
        read: async (fileId: string) => {
          const got = await read(fileId);
          if (first) {
            first = false;
            await writeSafely(sam, id, base, text(new Set(['start', 'tea'])), merge);
          }
          return got;
        },
      };
      await writeSafely(racing, id, base, text(new Set(['start', 'eggs'])), merge);
      expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'eggs', 'tea']));
    });

    it(`${kind}: an unchanged file isn't written`, async () => {
      const { cloud, alex, id, base } = await setup(conditional);
      const before = cloud.calls.filter((call) => call.includes('write')).length;
      const done = await writeSafely(alex, id, base, base, merge);
      expect(done.wrote).toBe(false);
      expect(cloud.calls.filter((call) => call.includes('write')).length).toBe(before);
    });

    it(`${kind}: someone writing all the time: it gives up (changed), never overwrites`, async () => {
      const { cloud, alex, id, base } = await setup(conditional);
      let n = 0;
      cloud.beforeWrite = () => cloud.writeNow(id, text(new Set(['start', `sam ${n++}`])));
      await expect(
        writeSafely(alex, id, base, text(new Set(['start', 'eggs'])), merge),
      ).rejects.toEqual(
        new SpaceStoreError('changed', 'the file kept changing while it was written'),
      );
      expect(n).toBeLessThanOrEqual(WRITE_TRIES);
    });
  }

  it('fuzzed: whatever other members slip in, every line anyone added is kept', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 2 }), fc.boolean()), {
          minLength: 1,
          maxLength: 8,
        }),
        async (conditional, plan) => {
          const { cloud, alex, sam, id } = await setup(conditional);
          const members = [alex, sam, cloud.as('alex@example.com')];
          const added = new Set(['start']);
          let racer = 0;
          for (const [index, [who, race]] of plan.entries()) {
            const line = `line ${index}`;
            added.add(line);
            // A racing member's whole-file write slipped into the gap (as a stale Flint might).
            cloud.beforeWrite = race
              ? () => {
                  cloud.beforeWrite = null;
                  const stale = lines(cloud.content(id) ?? null);
                  const extra = `race ${racer++}`;
                  added.add(extra);
                  stale.add(extra);
                  cloud.writeNow(id, text(stale));
                }
              : null;
            const store = members[who] ?? alex;
            const before = (await store.read(id)).content;
            const mine = lines(before);
            mine.add(line);
            await writeSafely(store, id, before, text(mine), merge);
          }
          expect(lines(cloud.content(id) ?? null)).toEqual(added);
        },
      ),
      { numRuns: RUNS },
    );
  }, 60_000);
});

describe('OneDrive accepting two writes at once (R-S4’s second run, docs/06 §8)', () => {
  const set = (...values: string[]): Uint8Array => text(new Set(values));

  it('answered with the winner’s revision: theirs isn’t taken for its own, and both stay', async () => {
    const { cloud, alex, id, base } = await setup(false);
    // Alex's write lands, Sam's (made from the same start) lands on it, and Alex is told Sam's tag.
    cloud.afterWrite = () => {
      cloud.afterWrite = null;
      cloud.writeNow(id, set('start', 'sam milk'));
    };
    const done = await writeSafely(alex, id, base, set('start', 'alex tea'), merge);
    // Merged with Sam's at once: his device may be closed by now.
    expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'alex tea', 'sam milk']));
    expect(lines(await alex.readRevision(id, done.ref.revision))).toEqual(lines(done.content));
    expect(done.ref.revision).toBe((await alex.info(id)).revision);
  });

  it('answered with the winner’s revision after replacing someone else: both are found', async () => {
    const { cloud, alex, id, base } = await setup(false);
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, set('start', 'nino bread'));
    };
    // Sam writes on top of Alex's write, having read it.
    cloud.afterWrite = () => {
      cloud.afterWrite = null;
      cloud.writeNow(id, set('start', 'alex tea', 'sam milk'));
    };
    const done = await writeSafely(alex, id, base, set('start', 'alex tea'), merge);
    const all = new Set(['start', 'alex tea', 'nino bread', 'sam milk']);
    expect(lines(cloud.content(id) ?? null)).toEqual(all);
    expect(lines(done.content)).toEqual(all);
  });

  it('someone wrote the same content just before: what came between is still found', async () => {
    const { cloud, alex, id, base } = await setup(false);
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, set('start', 'alex tea'));
      cloud.writeNow(id, set('start', 'alex tea', 'sam milk'));
    };
    await writeSafely(alex, id, base, set('start', 'alex tea'), merge);
    expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'alex tea', 'sam milk']));
  });

  it('a plain write asks for nothing more than before (no content read back)', async () => {
    const { cloud, alex, id, base } = await setup(false);
    cloud.calls.length = 0;
    await writeSafely(alex, id, base, set('start', 'alex tea'), merge);
    expect(cloud.calls.map((call) => call.split(' ')[1])).toEqual(['read', 'write', 'revisions']);
  });

  it('fuzzed: members writing at the same moment, in any order of requests: nothing is lost', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.integer({ min: 1, max: 2 }), { minLength: 2, maxLength: 3 }),
        async (s, members) => {
          const cloud = new FakeSpaceStore();
          const first = cloud.as('m0@example.com');
          const { id } = await first.create('Home.flintspace', 'x/y', set('start'));
          const added = new Set(['start']);
          const step = (): Promise<unknown> => s.schedule(Promise.resolve());
          /** Every request takes its own time; a write is checked, lands and is answered apart. */
          const slow = {
            ...first,
            conditionalWrites: false,
            read: async (file: string) => (await step(), first.read(file)),
            revisions: async (file: string) => (await step(), first.revisions(file)),
            readRevision: async (file: string, revision: string) => (
              await step(),
              first.readRevision(file, revision)
            ),
            write: async (file: string, content: Uint8Array, expected: string) => {
              await step();
              if ((await first.info(file)).revision !== expected)
                throw new SpaceStoreError('changed');
              await step();
              cloud.writeNow(file, content);
              await step();
              return first.info(file);
            },
          };
          const member = async (who: number, writes: number): Promise<void> => {
            for (let n = 0; n < writes; n++) {
              await step();
              const before = (await slow.read(id)).content;
              const line = `line ${who}.${n}`;
              added.add(line);
              const mine = lines(before);
              mine.add(line);
              for (;;) {
                try {
                  await writeSafely(slow, id, before, text(mine), merge);
                  break;
                } catch (error) {
                  // Gave up (changed): the next round starts from the same base.
                  if (!(error instanceof SpaceStoreError)) throw error;
                }
              }
            }
          };
          await s.waitFor(Promise.all(members.map((writes, who) => member(who, writes))));
          expect(lines(cloud.content(id) ?? null)).toEqual(added);
        },
      ),
      { numRuns: RUNS },
    );
  }, 60_000);
});

describe('a write whose gap check didn’t run (the sync round’s third review, R2)', () => {
  it('the next run finds what that write replaced and merges it back', async () => {
    const { cloud, alex, sam, id, base } = await setup(false);
    const pending: { value: import('./write-safely.js').PendingWrite | null } = { value: null };
    const journal = {
      read: () => Promise.resolve(pending.value),
      write: (value: import('./write-safely.js').PendingWrite | null) => {
        pending.value = value;
        return Promise.resolve();
      },
    };
    // Alex's write lands in Sam's gap; Sam's connection drops right after his own write.
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, text(new Set(['start', 'alex tea'])));
    };
    const revisions = sam.revisions.bind(sam);
    let offline = true;
    const flaky = {
      ...sam,
      conditionalWrites: false,
      revisions: (fileId: string) => {
        if (offline) {
          offline = false;
          return Promise.reject(new SpaceStoreError('offline'));
        }
        return revisions(fileId);
      },
    };
    await expect(
      writeSafely(flaky, id, base, text(new Set(['start', 'sam milk'])), merge, { journal }),
    ).rejects.toMatchObject({ problem: 'offline' });
    expect(pending.value).not.toBeNull();
    expect(lines(cloud.content(id) ?? null).has('alex tea')).toBe(false);
    // Back online: the next run (nothing new of Sam's) merges Alex's replaced write back.
    const now = text(new Set(['start', 'sam milk']));
    await writeSafely(flaky, id, now, now, merge, { journal });
    expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'sam milk', 'alex tea']));
    expect(pending.value).toBeNull();
    void alex;
  });
});

/** A journal in memory, kept as JSON (as the app keeps it). */
function memoryJournal(): WriteJournal & { value: PendingWrite | null } {
  return {
    value: null,
    read() {
      return Promise.resolve(readPendingWrite(JSON.parse(JSON.stringify(this.value))));
    },
    write(value) {
      this.value = value;
      return Promise.resolve();
    },
  };
}

describe('a repair that doesn’t land (the review of 22 Dec 2026)', () => {
  const set = (...values: string[]): Uint8Array => text(new Set(values));

  /** Alex's write replaces Sam's, then his connection fails for his next writes. */
  async function interrupted(failures: number) {
    const { cloud, alex, id, base } = await setup(false);
    const journal = memoryJournal();
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, set('start', 'sam milk'));
    };
    let writes = 0;
    const flaky = {
      ...alex,
      conditionalWrites: false,
      write: (file: string, content: Uint8Array, expected: string) => {
        writes++;
        if (writes > 1 && writes <= 1 + failures)
          return Promise.reject(new SpaceStoreError('offline'));
        return alex.write(file, content, expected);
      },
    };
    const mine = set('start', 'alex tea');
    const run = () => writeSafely(flaky, id, base, mine, merge, { journal });
    return { cloud, id, journal, run };
  }

  it('is done by the next run, however often it fails', async () => {
    for (const failures of [1, 2, 3]) {
      const { cloud, id, journal, run } = await interrupted(failures);
      for (let n = 0; n < failures; n++)
        await expect(run()).rejects.toMatchObject({ problem: 'offline' });
      await run();
      expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'alex tea', 'sam milk']));
      expect(journal.value).toBeNull();
    }
  });

  it('a write that isn’t listed yet: what is listed is merged, and its check stays', async () => {
    const { cloud, alex, id, base } = await setup(false);
    const journal = memoryJournal();
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, set('start', 'sam milk'));
    };
    // The list lags: it never shows the newest revision.
    const lagging = {
      ...alex,
      conditionalWrites: false,
      revisions: async (file: string) => (await alex.revisions(file)).slice(0, -1),
    };
    await writeSafely(lagging, id, base, set('start', 'alex tea'), merge, { journal }).catch(
      () => undefined,
    );
    expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'alex tea', 'sam milk']));
    expect(journal.value).not.toBeNull();
    // Listed by the next run: settled.
    const now = cloud.content(id) ?? base;
    await writeSafely(alex, id, now, now, merge, { journal });
    expect(journal.value).toBeNull();
  });

  it('a replaced copy that can’t be read is left out, and doesn’t come back every run', async () => {
    const { cloud, alex, id, base } = await setup(false);
    const journal = memoryJournal();
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      cloud.writeNow(id, encode('BROKEN'));
    };
    class Broken extends Error {}
    const strict: Merge3 = (b, m, t) => {
      if (decode(t) === 'BROKEN') throw new Broken();
      return merge(b, m, t, 0);
    };
    await writeSafely(alex, id, base, set('start', 'alex tea'), strict, {
      journal,
      unreadable: (error) => error instanceof Broken,
    });
    expect(lines(cloud.content(id) ?? null)).toEqual(new Set(['start', 'alex tea']));
    expect(journal.value).toBeNull();
  });

  it('journals kept by 1.9.0 (one write, no size) still read', () => {
    expect(readPendingWrite({ revision: 'r', hash: 'h' })).toEqual({ revision: 'r', hash: 'h' });
    expect(readPendingWrite({ revision: 'r' })).toBeNull();
    expect(readPendingWrite(null)).toBeNull();
  });
});
