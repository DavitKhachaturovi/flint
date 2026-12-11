/**
 * SPACE-02 (docs/04 §7, §9): a space's groups, `groups.json`: `{ "flint": 1, "groups": [ { "id",
 * "name", "lists": ["<list ID>", …] } ] }`, made from the space's sidebar on each device and put
 * back into it. Every group in a space is shared (no choosing, unlike personal sync's). Merged
 * three ways by group ID with personal sync's rules (D-161 Q3): a group deleted on one side and
 * unchanged on the other goes (its lists stay, ungrouped); otherwise a renamed name is taken (both
 * renamed: this side's) and members merge (what either side added, minus what either removed).
 * Names come from other people's Flint (Q11): plain text only, as a group name may be; IDs only in
 * Flint's form.
 */
import { ID_PATTERN } from '../format/fields.js';
import { mergeMembers, sameMembers } from '../sync/engine.js';
import { isSafeLabel } from './untrusted-names.js';

export interface SpaceGroup {
  readonly id: string;
  readonly name: string;
  readonly lists: readonly string[];
}

/** At most this many characters in a group name read from someone else's file. */
const NAME_MAX = 120;

/** Reads `groups.json` (missing or unreadable: no groups); a malformed group is left out. */
export function readSpaceGroups(source: string | undefined): SpaceGroup[] {
  let data: unknown;
  try {
    data = source === undefined ? null : JSON.parse(source);
  } catch {
    return [];
  }
  const groups =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['groups'] : null;
  if (!Array.isArray(groups)) return [];
  const out: SpaceGroup[] = [];
  const seen = new Set<string>();
  for (const value of groups) {
    if (typeof value !== 'object' || value === null) continue;
    const { id, name, lists } = value as Record<string, unknown>;
    if (typeof id !== 'string' || !ID_PATTERN.test(id) || seen.has(id)) continue;
    if (typeof name !== 'string' || name.trim() === '' || name.length > NAME_MAX) continue;
    if (!isSafeLabel(name)) continue;
    const members = Array.isArray(lists)
      ? [
          ...new Set(
            lists.filter(
              (list): list is string => typeof list === 'string' && ID_PATTERN.test(list),
            ),
          ),
        ]
      : [];
    seen.add(id);
    out.push({ id, name, lists: members });
  }
  return out;
}

export function writeSpaceGroups(groups: readonly SpaceGroup[]): string {
  return `${JSON.stringify(
    { flint: 1, groups: groups.map(({ id, name, lists }) => ({ id, name, lists: [...lists] })) },
    null,
    2,
  )}\n`;
}

const changed = (group: SpaceGroup, base: SpaceGroup): boolean =>
  group.name !== base.name || !sameMembers(group.lists, base.lists);

/** Three-way merge of a space's groups (this side's order first, then the other side's new ones). */
export function mergeSpaceGroups(
  base: readonly SpaceGroup[] | null,
  mine: readonly SpaceGroup[],
  theirs: readonly SpaceGroup[],
): SpaceGroup[] {
  const baseById = new Map((base ?? []).map((group) => [group.id, group]));
  const theirsById = new Map(theirs.map((group) => [group.id, group]));
  const mineById = new Map(mine.map((group) => [group.id, group]));
  const out: SpaceGroup[] = [];
  for (const id of [...new Set([...mineById.keys(), ...theirsById.keys()])]) {
    const b = baseById.get(id);
    const m = mineById.get(id);
    const t = theirsById.get(id);
    if (m && t) {
      out.push({
        id,
        name: b && m.name === b.name ? t.name : m.name,
        lists: mergeMembers(b?.lists ?? [], m.lists, t.lists),
      });
    } else if (m) {
      // Not in theirs: deleted there when it was there unchanged; else new here, or changed here.
      if (!(b && !changed(m, b))) out.push(m);
    } else if (t) {
      if (!(b && !changed(t, b))) out.push(t);
    }
  }
  // A list in two groups (each side moved it into another): the first group keeps it.
  const placed = new Set<string>();
  return out.map((group) => {
    const lists = group.lists.filter((list) => !placed.has(list));
    for (const list of lists) placed.add(list);
    return { ...group, lists };
  });
}
