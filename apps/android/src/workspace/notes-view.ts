import { noteBlocks, type Block } from './note-blocks';
import type { ListsSort, ListSummary, ListsView } from './views';

/**
 * MOB-18: Lists has the task lists, Notes the notes. A group with both is on both tabs, each with
 * its own kind; a group with only the other kind isn't shown, an empty one is on both. In the edit
 * mode every group is there, to be dropped into (MOB-19).
 */
export function onlyKind(view: ListsView, kind: 'tasks' | 'note', everyGroup = false): ListsView {
  return {
    ...view,
    quick: kind === 'note' ? view.quick : [],
    items: view.items.flatMap((item): ListsView['items'] => {
      if (item.kind === 'list') return item.list.mode === kind ? [item] : [];
      const lists = item.lists.filter(({ mode }) => mode === kind);
      const others = item.lists.length - lists.length;
      return everyGroup || lists.length > 0 || others === 0 ? [{ ...item, lists, others }] : [];
    }),
  };
}

/** Every list or note in it, for "All" (MOB-19): quick notes and those in folded groups too. */
export const idsOf = (view: ListsView): string[] =>
  [
    ...view.quick,
    ...view.items.flatMap((item) => (item.kind === 'group' ? item.lists : [item.list])),
  ].map(({ id }) => id);

/** The filter over the cards: every note, the quick ones, or a group's. */
export type NotesFilter = 'all' | 'quick' | { readonly group: string };

/** The groups that have notes, for the filter. */
export const noteGroups = (view: ListsView): { readonly id: string; readonly name: string }[] =>
  onlyKind(view, 'note').items.flatMap((item) =>
    item.kind === 'group' && item.lists.length > 0 ? [{ id: item.id, name: item.name }] : [],
  );

export interface CardNote {
  readonly list: ListSummary;
  readonly group: string | null;
}

/** The cards' rows, two notes in each, under their months. */
export type CardRow =
  | { readonly kind: 'month'; readonly id: string; readonly name: string }
  | { readonly kind: 'pair'; readonly id: string; readonly notes: readonly CardNote[] };

const monthName = (date: Date, now: Date): string =>
  date.toLocaleDateString('en-GB', {
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });

/** A note's day for its order: when it was last changed, or made when sorted so (LIST-06). */
const dayOf = (list: ListSummary, sort: ListsSort): Date => {
  const made = new Date(list.created);
  return sort === 'created' && !Number.isNaN(made.getTime()) ? made : new Date(list.edited);
};

/** Notes by month, the newest first; my own order has no months, so it reads as last changed. */
export function cardRows(
  view: ListsView,
  filter: NotesFilter,
  sort: ListsSort,
  now: Date,
): CardRow[] {
  const notes = onlyKind(view, 'note');
  const all: CardNote[] = [
    ...notes.quick.map((list) => ({ list, group: null })),
    ...notes.items.flatMap((item): CardNote[] =>
      item.kind === 'group'
        ? item.lists.map((list) => ({ list, group: item.id }))
        : [{ list: item.list, group: null }],
    ),
  ];
  const shown = all
    .filter(({ list, group }) =>
      filter === 'all' ? true : filter === 'quick' ? list.quick : group === filter.group,
    )
    .map((note) => ({ note, day: dayOf(note.list, sort) }))
    .sort((a, b) => b.day.getTime() - a.day.getTime());
  const rows: CardRow[] = [];
  let month = '';
  let pair: CardNote[] = [];
  const flush = (): void => {
    if (pair.length > 0)
      rows.push({ kind: 'pair', id: pair.map(({ list }) => list.id).join('+'), notes: pair });
    pair = [];
  };
  for (const { note, day } of shown) {
    const name = monthName(day, now);
    if (name !== month) {
      flush();
      month = name;
      rows.push({ kind: 'month', id: `month:${name}`, name });
    }
    pair.push(note);
    if (pair.length === 2) flush();
  }
  flush();
  return rows;
}

/** `today`, `yesterday`, `28 Dec`; with its year when that isn't this one. */
export function dayLabel(list: ListSummary, sort: ListsSort, now: Date): string {
  const day = dayOf(list, sort);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.ceil((midnight - day.getTime()) / 86_400_000);
  if (days <= 1) return days <= 0 ? 'today' : 'yesterday';
  return day.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(day.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

const words = (block: Block): string =>
  'spans' in block
    ? block.spans
        .map(({ text }) => text)
        .join('')
        .trim()
    : '';

/** A note for a card or a row: its start, and its checkboxes, all of them. */
export interface NoteStart {
  readonly text: string;
  readonly boxes: number;
  readonly checked: number;
}

/** Enough for a card; a long note isn't read whole for it. */
const START = 1_200;
const BOX = /^[ \t]*[-*+] \[([ xX])\] /gm;

export function noteStart(text: string): NoteStart {
  const boxes = [...text.matchAll(BOX)];
  return {
    text: text.trimStart().slice(0, START),
    boxes: boxes.length,
    checked: boxes.filter(([, mark]) => mark !== ' ').length,
  };
}

/**
 * The line under a note's name in Compact: a checklist's progress, else its first sentence (a
 * heading only when there is nothing else), else what it has.
 */
export function noteLine(start: NoteStart): string {
  const blocks = noteBlocks(start.text);
  const boxes = blocks.filter((block) => block.kind === 'item' && typeof block.mark === 'object');
  if (boxes.length > 1 && boxes.length * 2 > blocks.length)
    return `${start.checked} of ${start.boxes} done`;
  const text = blocks.find((block) => block.kind !== 'heading' && words(block) !== '');
  if (text) return words(text);
  const heading = blocks.find((block) => words(block) !== '');
  if (heading) return words(heading);
  const file = blocks.find((block) => block.kind === 'file');
  if (file?.kind === 'file') return file.type === 'image' ? 'a picture' : file.name;
  return blocks.some((block) => block.kind === 'code') ? 'code' : 'empty';
}
