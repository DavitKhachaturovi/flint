/**
 * SPACE-02 (docs/04 §9): a list one member deleted and another edited comes back (the edit wins). The
 * one who edited it may not have seen its latest change, which the space's file no longer holds: its
 * last text is read from the file's history, and the edit merged with that.
 */
import { taskIds, withoutTasks } from '../sync/tasks-of.js';
import { readSpaceArchive, writeSpaceArchive, type SpaceArchive } from './space-archive.js';
import { listIdOf } from './space-merge.js';
import { readSpaceRemoved } from './space-removed.js';
import { nameTaken } from './untrusted-names.js';
import type { Past } from './write-safely.js';
import type { ZipCodec } from './zip.js';

interface Named {
  readonly name: string;
  readonly text: string;
}

const byId = (archive: SpaceArchive): Map<string, Named> =>
  new Map([...archive.lists].map(([name, text]) => [listIdOf(name, text), { name, text }]));

/** `theirs` with the lists deleted in it that `mine` edited, each as it last was in the space. */
export async function withDeletedLists(
  base: Uint8Array | null,
  mine: Uint8Array,
  theirs: Uint8Array,
  past: Past,
  codec: ZipCodec,
): Promise<Uint8Array> {
  if (!base) return theirs;
  const now = readSpaceArchive(theirs, codec);
  const [was, ours, their] = [
    byId(readSpaceArchive(base, codec)),
    byId(readSpaceArchive(mine, codec)),
    byId(now),
  ];
  // (One taken out of the space stays out: each member keeps their copy.)
  const unshared = readSpaceRemoved(now.meta.get('removed.json'));
  const edited = [...ours].filter(([id, { text }]) => {
    const before = was.get(id);
    return before && before.text !== text && !their.has(id) && !unshared.has(id);
  });
  if (edited.length === 0) return theirs;

  const revisions = await past();
  const read = new Map<number, ReadonlyMap<string, Named>>();
  const at = async (index: number): Promise<ReadonlyMap<string, Named>> => {
    const known = read.get(index);
    if (known) return known;
    const content = await revisions.read(index);
    let lists: ReadonlyMap<string, Named> = new Map();
    try {
      if (content) lists = byId(readSpaceArchive(content, codec));
    } catch {
      // No space file at all: it says nothing.
    }
    read.set(index, lists);
    return lists;
  };
  /** The newest revision that has the list, in a few steps: back in ever longer ones, then between. */
  const lastWith = async (id: string): Promise<Named | null> => {
    let without = revisions.count;
    let has = -1;
    for (let step = 1; without > 0 && has < 0; step *= 2) {
      const index = Math.max(0, without - step);
      if ((await at(index)).has(id)) has = index;
      else without = index;
    }
    if (has < 0) return null;
    while (without - has > 1) {
      const middle = Math.floor((without + has) / 2);
      if ((await at(middle)).has(id)) has = middle;
      else without = middle;
    }
    return (await at(has)).get(id) ?? null;
  };

  // A task in another list was moved there before its list was deleted.
  const elsewhere = new Set([...now.lists.values()].flatMap((text) => [...taskIds(text)]));
  const taken = nameTaken();
  const lists = new Map(now.lists);
  for (const name of lists.keys()) taken(name);
  for (const [id] of edited) {
    const last = await lastWith(id);
    if (!last) continue;
    let name = last.name;
    for (let n = 2; taken(name); n++) name = `${last.name} ${n}`;
    const moved = [...taskIds(last.text)].some((task) => elsewhere.has(task));
    lists.set(name, moved ? withoutTasks(last.text, elsewhere) : last.text);
  }
  return writeSpaceArchive({ lists, meta: now.meta }, codec);
}
