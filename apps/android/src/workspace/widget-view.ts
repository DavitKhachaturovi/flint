import { listToken } from '@flint/core/shorthand';
import { spaceLetter } from '../spaces/words';
import { dayStamp } from './side-files';
import type { TaskRow } from './views';
import type { Workspace } from './workspace';

/**
 * What the home screen's widgets show (MOB-22, docs/05 §8): Android draws them while Flint isn't
 * running, from this. Only titles of tasks and names of task lists are in it, never a note's text
 * (D-216), and with `hideReminderText` (REM-10) nothing of the tasks at all.
 */
export interface WidgetRow {
  /** Empty: it can't be ticked here, only opened in its list. */
  readonly key: string;
  readonly listId: string;
  readonly title: string;
  readonly priority: TaskRow['priority'];
  /** The list's name; empty in a widget of that list. */
  readonly list: string;
  /** The letter and name of its space, when it isn't one of your own lists (SPACE-03). */
  readonly letter: string;
  readonly space: string;
  /** `15:00`, or empty. */
  readonly reminder: string;
  readonly done: boolean;
}

export interface WidgetReminder extends WidgetRow {
  readonly at: number;
}

export interface WidgetList {
  readonly id: string;
  readonly name: string;
  /** As it is typed after `##`. */
  readonly token: string;
  readonly letter: string;
  readonly space: string;
  readonly open: number;
}

export interface WidgetSnapshot {
  readonly version: 1;
  readonly hidden: boolean;
  readonly today: {
    readonly open: number;
    /** Pinned and done today: an empty Today then says so. */
    readonly done: number;
    readonly rows: readonly WidgetRow[];
  };
  /** Today's and tomorrow's reminders, so that midnight needs no Flint. */
  readonly days: Readonly<Record<string, readonly WidgetReminder[]>>;
  /** Every task list, to choose one from; the names are needed even when texts are hidden. */
  readonly choices: readonly WidgetList[];
  /** The tasks of the lists that have a widget. */
  readonly lists: Readonly<Record<string, readonly WidgetRow[]>>;
}

/** As many rows as a widget gets: all of them go to Android's home screen in one message. */
export const ROWS = 40;
const TITLE = 160;

/** A key made up for a task that has no ID in its file yet: after a restart it means nothing. */
const lasting = (key: string): boolean => !key.slice(key.lastIndexOf('|') + 1).startsWith('~');

const rowOf = (task: TaskRow, list: string): WidgetRow => ({
  key: lasting(task.key) ? task.key : '',
  listId: task.listId,
  title: task.title.length > TITLE ? `${task.title.slice(0, TITLE)}…` : task.title,
  priority: task.priority,
  list,
  letter: task.space === undefined ? '' : spaceLetter(task.space),
  space: task.space ?? '',
  reminder: task.reminder && task.reminder.state !== 'off' ? task.reminder.label : '',
  done: task.done,
});

const remindersOn = (flint: Workspace, now: Date): readonly WidgetReminder[] =>
  flint
    .todayView(now)
    .reminders.slice(0, ROWS)
    .map((task) => ({ ...rowOf(task, task.listName), at: task.reminder?.at ?? 0 }));

export function widgetSnapshot(
  flint: Workspace,
  /** The lists that have a widget. */
  placed: readonly string[],
  now: Date,
  hidden = false,
): WidgetSnapshot {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const today = flint.todayView(now);
  const choices = flint.summaries().flatMap(({ id, name, mode, open, space }) =>
    mode === 'tasks'
      ? [
          {
            id,
            name,
            token: listToken(name),
            open,
            letter: space ? spaceLetter(space) : '',
            space: space ?? '',
          },
        ]
      : [],
  );
  // (Inbox first, then your own lists, then those of spaces: as `##` has them.)
  const order = new Map(flint.listInfos().map(({ id }, index) => [id, index]));
  choices.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const lists: Record<string, readonly WidgetRow[]> = {};
  for (const id of new Set(placed)) {
    const list = flint.list(id, now);
    if (list?.mode !== 'tasks') continue;
    lists[id] = hidden
      ? []
      : list.items
          .flatMap((item) => (item.kind === 'task' && !item.task.done ? [item.task] : []))
          .slice(0, ROWS)
          .map((task) => ({
            ...rowOf(task, ''),
            ...(list.readOnly !== null && { key: '' }),
          }));
  }
  return {
    version: 1,
    hidden,
    today: {
      open: today.open,
      done: today.pinned.filter(({ done }) => done).length,
      rows: hidden
        ? []
        : today.pinned
            .filter(({ done }) => !done)
            .slice(0, ROWS)
            .map((task) => rowOf(task, task.listName)),
    },
    days: hidden
      ? {}
      : {
          [dayStamp(now)]: remindersOn(flint, now),
          [dayStamp(tomorrow)]: remindersOn(flint, tomorrow),
        },
    choices,
    lists,
  };
}
