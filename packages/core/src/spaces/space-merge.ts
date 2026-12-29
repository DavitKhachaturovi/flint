/**
 * SPACE-02 (D-190, docs/04 §9 and §7, docs/05 §5 "Sync reuses the engine"): a whole space merged,
 * three ways, with personal sync's rules: lists and notes matched by their list ID (the file name
 * may differ), their content merged together by `mergeLists` (tasks by ID, so a task can move
 * between lists; notes as text; the frontmatter key by key). A list one side deleted and the other
 * left as it was is gone; one deleted on one side and edited on the other comes back (the edit
 * wins, as in personal sync). A rename on one side is taken (on both, this side's); two lists that
 * end up with one name are told apart ("Groceries 2"), the same on every device.
 */
import { mergeSpacePeople, readSpacePeople, writeSpacePeople } from './space-people.js';
import { mergeSpaceRemoved, readSpaceRemoved, writeSpaceRemoved } from './space-removed.js';
import { mergeSpaceItems, readSpaceItems, writeSpaceItems } from './space-items.js';
import { mergeSpaceGroups, readSpaceGroups, writeSpaceGroups } from './space-groups.js';
import {
  checkSpaceVersion,
  lastWriter,
  mergeSpaceCompat,
  readSpaceCompat,
  writeSpaceCompat,
} from './space-compat.js';
import { conflictTime } from '../sync/conflict.js';
import { allTasks, parseDocument } from '../format/document.js';
import { ID_PATTERN } from '../format/fields.js';
import {
  mergeLists,
  type ListsMergeContext,
  type ListVersions,
  type TrashedTask,
} from '../sync/merge.js';
import { taskIds, withoutTasks } from '../sync/tasks-of.js';
import {
  readSpaceArchive,
  writeSpaceArchive,
  type SpaceArchive,
  type SpaceMetaName,
} from './space-archive.js';
import { nameTaken } from './untrusted-names.js';
import type { Merge3, MergeHistory } from './write-safely.js';
import type { ZipCodec } from './zip.js';

export interface SpaceListsMerge {
  /** The merged lists and notes by file name (without `.md`). */
  readonly lists: ReadonlyMap<string, string>;
  /** Conflict callouts added, by list ID. */
  readonly conflicts: ReadonlyMap<string, number>;
  /** Tasks this side had that the other side deleted (to this side's Trash). */
  readonly trashed: readonly TrashedTask[];
  /** Incoming tasks re-IDed because their ID was taken here: old → new. */
  readonly reIded: ReadonlyMap<string, string>;
  /** Lists gone in the merge (deleted on one side, unchanged on the other), by ID. */
  readonly deleted: readonly string[];
}

interface Entry {
  readonly name: string;
  readonly text: string;
}

/** Each list by its ID (`file:<name>` for one without, which Flint never writes in a space). */
/**
 * The list's ID as lists are matched: its frontmatter `id` when it has Flint's form (it comes from
 * other people's files, D-190 Q11), else `file:<name>`.
 */
export function listIdOf(name: string, text: string): string {
  const id = parseDocument(text).frontmatter?.id;
  return id !== null && id !== undefined && ID_PATTERN.test(id) ? id : `file:${name}`;
}

/** The IDs of all tasks in these lists. */
const tasksOf = (lists: ReadonlyMap<string, string>): Set<string> =>
  new Set([...lists.values()].flatMap((text) => [...taskIds(text)]));

function byId(lists: ReadonlyMap<string, string> | null): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const [name, text] of lists ?? []) {
    const id = listIdOf(name, text);
    if (!out.has(id)) out.set(id, { name, text });
  }
  return out;
}

/** The lists and notes of a space, merged (base null: the first meeting of the two sides). */
export function mergeSpaceLists(
  base: ReadonlyMap<string, string> | null,
  mine: ReadonlyMap<string, string>,
  theirs: ReadonlyMap<string, string>,
  context: ListsMergeContext,
  /** See `MergeHistory`. */
  history: {
    readonly known: ReadonlyMap<string, string> | null;
    readonly synced: ReadonlyMap<string, string> | null;
    readonly older: boolean;
  } | null = null,
): SpaceListsMerge {
  const b = byId(base);
  const m = byId(mine);
  const t = byId(theirs);
  const k = byId(history?.known ?? null);
  const s = byId(history?.synced ?? null);
  const ids = [...new Set([...m.keys(), ...t.keys()])].sort();
  const versions: ListVersions[] = [];
  const names = new Map<string, string>();
  const deleted: string[] = [];
  for (const id of ids) {
    const was = b.get(id);
    const ours = m.get(id);
    const their = t.get(id);
    // Gone on one side: deleted there if the other side left it as it was; else the edit wins.
    if (!their && ours && was) {
      if (ours.text === was.text) {
        deleted.push(id);
        continue;
      }
    }
    if (!ours && their && was) {
      if (their.text === was.text) {
        deleted.push(id);
        continue;
      }
    }
    versions.push({
      listId: id,
      // Deleted on one side and edited on the other: the edit wins and the whole list comes back,
      // as in personal sync (merged without a base, so its tasks don't read as deleted there).
      base: ours && their ? (was?.text ?? null) : null,
      mine: ours?.text ?? null,
      theirs: their?.text ?? null,
      known: ours && their ? (k.get(id)?.text ?? null) : null,
      synced: s.get(id)?.text ?? null,
    });
    // Its name: a rename on one side is taken; on both, this side's (the other's when this side is
    // only an older copy being brought up to date).
    const name =
      ours && their
        ? was && (ours.name === was.name || (history?.older && their.name !== was.name))
          ? their.name
          : ours.name
        : (ours ?? their)?.name;
    if (name !== undefined) names.set(id, name);
  }
  const merged = mergeLists(versions, context);
  // Names told apart in ID order: the same on every device.
  const taken = nameTaken();
  const lists = new Map<string, string>();
  for (const id of ids) {
    const text = merged.texts.get(id);
    const wanted = names.get(id);
    if (text === undefined || wanted === undefined) continue;
    let name = wanted;
    for (let n = 2; taken(name); n++) name = `${wanted} ${n}`;
    lists.set(name, text);
  }
  return {
    lists,
    conflicts: merged.conflicts,
    trashed: merged.trashed,
    reIded: merged.reIded,
    deleted,
  };
}

/** A bookkeeping file merged as a whole: this side's when it changed it, else the other side's. */
function mergeMeta(
  base: SpaceArchive | null,
  mine: SpaceArchive,
  theirs: SpaceArchive,
  /** The other copy's upload time (ms): its times are no later (the S3 review). */
  uploaded: number,
): Map<SpaceMetaName, string> {
  const out = new Map<SpaceMetaName, string>();
  for (const name of new Set([...mine.meta.keys(), ...theirs.meta.keys()])) {
    const ours = mine.meta.get(name);
    const their = theirs.meta.get(name);
    const was = base?.meta.get(name);
    // compat.json per device (the later `seen`) and the higher sync version: never a whole side's.
    // groups.json three ways by group ID (personal sync's rules).
    if (name === 'groups.json') {
      out.set(
        name,
        writeSpaceGroups(
          mergeSpaceGroups(
            was === undefined ? null : readSpaceGroups(was),
            readSpaceGroups(ours),
            readSpaceGroups(their),
          ),
        ),
      );
      continue;
    }
    // removed.json per list ID (the later record, D-190 Q15): both sides' lists taken out.
    if (name === 'removed.json' && ours !== undefined && their !== undefined) {
      out.set(
        name,
        writeSpaceRemoved(
          mergeSpaceRemoved(readSpaceRemoved(ours), readSpaceRemoved(their, uploaded)),
        ),
      );
      continue;
    }
    // people.json per address (the later report).
    if (name === 'people.json' && ours !== undefined && their !== undefined) {
      out.set(
        name,
        writeSpacePeople(mergeSpacePeople(readSpacePeople(ours), readSpacePeople(their, uploaded))),
      );
      continue;
    }
    if (name === 'compat.json' && ours !== undefined && their !== undefined) {
      out.set(
        name,
        writeSpaceCompat(mergeSpaceCompat(readSpaceCompat(ours), readSpaceCompat(their))),
      );
      continue;
    }
    const value = ours !== undefined && ours !== was ? ours : (their ?? ours);
    if (value !== undefined) out.set(name, value);
  }
  return out;
}

/**
 * `writeSafely`'s merge for a `.flintspace`: the three archives read (the other side's checked,
 * D-190 Q11), their lists merged, and written again. `context` names this device and the other
 * side for conflict callouts.
 */
export function spaceMerge3(
  codec: ZipCodec,
  context: ListsMergeContext,
  /** This member (their account's address): named in `items.json` for what changed here. */
  member?: string,
  /**
   * The tasks of which an old copy came back here while a write wasn't settled (D-211): those found
   * are added, and the caller keeps them until it is.
   */
  old: Set<string> = new Set(),
): Merge3 {
  return (baseBytes, mineBytes, theirsBytes, uploaded, history) => {
    const base = baseBytes === null ? null : readSpaceArchive(baseBytes, codec);
    const mine = readSpaceArchive(mineBytes, codec);
    const theirs = readSpaceArchive(theirsBytes, codec);
    // SYNC-02: a space a newer Flint raised is never merged or written by this one.
    checkSpaceVersion(theirs.meta.get('compat.json'));
    // Callouts name who wrote the other copy (04 §9): its last writer, by the name people.json
    // gives them, at its upload time.
    const writer = lastWriter(theirs.meta.get('compat.json'), context.mineDevice);
    const people = mergeSpacePeople(
      readSpacePeople(mine.meta.get('people.json')),
      readSpacePeople(theirs.meta.get('people.json'), uploaded),
    );
    // Who changed each list last on the other side (its items.json: the list's or one of its
    // tasks' latest change), and that person's device; the copy's last writer only when there's
    // no record (the preview: an idle member's upload was named in everyone's callouts).
    const theirItems = readSpaceItems(theirs.meta.get('items.json'));
    const compat = readSpaceCompat(theirs.meta.get('compat.json'));
    const changer = (listId: string): string | null => {
      const item = theirItems.get(listId);
      if (!item) return null;
      let best = item.t !== undefined && item.tp ? { t: item.t, p: item.tp } : null;
      for (const entry of item.tasks.values())
        if (entry.t !== undefined && entry.tp && (!best || entry.t > best.t))
          best = { t: entry.t, p: entry.tp };
      return best?.p.toLowerCase() ?? null;
    };
    const deviceOf = (address: string): string | null => {
      let best: { device: string; seen: number } | null = null;
      for (const [device, entry] of compat.devices) {
        if (device.toUpperCase() === context.mineDevice.toUpperCase()) continue;
        const person = typeof entry['person'] === 'string' ? entry['person'].toLowerCase() : '';
        const seen = Date.parse(entry.seen);
        if (person === address && (!best || seen > best.seen)) best = { device, seen };
      }
      return best?.device ?? null;
    };
    const nameOf = (address: string): string => people.get(address)?.name ?? address;
    const fallback = writer?.person ? nameOf(writer.person.toLowerCase()) : null;
    const named: ListsMergeContext = {
      ...context,
      combine: history?.combine ?? 'arrival',
      syncedUnseen: true,
      ...(writer && { when: () => conflictTime(new Date(uploaded)) }),
      theirsDevice: (listId) => {
        const address = changer(listId);
        return (
          (address !== null ? deviceOf(address) : null) ??
          writer?.device ??
          context.theirsDevice(listId)
        );
      },
      theirsPerson: (listId) => {
        const address = changer(listId);
        return address !== null ? nameOf(address) : fallback;
      },
    };
    const meta = mergeMeta(base, mine, theirs, uploaded);
    // D-190 Q15: a list a member took out of the space leaves every copy, whatever was edited
    // meanwhile (each other member keeps theirs, detached, so no edit is lost). Taken out before
    // the merge, so it never shapes the others' names or task IDs (the S3 review).
    const unshared = readSpaceRemoved(meta.get('removed.json'));
    const kept = (lists: ReadonlyMap<string, string>): Map<string, string> =>
      new Map([...lists].filter(([name, text]) => !unshared.has(listIdOf(name, text))));
    /** The copy known, without the tasks of which an old copy is back here (D-211). */
    const knownLists = ({ known, back }: MergeHistory): ReadonlyMap<string, string> => {
      if (!known) return new Map();
      const { lists } = readSpaceArchive(known, codec);
      if (!back) return lists;
      if (back.had) {
        const had = tasksOf(readSpaceArchive(back.had, codec).lists);
        const there = tasksOf(lists);
        for (const task of tasksOf(readSpaceArchive(back.now, codec).lists))
          if (there.has(task) && !had.has(task)) old.add(task);
      }
      if (old.size === 0) return lists;
      return new Map([...lists].map(([name, text]) => [name, withoutTasks(text, old)]));
    };
    const lists = mergeSpaceLists(
      base ? kept(base.lists) : null,
      kept(mine.lists),
      kept(theirs.lists),
      named,
      history
        ? {
            known: kept(knownLists(history)),
            synced: history.synced ? kept(readSpaceArchive(history.synced, codec).lists) : null,
            older: history.older === true,
          }
        : null,
    ).lists;
    // items.json: who created and changed what, for what the merged space still holds.
    const present = { lists: new Set<string>(), tasks: new Map<string, string>() };
    for (const [name, text] of lists) {
      const listId = listIdOf(name, text);
      present.lists.add(listId);
      for (const { task } of allTasks(parseDocument(text))) present.tasks.set(task.key, listId);
    }
    const items = mergeSpaceItems(
      base ? readSpaceItems(base.meta.get('items.json')) : null,
      readSpaceItems(mine.meta.get('items.json')),
      readSpaceItems(theirs.meta.get('items.json')),
      // An older copy being brought up to date: nothing in it was changed by this member.
      history?.older ? undefined : member,
      present,
    );
    if (items.size > 0 || meta.has('items.json')) meta.set('items.json', writeSpaceItems(items));
    return writeSpaceArchive({ lists, meta }, codec);
  };
}
