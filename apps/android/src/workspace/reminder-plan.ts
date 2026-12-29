import { fromDate } from '@flint/core/time';
import type { RingingTask, Workspace } from './workspace';

/** A reminder as Android has it: what its notification says, and when. */
export interface Alarm {
  readonly id: string;
  readonly at: number;
  readonly title: string;
  /** The line under the title. */
  readonly text: string;
  readonly list: string;
}

export interface ReminderPlan {
  readonly schedule: readonly Alarm[];
  readonly cancel: readonly string[];
  /** Notifications to take away: their task is done, gone, or rings at another time. */
  readonly clear: readonly string[];
}

const two = (value: number): string => String(value).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `hideText` (REM-10): nothing of the task shows in the notification. */
function alarmOf(
  { key: id, at, title, listName: list, priority }: RingingTask,
  hideText: boolean,
  missed: Date | null = null,
): Alarm {
  if (hideText) return { id, at, title: 'Flint reminder', text: '', list: '' };
  const { day, month, hour, minute } = fromDate(new Date(at));
  const today = missed === null || missed.toDateString() === new Date(at).toDateString();
  const time = `${today ? '' : `${day} ${MONTHS[month - 1] ?? ''} `}${two(hour)}:${two(minute)}`;
  const parts = [
    ...(missed ? ['Missed'] : []),
    time,
    ...(priority ? [`${priority} priority`] : []),
  ];
  return { id, at, title, text: parts.join(' · '), list };
}

/** What this phone has taken care of, kept between starts; harmless to lose. */
export interface Rung {
  /** Reminders from before this are no miss of this phone's: its first start, or its sync's. */
  readonly since: number;
  /** The account it synced with then. */
  readonly account: string | null;
  readonly lists: readonly string[];
  /** Task ID → the time Android was given for it, or it was shown for. */
  readonly times: Readonly<Record<string, number>>;
}

/** Shown this much after its time, a reminder says that it was missed (as on the PC). */
const LATE_MS = 2 * 60_000;

/**
 * REM-07: reminders whose time had passed before this phone knew of them, a task from another device
 * that arrived too late: shown now, once. By the PC's rules (D-198): not what passed before Flint's
 * first start or its sync's here, nor in a list that has only just arrived; Today's Overdue has those.
 */
export function missedReminders(
  flint: Workspace,
  before: Rung | undefined,
  account: string | null,
  now: Date,
  hideText = false,
): { readonly show: readonly Alarm[]; readonly rung: Rung } {
  const fresh = !before || before.account !== account;
  const since = fresh ? now.getTime() : before.since;
  const known = new Set(before?.lists);
  const times: Record<string, number> = {};
  const show: Alarm[] = [];
  for (const task of flint.withReminders(now)) {
    const { key, at, listId, off } = task;
    times[key] = at;
    const mine = before?.times[key] === at || at < since || (before && !known.has(listId));
    // Still to come, it rings by its alarm. Off or done when it passed, it is used up (D-66).
    if (mine || off || at > now.getTime()) continue;
    show.push(alarmOf(task, hideText, now.getTime() - at > LATE_MS ? now : null));
  }
  const lists = flint.listInfos().map(({ id }) => id);
  return { show, rung: { since, account, lists, times } };
}

const same = (a: Alarm, b: Alarm): boolean =>
  a.at === b.at && a.title === b.title && a.text === b.text && a.list === b.list;

/**
 * MOB-08: what to change so that Android's alarms and notifications are the lists' reminders. One
 * that is due stays: Android may be about to ring it, or its notification waits for an answer.
 */
export function planReminders(
  flint: Workspace,
  scheduled: readonly Alarm[],
  shown: readonly string[],
  now: Date,
  /** REM-10: nothing of the task shows in a notification. */
  hideText = false,
): ReminderPlan {
  const wanted = new Map(
    flint.reminders(now).map((task): [string, Alarm] => [task.key, alarmOf(task, hideText)]),
  );
  const due = (id: string): boolean => flint.task(id, now)?.reminder?.state === 'overdue';
  const known = new Map(scheduled.map((alarm) => [alarm.id, alarm]));
  // Long due and still waiting: Android dropped its alarm (Force stop). Set again, it rings now.
  const dropped = scheduled.filter(({ id, at }) => due(id) && now.getTime() - at > LATE_MS);
  return {
    schedule: [
      ...[...wanted.values()].filter((alarm) => {
        const old = known.get(alarm.id);
        return !old || !same(old, alarm);
      }),
      ...dropped.filter(({ id }) => !wanted.has(id)),
    ],
    cancel: scheduled.map(({ id }) => id).filter((id) => !wanted.has(id) && !due(id)),
    clear: shown.filter((id) => !due(id)),
  };
}
