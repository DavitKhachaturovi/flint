import { diffLines } from '../sync/diff.js';
import { taskIds } from '../sync/tasks-of.js';
import { readSpaceArchive, writeSpaceArchive } from './space-archive.js';
import { listIdOf } from './space-merge.js';
import type { ZipCodec } from './zip.js';

/**
 * SPACE-06, SPACE-08 (D-227): the merge base for a copy that didn't sync for a while (it ended here,
 * or its owner was taken out) and is joined again with the same files. What this copy no longer has
 * goes from the base too: a list moved to your own ones, a task or a paragraph deleted while the copy
 * was only yours, comes back from the space then, instead of being deleted for everyone by you. What
 * both sides changed still merges with it. `here`: the copy's lists by name.
 */
export function rejoinBase(
  base: Uint8Array,
  here: ReadonlyMap<string, string>,
  codec: ZipCodec,
): Uint8Array {
  const { lists, meta } = readSpaceArchive(base, codec);
  const texts = new Map([...here].map(([name, text]) => [listIdOf(name, text), text]));
  /** The list each task is in now. */
  const homes = new Map<string, string>();
  for (const [id, text] of texts) for (const task of taskIds(text)) homes.set(task, id);
  const kept = new Map<string, { readonly name: string; text: string }>();
  /** Tasks that are here still, of lists that aren't. */
  const moved: { readonly home: string; readonly line: string }[] = [];
  for (const [name, text] of lists) {
    const id = listIdOf(name, text);
    const now = texts.get(id);
    if (now !== undefined) kept.set(id, { name, text: withoutDeleted(text, now, homes) });
    else
      for (const line of text.split('\n')) {
        const home = homes.get(taskOf(line) ?? '');
        if (home !== undefined) moved.push({ home, line: line.trim() });
      }
  }
  // Such a task was changed from what it was there: known in the list it is in now.
  for (const { home, line } of moved) {
    const list = kept.get(home);
    if (list) list.text = `${list.text.replace(/\n*$/, '\n')}${line}\n`;
  }
  return writeSpaceArchive(
    { lists: new Map([...kept.values()].map(({ name, text }) => [name, text])), meta },
    codec,
  );
}

/**
 * The round's state for that base (`round.json`): what a round that was cut off had sent isn't put
 * back into it. The rest stays (a write whose answer never came is still looked for).
 */
export function rejoinState(state: string | null): string | null {
  if (state === null) return null;
  try {
    const { stage: _stage, ...rest } = JSON.parse(state) as Record<string, unknown>;
    void _stage;
    return JSON.stringify(rest);
  } catch {
    return state;
  }
}

/** The ID of the task a line is; null: it is another line, or a checkbox without one. */
const taskOf = (line: string): string | null =>
  /^\s*[-*+] \[.\] .*\[id:: ?([^\]\s]+)\]/.exec(line)?.[1] ?? null;

/** Where a text's own lines begin, after its frontmatter. */
function bodyAt(lines: readonly string[]): number {
  const end = lines[0]?.trim() === '---' ? lines.indexOf('---', 1) : -1;
  return end + 1;
}

/**
 * The base's text without the lines that were only deleted here. A line changed into another one is
 * an edit, and stays: at least as many lines came as went, in the same place. A task goes by its ID,
 * wherever it is now.
 */
function withoutDeleted(base: string, now: string, tasks: ReadonlyMap<string, string>): string {
  const lines = base.split('\n');
  const start = bodyAt(lines);
  const nowLines = now.split('\n');
  const key = (line: string): string => {
    const task = taskOf(line);
    return task === null ? line.trim() : `[id:: ${task}]`;
  };
  const was = lines.slice(start).map(key);
  const is = nowLines.slice(bodyAt(nowLines)).map(key);
  const plain = (line: string): boolean => line !== '' && !line.startsWith('[id:: ');
  const hunks = diffLines(was, is);
  /** Lines that came somewhere: one that went and came was only moved. */
  const came = new Map<string, number>();
  for (const { bStart, bEnd } of hunks)
    for (const line of is.slice(bStart, bEnd)) came.set(line, (came.get(line) ?? 0) + 1);
  const gone = new Set<number>();
  for (const { aStart, aEnd, bStart, bEnd } of hunks) {
    const edited =
      is.slice(bStart, bEnd).filter(plain).length >= was.slice(aStart, aEnd).filter(plain).length;
    for (let at = aStart; at < aEnd; at++) {
      const line = was[at] ?? '';
      if (!plain(line)) continue;
      const again = came.get(line) ?? 0;
      if (again > 0) came.set(line, again - 1);
      else if (!edited) gone.add(at);
    }
  }
  for (const [at, line] of lines.slice(start).entries()) {
    const task = taskOf(line);
    if (task !== null && !tasks.has(task)) gone.add(at);
  }
  return gone.size === 0
    ? base
    : [...lines.slice(0, start), ...lines.slice(start).filter((_, at) => !gone.has(at))].join('\n');
}
