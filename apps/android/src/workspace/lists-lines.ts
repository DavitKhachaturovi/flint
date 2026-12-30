import type { Destination } from './side-files';
import { onlyKind } from './notes-view';
import type { ListsItem, ListSummary, ListsView } from './views';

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

/** How high things are on the screen, in px. */
export interface Sizes {
  /** A list or note. */
  readonly row: number;
  /** A group's name. */
  readonly head: number;
  /** A card's border and the room inside it, over its first row and under its last. */
  readonly edge: number;
  /** Between two cards. */
  readonly gap: number;
}

export interface Placed {
  readonly id: string;
  readonly top: number;
  readonly height: number;
}

/**
 * Where each line lies, and the cards behind them: one for a group, one for loose lists next to each
 * other. A card is known by its group, or by the group above it, so it stays the same one while
 * lists come and go: it grows and closes, it isn't another.
 */
export function layoutOf(
  lines: readonly Line[],
  { row, head, edge, gap }: Sizes,
): {
  readonly rows: readonly Placed[];
  readonly cards: readonly Placed[];
  readonly height: number;
} {
  const rows: Placed[] = [];
  const cards: Placed[] = [];
  let at = 0;
  let above = '';
  let start = 0;
  for (const line of lines) {
    if (line.first) {
      if (cards.length > 0) at += gap;
      start = at;
      at += edge;
    }
    const height = line.kind === 'group' ? head : row;
    rows.push({ id: line.id, top: at, height });
    at += height;
    if (line.kind === 'group') above = line.id;
    if (line.last) {
      at += edge;
      const grouped = line.kind === 'group' || line.group !== null;
      cards.push({ id: grouped ? above : `under:${above}`, top: start, height: at - start });
    }
  }
  return { rows, cards, height: at };
}

/** A place for a dragged list: in a group or among the loose, right after something, or first. */
export interface Slot {
  readonly group: string | null;
  readonly after: string | null;
}

/** Where that is among everything, also what isn't shown (MOB-18); null when it is gone. */
export function placeAt(view: ListsView, key: string, { group, after }: Slot): Destination | null {
  if (group !== null) {
    const into = view.items.find((item) => item.kind === 'group' && item.id === group);
    if (into?.kind !== 'group') return null;
    const lists = into.lists.filter(({ id }) => id !== key);
    const at = lists.findIndex(({ id }) => id === after);
    return after !== null && at < 0 ? null : { group, index: at + 1 };
  }
  const ids = view.items
    .map((item) => (item.kind === 'group' ? item.id : item.list.id))
    .filter((id) => id !== key);
  const at = after === null ? -1 : ids.indexOf(after);
  return after !== null && at < 0 ? null : { group: null, index: at + 1 };
}

/** The lists as they would be with one of them moved. */
function moved(view: ListsView, key: string, to: Destination): ListsView {
  const list = view.items
    .flatMap((item) => (item.kind === 'group' ? item.lists : [item.list]))
    .find(({ id }) => id === key);
  if (!list) return view;
  const items: ListsItem[] = view.items.flatMap((item): ListsItem[] =>
    item.kind === 'list'
      ? item.list.id === key
        ? []
        : [item]
      : [{ ...item, lists: item.lists.filter(({ id }) => id !== key) }],
  );
  if (to.group === null) items.splice(to.index, 0, { kind: 'list', list });
  return {
    ...view,
    items: items.map((item) =>
      item.kind === 'group' && item.id === to.group
        ? {
            ...item,
            lists: [...item.lists.slice(0, to.index), list, ...item.lists.slice(to.index)],
          }
        : item,
    ),
  };
}

/** A slot as the screen shows it while the list is over it: everything has made room already. */
export interface Drop {
  readonly slot: Slot;
  readonly lines: readonly Line[];
  /** Where the list comes to lie. */
  readonly top: number;
  /** The place at which this slot is the one: `top`, or lower down on a folded group's name. */
  readonly aim: number;
  /** The group it goes into, unless it is there already: it lights up. */
  readonly into: string | null;
  /** The group is folded: the list goes out of sight in it. */
  readonly folded: boolean;
}

/** Every place a list can be dropped at, from the top down; the one it has among them. */
export function dropsOf(
  view: ListsView,
  kind: 'tasks' | 'note',
  folded: readonly string[],
  key: string,
  sizes: Sizes,
): Drop[] {
  const shown = onlyKind(view, kind, true);
  const own =
    shown.items.find((item) => item.kind === 'group' && item.lists.some(({ id }) => id === key)) ??
    null;
  const from = own?.kind === 'group' ? own.id : null;
  const slots: Slot[] = [{ group: null, after: null }];
  for (const item of shown.items) {
    if (item.kind === 'list') {
      if (item.list.id !== key) slots.push({ group: null, after: item.list.id });
      continue;
    }
    if (folded.includes(item.id)) {
      // At its end, past what isn't shown.
      const all = view.items.find((each) => each.kind === 'group' && each.id === item.id);
      const last = all?.kind === 'group' ? all.lists.findLast(({ id }) => id !== key) : undefined;
      slots.push({ group: item.id, after: last?.id ?? null });
    } else {
      slots.push({ group: item.id, after: null });
      for (const { id } of item.lists) if (id !== key) slots.push({ group: item.id, after: id });
    }
    slots.push({ group: null, after: item.id });
  }
  return slots.flatMap((slot): Drop[] => {
    const to = placeAt(view, key, slot);
    if (!to) return [];
    const lines = linesOf(onlyKind(moved(view, key, to), kind, true), folded);
    const { rows } = layoutOf(lines, sizes);
    const hidden = slot.group !== null && folded.includes(slot.group);
    const top = rows.find(({ id }) => id === (hidden ? slot.group : key))?.top ?? 0;
    return [
      {
        slot,
        lines,
        top,
        aim: hidden ? top + (sizes.head + 2 * sizes.edge + sizes.gap) / 2 : top,
        into: slot.group === from ? null : slot.group,
        folded: hidden,
      },
    ];
  });
}

/** The nearest place; it changes only once another is clearly nearer, so nothing flickers. */
export function nearest(aims: readonly number[], at: number, now: number): number {
  'worklet';
  let best = now;
  let far = Math.abs((aims[now] ?? 0) - at) - 4;
  for (let i = 0; i < aims.length; i++) {
    const away = Math.abs((aims[i] ?? 0) - at);
    if (away < far) {
      best = i;
      far = away;
    }
  }
  return best;
}

/**
 * The one line that changed places while the others kept their order (Undo, Move to the top): it
 * travels past them. Null when nothing did, or everything (a sort).
 */
export function traveller(before: readonly string[], now: readonly string[]): string | null {
  const [old, kept] = [new Set(before), new Set(now)];
  const from = before.filter((id) => kept.has(id));
  const to = now.filter((id) => old.has(id));
  const at = from.findIndex((id, index) => id !== to[index]);
  if (at < 0) return null;
  // Two next to each other: the later one went up, or the earlier one down, which looks the same.
  const without = (ids: readonly string[], key: string): string =>
    ids.filter((id) => id !== key).join('\n');
  return (
    [from[at], to[at]].find((id) => id !== undefined && without(from, id) === without(to, id)) ??
    null
  );
}
