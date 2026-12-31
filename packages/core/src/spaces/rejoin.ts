import { taskIds, withoutTasks } from '../sync/tasks-of.js';
import { readSpaceArchive, writeSpaceArchive } from './space-archive.js';
import { listIdOf } from './space-merge.js';
import type { ZipCodec } from './zip.js';

/**
 * SPACE-06, SPACE-08 (D-227): the merge base for a copy that didn't sync for a while (it ended here,
 * or its owner was taken out) and is joined again with the same files. What this copy no longer has
 * goes from the base too: a list moved to your own ones, or a task deleted while the copy was only
 * yours, comes back from the space then, instead of reading as deleted by you, for everyone. What
 * both sides changed still merges with it. `here`: the copy's lists by name.
 */
export function rejoinBase(
  base: Uint8Array,
  here: ReadonlyMap<string, string>,
  codec: ZipCodec,
): Uint8Array {
  const { lists, meta } = readSpaceArchive(base, codec);
  const present = new Set([...here].map(([name, text]) => listIdOf(name, text)));
  // (A task may have moved to another list here.)
  const tasks = new Set([...here.values()].flatMap((text) => [...taskIds(text)]));
  const kept = new Map<string, string>();
  for (const [name, text] of lists) {
    if (!present.has(listIdOf(name, text))) continue;
    const gone = new Set([...taskIds(text)].filter((id) => !tasks.has(id)));
    kept.set(name, gone.size === 0 ? text : withoutTasks(text, gone));
  }
  return writeSpaceArchive({ lists: kept, meta }, codec);
}
