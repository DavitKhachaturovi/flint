import { BackgroundTaskResult, registerTaskAsync, unregisterTaskAsync } from 'expo-background-task';
import { defineTask, isTaskRegisteredAsync } from 'expo-task-manager';
import { openFlint } from '../open-flint';
import { applyReminderActions, syncReminders } from '../reminders';
import { showNow, takeWithNoScreen } from '../widgets';

/** Android's shortest, and only as it allows (MOB-13); it waits for a network by itself. */
const EVERY_MINUTES = 15;
const TASK = 'flint-sync';

// Defined whenever the app's code is loaded: Android may start it with no screen.
defineTask(TASK, async () => {
  try {
    const { workspace, sync, spaces, started, lookAtNetwork } = await openFlint();
    lookAtNetwork();
    await applyReminderActions(workspace);
    await takeWithNoScreen(workspace);
    await started;
    await Promise.all([sync.request(), spaces.sync.requestAll()]);
    // What another device changed: its reminders ring here too, a done one's no longer.
    syncReminders(workspace, sync.view.email, new Date());
    showNow(workspace);
    return BackgroundTaskResult.Success;
  } catch {
    return BackgroundTaskResult.Failed;
  }
});

let turn: Promise<void> = Promise.resolve();

/** While something syncs, also with Flint closed. */
export function syncInBackground(on: boolean): Promise<void> {
  // One after the other: the last word counts.
  turn = turn.then(async () => {
    try {
      // Registered again, its time would start anew at every start of Flint.
      if ((await isTaskRegisteredAsync(TASK)) === on) return;
      if (on) await registerTaskAsync(TASK, { minimumInterval: EVERY_MINUTES });
      else await unregisterTaskAsync(TASK);
    } catch (error) {
      console.log(`background sync: ${String(error)}`);
    }
  });
  return turn;
}
