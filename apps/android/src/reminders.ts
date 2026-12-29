import { fromDate } from '@flint/core/time';
import {
  cancelReminder,
  clearReminder,
  scheduledReminders,
  scheduleReminder,
  shownReminders,
  takeReminderActions,
} from '../modules/flint-reminders';
import { appState, saveAppState } from './app-state';
import { missedReminders, planReminders } from './workspace/reminder-plan';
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

/**
 * Android's alarms and notifications are made the same as the lists' reminders; one that arrived too
 * late to ring shows now (REM-07). `account`: the one Flint syncs with.
 */
export function syncReminders(flint: Workspace, account: string | null, now: Date): void {
  const { hideReminderText: hideText = false, rung: before } = appState();
  const plan = planReminders(flint, scheduledReminders(), shownReminders(), now, hideText);
  plan.cancel.forEach(cancelReminder);
  plan.clear.forEach(clearReminder);
  plan.schedule.forEach(scheduleReminder);
  const { show, rung } = missedReminders(flint, before, account, now, hideText);
  // (A time that has passed rings at once.)
  show.forEach(scheduleReminder);
  if (JSON.stringify(rung) !== JSON.stringify(before)) saveAppState({ rung });
}
