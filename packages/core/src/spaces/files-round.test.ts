import { deflateRawSync, inflateRawSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeSpaceStore } from './fake-store.js';
import { FILES_MAX_BYTES, readFilesArchive, writeFilesArchive } from './files-archive.js';
import { filesRound, type LocalFiles } from './files-round.js';
import type { SpaceMetaName } from './space-archive.js';
import type { LocalSpace } from './space-sync.js';
import type { ZipCodec } from './zip.js';
import { createHash } from 'node:crypto';

/**
 * D-190 Q8 (docs/04 §9): a space's attachments travel in its `.flintfiles`: only what its lists
 * link, a union of what members add, never dropped by a device that hasn't seen it linked.
 */
const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) => new Uint8Array(inflateRawSync(data, { maxOutputLength: size })),
};
/** The platform's SHA-256, as the app passes it (core's pure one takes seconds on 100 MB). */
const hash = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 200);
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const note = (...names: string[]): string =>
  `---\nflint: 1\nid: no01\nmode: note\n---\n${names.map((name) => `![](attachments/${name})`).join('\n')}\n`;

/** A member's space: its lists and its attachments folder, in memory. */
class Member implements LocalSpace {
  readonly lists_ = new Map<string, string>();
  readonly attachments = new Map<string, Uint8Array>();
  readonly state = { text: null as string | null };
  lists(): Promise<ReadonlyMap<string, string>> {
    return Promise.resolve(new Map(this.lists_));
  }
  meta(): Promise<ReadonlyMap<SpaceMetaName, string>> {
    return Promise.resolve(new Map());
  }
  changedSince(): Promise<boolean> {
    return Promise.resolve(false);
  }
  /** The attachments folder, its names compared as Windows does. */
  private find(name: string): Uint8Array | null {
    for (const [each, data] of this.attachments)
      if (each.toUpperCase() === name.toUpperCase()) return data;
    return null;
  }
  readonly files: LocalFiles = {
    size: (name) => Promise.resolve(this.find(name)?.length ?? null),
    read: (name) => {
      this.reads.push(name);
      return Promise.resolve(this.find(name));
    },
    write: (name, data) => {
      if (this.find(name)) return Promise.reject(new Error(`${name} exists`));
      this.attachments.set(name, data);
      return Promise.resolve();
    },
  };
  /** Attachments whose bytes were read (only to go up). */
  readonly reads: string[] = [];
  write(): Promise<boolean> {
    return Promise.reject(new Error('not in the files round'));
  }
  create(): Promise<void> {
    return Promise.reject(new Error('not in the files round'));
  }
  rename(): Promise<void> {
    return Promise.reject(new Error('not in the files round'));
  }
  trash(): Promise<void> {
    return Promise.reject(new Error('not in the files round'));
  }
  trashTask(): Promise<void> {
    return Promise.reject(new Error('not in the files round'));
  }
  writeMeta(): Promise<void> {
    return Promise.reject(new Error('not in the files round'));
  }
}

async function space() {
  const cloud = new FakeSpaceStore();
  const owner = cloud.as('alex@example.com');
  const { id } = await owner.create(
    'Home.flintfiles',
    'application/vnd.flintnotes.space-files',
    writeFilesArchive({ index: new Map(), data: new Map() }, codec),
  );
  await owner.share([id], 'sam@example.com');
  await owner.share([id], 'nino@example.com');
  const member = (address: string) => {
    const local = new Member();
    const store = cloud.as(address);
    const round = () =>
      filesRound({
        store,
        fileId: id,
        local,
        files: local.files,
        state: {
          readFiles: () => Promise.resolve(local.state.text),
          writeFiles: (text) => {
            local.state.text = text;
            return Promise.resolve();
          },
        },
        codec,
        hash,
        member: address,
      });
    return { local, round };
  };
  const names = () =>
    [...readFilesArchive(cloud.content(id) ?? new Uint8Array(), codec, hash).index.keys()].sort();
  return { cloud, id, member, names };
}

describe('a space’s attachments (D-190 Q8)', () => {
  it('a picture Alex links goes up and lands in Sam’s attachments, with who added it', async () => {
    const { cloud, id, member } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    alex.local.lists_.set('Flat', note('20260310-ab12.png'));
    alex.local.attachments.set('20260310-ab12.png', bytes('png'));
    expect((await alex.round()).uploaded).toEqual(['20260310-ab12.png']);
    sam.local.lists_.set('Flat', note('20260310-ab12.png'));
    expect((await sam.round()).downloaded).toEqual(['20260310-ab12.png']);
    expect(sam.local.attachments.get('20260310-ab12.png')).toEqual(bytes('png'));
    const index = readFilesArchive(cloud.content(id) ?? new Uint8Array(), codec).index;
    expect([...index.values()][0]?.addedBy).toBe('alex@example.com');
  });

  it('nothing new: nothing written, and the file read only when something linked is missing', async () => {
    const { cloud, member } = await space();
    const alex = member('alex@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('a'));
    await alex.round();
    const calls = cloud.calls.length;
    const reads = alex.local.reads.length;
    await alex.round();
    // Only the file's revision asked; the attachment's bytes never read again.
    const asked = () => cloud.calls.slice(calls);
    expect(asked().every((call) => call.includes(' info '))).toBe(true);
    // Unlinked attachments in the folder are never sent.
    alex.local.attachments.set('private.png', bytes('p'));
    await alex.round();
    expect(asked().every((call) => call.includes(' info '))).toBe(true);
    expect(alex.local.reads.length).toBe(reads);
  });

  it('two members adding at once: both kept (a union, never a conflict)', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('a'));
    sam.local.lists_.set('Flat', note('b.png'));
    sam.local.attachments.set('b.png', bytes('b'));
    await alex.round();
    await sam.round();
    expect(names()).toEqual(['a.png', 'b.png']);
  });

  it('one Sam just added, not yet linked in Alex’s lists, is never dropped by Alex', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    sam.local.lists_.set('Flat', note('b.png'));
    sam.local.attachments.set('b.png', bytes('b'));
    await sam.round();
    // Alex's text round hasn't brought Sam's link yet; Alex adds a picture of his own.
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('a'));
    await alex.round();
    expect(names()).toEqual(['a.png', 'b.png']);
  });

  it('an attachment no list links any more is dropped at the next write by one who knew it', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('a'));
    await alex.round();
    alex.local.lists_.set('Flat', note('c.png'));
    alex.local.attachments.set('c.png', bytes('c'));
    await alex.round();
    expect(names()).toEqual(['c.png']);
    // Linked again later: it goes up again.
    alex.local.lists_.set('Flat', note('a.png', 'c.png'));
    await alex.round();
    expect(names()).toEqual(['a.png', 'c.png']);
  });

  it('past 100 MB, a new picture stays on this PC until there is room', async () => {
    const { cloud, member, names } = await space();
    const alex = member('alex@example.com');
    const big = new Uint8Array(FILES_MAX_BYTES - 10);
    alex.local.lists_.set('Flat', note('big.bin'));
    alex.local.attachments.set('big.bin', big);
    await alex.round();
    alex.local.lists_.set('Flat', note('big.bin', 'more.png'));
    alex.local.attachments.set('more.png', new Uint8Array(100));
    const report = await alex.round();
    expect(report.leftOut).toEqual(['more.png']);
    expect(names()).toEqual(['big.bin']);
    // Not offered (nor the whole file read) again while nothing changed (the review's 5).
    const calls = cloud.calls.length;
    expect((await alex.round()).leftOut).toEqual([]);
    expect(cloud.calls.slice(calls).every((call) => call.includes(' info '))).toBe(true);
    // Room again (big.bin no longer linked): it goes up at the next round.
    alex.local.lists_.set('Flat', note('more.png'));
    await alex.round();
    expect(names()).toEqual(['more.png']);
  }, 60_000);

  it('never writes over a file of that name already here', async () => {
    const { member } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('alex'));
    await alex.round();
    sam.local.lists_.set('Flat', note('a.png'));
    sam.local.attachments.set('A.PNG', bytes('sam'));
    // Sam has it under another case: Windows sees one file; it is Sam's and stays.
    await sam.round();
    expect(sam.local.attachments.get('A.PNG')).toEqual(bytes('sam'));
  });

  it('replay (fuzz): linked here only after the file was read, the file unchanged since: still fetched', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    const nino = member('nino@example.com');
    alex.local.attachments.set('c.png', bytes('alex c'));
    alex.local.lists_.set('Flat', note('c.png'));
    await alex.round();
    alex.local.lists_.set('Flat', note());
    await alex.round();
    sam.local.attachments.set('a.png', bytes('sam a'));
    sam.local.lists_.set('Flat', note('a.png'));
    await sam.round();
    nino.local.attachments.set('c.png', bytes('nino c'));
    nino.local.lists_.set('Flat', note('a.png', 'c.png'));
    await nino.round();
    for (const each of [alex, sam, nino]) each.local.lists_.set('Flat', note('a.png', 'c.png'));
    for (let pass = 0; pass < 2; pass++) for (const each of [alex, sam, nino]) await each.round();
    expect({
      names: names(),
      here: [alex, sam, nino].map((each) => [...each.local.attachments.keys()].sort()),
    }).toEqual({
      names: ['a.png', 'c.png'],
      here: [
        ['a.png', 'c.png'],
        ['a.png', 'c.png'],
        ['a.png', 'c.png'],
      ],
    });
  });

  it('the review’s 1: two names with the same bytes both reach everyone', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    const nino = member('nino@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('same'));
    await alex.round();
    sam.local.lists_.set('Flat', note('b.png'));
    sam.local.attachments.set('b.png', bytes('same'));
    await sam.round();
    expect(names()).toEqual(['a.png', 'b.png']);
    nino.local.lists_.set('Flat', note('a.png', 'b.png'));
    await nino.round();
    expect([...nino.local.attachments.keys()].sort()).toEqual(['a.png', 'b.png']);
  });

  it('the review’s 2: dropped by one who knew it, linked again elsewhere: it goes up again', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    const sam = member('sam@example.com');
    alex.local.lists_.set('Flat', note('a.png'));
    alex.local.attachments.set('a.png', bytes('a'));
    await alex.round();
    sam.local.lists_.set('Flat', note('a.png'));
    await sam.round();
    // Sam unlinks it; Alex (who knew it, no longer links it) adds another: a.png is dropped.
    sam.local.lists_.set('Flat', note());
    alex.local.lists_.set('Flat', note('b.png'));
    alex.local.attachments.set('b.png', bytes('b'));
    await alex.round();
    expect(names()).toEqual(['b.png']);
    // Sam's Undo links it again: Sam's view is stale, but it goes up again.
    sam.local.lists_.set('Flat', note('a.png', 'b.png'));
    await sam.round();
    expect(names()).toEqual(['a.png', 'b.png']);
  });

  it('the review’s 4: more than 100 MB of new attachments at once: the rest still go up', async () => {
    const { member, names } = await space();
    const alex = member('alex@example.com');
    alex.local.lists_.set('Flat', note('huge.bin', 'small.png'));
    alex.local.attachments.set('huge.bin', new Uint8Array(FILES_MAX_BYTES + 1));
    alex.local.attachments.set('small.png', bytes('s'));
    const report = await alex.round();
    expect(report.leftOut).toEqual(['huge.bin']);
    expect(names()).toEqual(['small.png']);
  }, 60_000);

  it('fuzzed: whatever members add and unlink, every linked attachment reaches everyone', async () => {
    const step = fc.record({
      who: fc.integer({ min: 0, max: 2 }),
      add: fc.boolean(),
      name: fc.constantFrom('a.png', 'b.png', 'c.png', 'd.png'),
      round: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 10 }), async (steps) => {
        const { member } = await space();
        const all = [
          member('alex@example.com'),
          member('sam@example.com'),
          member('nino@example.com'),
        ];
        /** The note's links, shared (the text round keeps them the same for everyone here). */
        const links = new Set<string>();
        const sync = () => {
          for (const each of all) each.local.lists_.set('Flat', note(...[...links].sort()));
        };
        for (const [index, s] of steps.entries()) {
          const who = all[s.who];
          if (!who) continue;
          if (s.add && !links.has(s.name) && !who.local.attachments.has(s.name)) {
            who.local.attachments.set(s.name, bytes(`${s.name} ${index}`));
            links.add(s.name);
          } else if (!s.add) links.delete(s.name);
          who.local.lists_.set('Flat', note(...[...links].sort()));
          await who.round();
          if (s.round) {
            sync();
            for (const each of all) await each.round();
          }
        }
        sync();
        for (let pass = 0; pass < 2; pass++) for (const each of all) await each.round();
        for (const name of links) {
          const versions = all.map((each) => each.local.attachments.get(name));
          expect(versions.every((each) => each !== undefined)).toBe(true);
        }
      }),
      { numRuns: Math.max(20, Math.floor(RUNS / 10)) },
    );
  }, 120_000);
});
