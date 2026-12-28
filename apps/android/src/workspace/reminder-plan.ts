import { fromDate } from '@flint/core/time';
import type { Workspace } from './workspace';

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
    flint.reminders(now).map(({ key, at, title, listName, priority }): [string, Alarm] => {
      const { hour, minute } = fromDate(new Date(at));
      const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      const text = priority ? `${time} · ${priority} priority` : time;
      return [
        key,
        hideText
          ? { id: key, at, title: 'Flint reminder', text: '', list: '' }
          : { id: key, at, title, text, list: listName },
      ];
    }),
  );
  const due = (id: string): boolean => flint.task(id, now)?.reminder?.state === 'overdue';
  const known = new Map(scheduled.map((alarm) => [alarm.id, alarm]));
  return {
    schedule: [...wanted.values()].filter((alarm) => {
      const old = known.get(alarm.id);
      return !old || !same(old, alarm);
    }),
    cancel: scheduled.map(({ id }) => id).filter((id) => !wanted.has(id) && !due(id)),
    clear: shown.filter((id) => !due(id)),
  };
}
