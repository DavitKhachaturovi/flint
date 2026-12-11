/**
 * SPACE-02, D-190 Q12 (docs/04 §9): a space's `items.json`, who created and who last changed each
 * list, note and task, and when: `{ "flint": 1, "items": { "<list ID>": { "c", "t", "cp", "tp",
 * "cb", "tb", "tasks": { "<task ID>": { "c", "t", "cp", "tp", "cb", "tb" } } } } }`. `c` and `t`
 * are when it was created and last changed (ms); `cp` and `tp` the member who created it and who
 * changed it last (their account's address, Proposed; `people.json` names them); `cb` and `tb` the
 * agent, for an agent's change (D-185). Made from the space's own `.flint/meta.json` on each
 * device; in the merge, anything whose `t` is later here than in the base was changed by this
 * member. Copies merge per entry: the earlier `c` with who created it, the later `t` with who
 * changed it. Only IDs the merged space still holds are kept. Everything here comes from other
 * people's Flint: plain text only, times as numbers.
 */
import { ID_PATTERN } from '../format/fields.js';
import { isSafeLabel } from './untrusted-names.js';

export interface ItemTimes {
  readonly c?: number;
  readonly t?: number;
  /** The member who created it. */
  readonly cp?: string;
  /** The member who changed it last. */
  readonly tp?: string;
  /** The agent that created it (D-185). */
  readonly cb?: string;
  /** The agent that changed it last. */
  readonly tb?: string;
}

export interface SpaceItem extends ItemTimes {
  readonly tasks: ReadonlyMap<string, ItemTimes>;
}

export type SpaceItems = ReadonlyMap<string, SpaceItem>;

const LABEL_MAX = 320;

function readTimes(value: unknown): ItemTimes | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const out: { -readonly [K in keyof ItemTimes]: ItemTimes[K] } = {};
  for (const key of ['c', 't'] as const) {
    const time = record[key];
    if (typeof time === 'number' && Number.isFinite(time) && time > 0) out[key] = Math.floor(time);
  }
  for (const key of ['cp', 'tp', 'cb', 'tb'] as const) {
    const label = record[key];
    if (
      typeof label === 'string' &&
      label !== '' &&
      label.length <= LABEL_MAX &&
      isSafeLabel(label)
    )
      out[key] = label;
  }
  return out;
}

/** Reads `items.json` (missing or unreadable: none); a malformed entry is left out. */
export function readSpaceItems(source: string | undefined): Map<string, SpaceItem> {
  const out = new Map<string, SpaceItem>();
  let data: unknown;
  try {
    data = source === undefined ? null : JSON.parse(source);
  } catch {
    return out;
  }
  const items =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['items'] : null;
  if (typeof items !== 'object' || items === null || Array.isArray(items)) return out;
  for (const [id, value] of Object.entries(items as Record<string, unknown>)) {
    if (!ID_PATTERN.test(id)) continue;
    const times = readTimes(value);
    if (!times) continue;
    const tasks = new Map<string, ItemTimes>();
    const raw = (value as Record<string, unknown>)['tasks'];
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw))
      for (const [task, entry] of Object.entries(raw as Record<string, unknown>)) {
        const read = ID_PATTERN.test(task) ? readTimes(entry) : null;
        if (read) tasks.set(task, read);
      }
    out.set(id, { ...times, tasks });
  }
  return out;
}

const plain = (times: ItemTimes): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of ['c', 't', 'cp', 'tp', 'cb', 'tb'] as const)
    if (times[key] !== undefined) out[key] = times[key];
  return out;
};

export function writeSpaceItems(items: SpaceItems): string {
  const out: Record<string, unknown> = {};
  for (const id of [...items.keys()].sort()) {
    const item = items.get(id);
    if (!item) continue;
    const tasks: Record<string, unknown> = {};
    for (const task of [...item.tasks.keys()].sort()) {
      const entry = item.tasks.get(task);
      if (entry) tasks[task] = plain(entry);
    }
    out[id] = { ...plain(item), tasks };
  }
  return `${JSON.stringify({ flint: 1, items: out }, null, 2)}\n`;
}

/** This side's entry, with this member named for what changed here since the base. */
function own(mine: ItemTimes, base: ItemTimes | undefined, member: string): ItemTimes {
  const changedHere = base === undefined || (mine.t ?? 0) > (base.t ?? 0);
  if (!changedHere) {
    const cp = mine.cp ?? base?.cp;
    const tp = mine.tp ?? base?.tp;
    return { ...mine, ...(cp !== undefined && { cp }), ...(tp !== undefined && { tp }) };
  }
  return {
    ...mine,
    cp: base?.cp ?? mine.cp ?? member,
    // Changed here: by this member (an agent acting for them keeps its name in `tb`).
    tp: member,
  };
}

/** Two copies of one entry: the earlier `c` with who created it, the later `t` with who changed it. */
function mergeTimes(a: ItemTimes | undefined, b: ItemTimes | undefined): ItemTimes {
  if (!a) return b ?? {};
  if (!b) return a;
  const first = (a.c ?? Infinity) <= (b.c ?? Infinity) ? a : b;
  const ta = a.t ?? 0;
  const tb = b.t ?? 0;
  // Same time: the one whose person sorts later, so every device picks the same.
  const last = ta > tb ? a : tb > ta ? b : (a.tp ?? '') >= (b.tp ?? '') ? a : b;
  const out: { -readonly [K in keyof ItemTimes]: ItemTimes[K] } = {};
  if (first.c !== undefined) out.c = first.c;
  if (first.cp !== undefined) out.cp = first.cp;
  if (first.cb !== undefined) out.cb = first.cb;
  if (last.t !== undefined) out.t = last.t;
  if (last.tp !== undefined) out.tp = last.tp;
  if (last.tb !== undefined) out.tb = last.tb;
  return out;
}

/**
 * The merged `items.json`: this side's entries (named by `member` where changed since `base`)
 * merged with the other side's; only the lists and tasks in `present` (the merged space) kept.
 */
export function mergeSpaceItems(
  base: SpaceItems | null,
  mine: SpaceItems,
  theirs: SpaceItems,
  member: string | undefined,
  /** The merged space: its list IDs, and each task's list. */
  present: { readonly lists: ReadonlySet<string>; readonly tasks: ReadonlyMap<string, string> },
): Map<string, SpaceItem> {
  const baseTasks = new Map<string, ItemTimes>();
  for (const item of base?.values() ?? [])
    for (const [id, task] of item.tasks) baseTasks.set(id, task);
  const named = (times: ItemTimes, was: ItemTimes | undefined): ItemTimes =>
    member === undefined ? times : own(times, was, member);
  // Tasks may move between lists: entries by task ID, placed under the list the merge put them in.
  const tasks = new Map<string, ItemTimes>();
  for (const item of theirs.values())
    for (const [id, task] of item.tasks) tasks.set(id, mergeTimes(tasks.get(id), task));
  for (const item of mine.values())
    for (const [id, task] of item.tasks)
      tasks.set(id, mergeTimes(tasks.get(id), named(task, baseTasks.get(id))));
  const out = new Map<string, SpaceItem>();
  for (const listId of new Set([...mine.keys(), ...theirs.keys()])) {
    if (!present.lists.has(listId)) continue;
    const m = mine.get(listId);
    const merged = mergeTimes(m ? named(m, base?.get(listId)) : undefined, theirs.get(listId));
    out.set(listId, { ...merged, tasks: new Map() });
  }
  for (const [id, times] of tasks) {
    const listId = present.tasks.get(id);
    if (listId === undefined) continue;
    let item = out.get(listId);
    if (!item) {
      if (!present.lists.has(listId)) continue;
      item = { tasks: new Map() };
      out.set(listId, item);
    }
    (item.tasks as Map<string, ItemTimes>).set(id, times);
  }
  return out;
}
