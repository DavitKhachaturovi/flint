import { fromDate } from '@flint/core/time';
import {
  cancelReminder,
  clearReminder,
  scheduledReminders,
  scheduleReminder,
  shownReminders,
  takeReminderActions,
} from '../modules/flint-reminders';
import { appState } from './app-state';
import { planReminders } from './workspace/reminder-plan';
import type { Workspace } from './workspace/workspace';

/**
 * What was done from notifications while Flint wasn't looking, applied to the tasks: Done completes,
 * Snooze moves the reminder (whole minutes, never shorter than asked, REM-05). A task that is gone
 * or done meanwhile stays as it is.
 */
export async function applyReminderActions(flint: Workspace): Promise<void> {
  for (const { id, action, at, until: rings } of takeReminderActions()) {
    const when = new Date(at);
    if (action === 'done') await flint.setDone(id, true, when);
    else {
      const until = new Date(Math.ceil((rings || at + 15 * 60_000) / 60_000) * 60_000);
      const task = flint.task(id, when);
      if (task && !task.done) await flint.setReminder(id, fromDate(until), when);
    }
  }
}

/** Android's alarms and notifications are made the same as the lists' reminders. */
export function syncReminders(flint: Workspace, now: Date): void {
  const plan = planReminders(
    flint,
    scheduledReminders(),
    shownReminders(),
    now,
    appState().hideReminderText ?? false,
  );
  plan.cancel.forEach(cancelReminder);
  plan.clear.forEach(clearReminder);
  plan.schedule.forEach(scheduleReminder);
}
