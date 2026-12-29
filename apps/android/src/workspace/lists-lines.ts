import type { Destination } from './side-files';
import type { ListSummary, ListsView } from './views';

/** A line of the screen: a group's header or a list, at the top or the end of its card. */
export type Line = { readonly first: boolean; readonly last: boolean } & (
  | {
      readonly kind: 'group';
      readonly id: string;
      readonly name: string;
      readonly count: number;
      /** What it has of the kind that isn't shown here: "Only lists so far" (MOB-19). */
      readonly others: number;
      readonly closed: boolean;
    }
  | {
      readonly kind: 'list';
      readonly id: string;
      readonly list: ListSummary;
      readonly group: string | null;
    }
);

/** The groups, and the loose lists between them, as lines (LIST-05: one order for both). */
export function linesOf(view: ListsView, folded: readonly string[]): Line[] {
  const lines: Line[] = [];
  view.items.forEach((item, at) => {
    if (item.kind === 'list') {
      const [before, after] = [view.items[at - 1], view.items[at + 1]];
      lines.push({
        kind: 'list',
        id: item.list.id,
        list: item.list,
        group: null,
        first: before?.kind !== 'list',
        last: after?.kind !== 'list',
      });
      return;
    }
    const closed = folded.includes(item.id);
    const lists = closed ? [] : item.lists;
    lines.push({
      kind: 'group',
      id: item.id,
      name: item.name,
      count: item.lists.length,
      others: item.others ?? 0,
      closed,
      first: true,
      last: lists.length === 0,
    });
    lists.forEach((list, index) =>
      lines.push({
        kind: 'list',
        id: list.id,
        list,
        group: item.id,
        first: false,
        last: index === lists.length - 1,
      }),
    );
  });
  return lines;
}

/**
 * Where a list dropped at a line goes: into the group of the line above it, else among the loose.
 * `view` has every list and note, the lines may be only one kind (MOB-18): it lands right after the
 * line above it, whatever of the other kind is between.
 */
export function dropPlace(
  view: ListsView,
  lines: readonly Line[],
  key: string,
  to: number,
): Destination {
  const above = lines.filter(({ id }) => id !== key)[to - 1];
  if (!above) return { group: null, index: 0 };
  if (above.kind === 'group') {
    const group = view.items.find((item) => item.kind === 'group' && item.id === above.id);
    const count = group?.kind === 'group' ? group.lists.length : 0;
    return { group: above.id, index: above.closed ? count : 0 };
  }
  if (above.group !== null) {
    const group = view.items.find((item) => item.kind === 'group' && item.id === above.group);
    const lists = group?.kind === 'group' ? group.lists.filter(({ id }) => id !== key) : [];
    return { group: above.group, index: lists.findIndex(({ id }) => id === above.id) + 1 };
  }
  const items = view.items.filter((item) => item.kind === 'group' || item.list.id !== key);
  return {
    group: null,
    index: items.findIndex((item) => item.kind === 'list' && item.list.id === above.id) + 1,
  };
}

/**
 * The group that lights up while a list is dragged: the one it would go into, if that isn't its own
 * already (MOB-19). A group can't go into another.
 */
export function groupUnder(
  view: ListsView,
  lines: readonly Line[],
  key: string,
  to: number,
): string | null {
  const line = lines.find(({ id }) => id === key);
  if (line?.kind !== 'list') return null;
  const { group } = dropPlace(view, lines, key, to);
  return group === line.group ? null : group;
}
