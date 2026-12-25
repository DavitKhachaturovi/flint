import { fromDate } from '@flint/core/time';
import {
  cancelReminder,
  scheduledReminders,
  scheduleReminder,
  takeReminderActions,
  type ScheduledReminder,
} from '../modules/flint-reminders';
import type { Workspace } from './workspace/workspace';

/** MOB-08: Snooze on a notification, the same length as the native side's. */
const SNOOZE_MS = 15 * 60_000;

/**
 * What was done from notifications while Flint wasn't looking, applied to the tasks: Done completes,
 * Snooze moves the reminder (whole minutes, never shorter than asked, REM-05). A task that is gone
 * or done meanwhile stays as it is.
 */
export async function applyReminderActions(flint: Workspace): Promise<void> {
  for (const { id, action, at } of takeReminderActions()) {
    const when = new Date(at);
    if (action === 'done') await flint.setDone(id, true, when);
    else {
      const until = new Date(Math.ceil((at + SNOOZE_MS) / 60_000) * 60_000);
      const task = flint.task(id, when);
      if (task && !task.done) await flint.setReminder(id, fromDate(until), when);
    }
  }
}

/** Android's alarms are made the same as the lists' reminders: new, changed and gone ones. */
export function syncReminders(flint: Workspace, now: Date): void {
  const wanted = new Map(
    flint
      .reminders(now)
      .map(({ key, at, title, listName, priority }): [string, ScheduledReminder] => {
        const { hour, minute } = fromDate(new Date(at));
        const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
        const text = priority ? `${time} · ${priority} priority` : time;
        return [key, { id: key, at, title, text, list: listName }];
      }),
  );
  for (const old of scheduledReminders()) {
    const next = wanted.get(old.id);
    if (!next) cancelReminder(old.id);
    else if (
      next.at === old.at &&
      next.title === old.title &&
      next.text === old.text &&
      next.list === old.list
    )
      wanted.delete(old.id);
  }
  for (const reminder of wanted.values()) scheduleReminder(reminder);
}
