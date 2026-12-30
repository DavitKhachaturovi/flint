import {
  getBody,
  isCompletedStatus,
  serializeDocument,
  type FlintDocument,
  type Priority,
  type TaskNode,
} from '@flint/core';
import { titlePlain } from '@flint/core/markdown';
import { taskLabel } from '@flint/core/shorthand';
import { atDefaultTime, describeTime, toDate } from '@flint/core/time';
import { capturedLabel } from './names';

/** What the phone's screens show (MOB-04 to MOB-06), made from the files; nothing here is kept. */
export interface TaskRow {
  readonly key: string;
  readonly listId: string;
  readonly listName: string;
  /** The space's name, when it isn't one of your own lists (SPACE-11): its letter shows. */
  readonly space?: string;
  /** The title as shown: without markdown, or a label for an untitled task (D-45). */
  readonly title: string;
  /** The title as it is in the file: what editing it starts from (LIST-02, MOB-14). */
  readonly source: string;
  readonly priority: Priority | null;
  readonly done: boolean;
  /** When it was completed, `09:12` today, else empty. */
  readonly doneAt: number | null;
  readonly pinned: boolean;
  /** `off`: turned off (REM-12). */
  readonly reminder: {
    readonly label: string;
    readonly at: number;
    readonly state: 'on' | 'overdue' | 'off';
  } | null;
  readonly body: string;
  readonly images: number;
  /** A picture waiting in Inbox rarely has a telling title: when it was captured, `captured 08:41`. */
  readonly captured: string | null;
  /** When Flint first saw it, `2026-03-10T11:20`; for sorting by date added (TASK-08). */
  readonly added: string;
  /** A subtask has none of its own (TASK-04: one level). */
  readonly isSubtask: boolean;
  readonly subtasks: readonly TaskRow[];
}

export type ListItem =
  | { readonly kind: 'task'; readonly task: TaskRow }
  /** Anything in the file that isn't a task: shown, never edited (TASK-15). */
  | { readonly kind: 'text' | 'heading'; readonly text: string };

export interface ListView {
  readonly id: string;
  readonly name: string;
  readonly mode: 'tasks' | 'note';
  readonly readOnly: string | null;
  readonly open: number;
  readonly items: readonly ListItem[];
  readonly completed: readonly TaskRow[];
  readonly noteText: string | null;
  /** NOTE-11: a locked note, and whether it is open now; closed, there is no text here. */
  readonly locked?: 'closed' | 'open';
}

export interface TodayView {
  /** Open pinned tasks in Today's order, then the pinned ones done, until the day changes. */
  readonly pinned: readonly TaskRow[];
  readonly open: number;
  readonly high: readonly TaskRow[];
  /** The next reminder still to come today. */
  readonly next: TaskRow | null;
  /** The ones after it, soonest first (MOB-14). */
  readonly later: readonly TaskRow[];
  readonly remindersLeft: number;
  /** All of today's reminders that are on, soonest first, passed and done ones too (MOB-20). */
  readonly reminders: readonly TaskRow[];
  readonly overdue: readonly TaskRow[];
  readonly progress: { readonly done: number; readonly total: number };
  /** Unfinished tasks pinned before today, until the question is answered (TODAY-02). */
  readonly rollover: readonly TaskRow[];
}

export interface ListSummary {
  readonly id: string;
  readonly name: string;
  readonly mode: 'tasks' | 'note';
  readonly open: number;
  readonly quick: boolean;
  /** NOTE-11: a locked note. */
  readonly locked?: true;
  /** For Recently edited and Created (LIST-06), newest first. */
  readonly edited: number;
  readonly created: string;
  /** The space's name, when it isn't your own (SPACE-11). */
  readonly space?: string;
}

export type ListsSort = 'manual' | 'edited' | 'created';
export type TaskSort = 'priority' | 'reminder' | 'added';

const RANK = { high: 0, medium: 1, low: 2 } as const;

/** TASK-08: a temporary order; the file's stays. What a task lacks sorts last, ties as in the file. */
export function sortTasks(tasks: readonly TaskRow[], by: TaskSort): TaskRow[] {
  const rank = ({ priority }: TaskRow): number => (priority ? RANK[priority] : 3);
  return [...tasks].sort((a, b) =>
    by === 'priority'
      ? rank(a) - rank(b)
      : by === 'reminder'
        ? (a.reminder?.at ?? Infinity) - (b.reminder?.at ?? Infinity) || 0
        : b.added.localeCompare(a.added),
  );
}

export type ListsItem =
  | { readonly kind: 'list'; readonly list: ListSummary }
  | {
      readonly kind: 'group';
      readonly id: string;
      readonly name: string;
      readonly lists: readonly ListSummary[];
      /** How many of the other kind it has, where only one kind is shown (MOB-18). */
      readonly others?: number;
    };

export interface ListsView {
  readonly items: readonly ListsItem[];
  readonly quick: readonly ListSummary[];
  readonly trash: number;
}

export interface TrashItem {
  readonly file: string;
  readonly kind: 'task' | 'list' | 'note';
  readonly title: string;
  readonly from: string | null;
  /** How many tasks a list has. */
  readonly tasks: number | null;
  readonly at: number;
  /** The space it was in, when it isn't your own (SPACE-04). */
  readonly space?: string;
}

const IMAGE = /!\[[^\]\n]*\]\([^)\n]+\)/g;

/** Whose a row is. `prefix`: what tells its tasks from those of a list with the same ones. */
export interface Home {
  readonly listId: string;
  readonly listName: string;
  readonly space?: string;
  readonly prefix?: string;
}

export function taskRow(
  task: TaskNode,
  { prefix = '', ...home }: Home,
  now: Date,
  added: (key: string) => string | null = () => null,
  isSubtask = false,
): TaskRow {
  const { line } = task;
  const body = getBody(task);
  const done = isCompletedStatus(line.status);
  const reminder = line.fields.reminder ? atDefaultTime(line.fields.reminder.value) : null;
  const at = reminder ? toDate(reminder).getTime() : 0;
  const completion = line.fields.completion?.value.value;
  const images = body.match(IMAGE)?.length ?? 0;
  const first = added(task.key) ?? '';
  return {
    key: prefix + task.key,
    ...home,
    title: taskLabel(titlePlain(line.title.trim()), body, 400),
    source: line.title.trim(),
    priority: line.fields.priority?.value ?? null,
    done,
    doneAt: done && completion ? toDate(completion).getTime() : null,
    pinned: line.fields.pinned !== undefined,
    reminder: reminder
      ? {
          label: describeTime(reminder, now),
          at,
          state: line.fields.muted ? 'off' : !done && at <= now.getTime() ? 'overdue' : 'on',
        }
      : null,
    body,
    images,
    captured: images > 0 && home.listId === 'inbox' ? capturedLabel(first, now) : null,
    added: first,
    isSubtask,
    subtasks: task.children.flatMap((child) =>
      child.kind === 'task' ? [taskRow(child, { prefix, ...home }, now, added, true)] : [],
    ),
  };
}

/** A note's text without Flint's header. */
export const HEADER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

export function listView(
  document: FlintDocument,
  list: Pick<ListView, 'id' | 'name' | 'mode' | 'readOnly'>,
  now: Date,
  added?: (key: string) => string | null,
  prefix = '',
): ListView {
  if (list.mode === 'note')
    return {
      ...list,
      open: 0,
      items: [],
      completed: [],
      noteText: serializeDocument(document).replace(HEADER, ''),
    };
  const home = { listId: list.id, listName: list.name, prefix };
  const items: ListItem[] = [];
  const completed: TaskRow[] = [];
  let below = false;
  for (const block of document.blocks) {
    if (block.kind === 'task') {
      const task = taskRow(block, home, now, added);
      if (below) completed.push(task);
      else items.push({ kind: 'task', task });
      continue;
    }
    below ||= block.completedHeading;
    if (below) continue;
    let text: string[] = [];
    const flush = (): void => {
      const joined = text.join('\n').trim();
      if (joined !== '') items.push({ kind: 'text', text: joined });
      text = [];
    };
    for (const { text: line } of block.lines) {
      const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line)?.[1];
      if (heading === undefined) text.push(line);
      else {
        flush();
        items.push({ kind: 'heading', text: heading.trim() });
      }
    }
    flush();
  }
  const open = items.filter((item) => item.kind === 'task' && !item.task.done).length;
  return { ...list, open, items, completed, noteText: null };
}
