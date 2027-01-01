import { AppRegistry } from 'react-native';
import { phoneOutbox, placedLists, quickWindow, showWidgets } from '../modules/flint-widgets';
import { appState } from './app-state';
import { openFlint } from './open-flint';
import { applyReminderActions, syncReminders } from './reminders';
import { applyOutbox, SECOND_THOUGHTS_MS } from './workspace/outbox';
import { readQuick } from './workspace/quick-read';
import { widgetSnapshot } from './workspace/widget-view';
import type { Workspace } from './workspace/workspace';

/** As in FlintRun.kt. */
const TASK = 'flint-home-screen';
/** Several changes in a row are one drawing. */
const TOGETHER_MS = 400;
/** What was just written goes to your other devices, but the phone isn't kept awake for it. */
const SYNC_MS = 25_000;

let shown = '';
let timer: ReturnType<typeof setTimeout> | null = null;

/** The home screen's widgets show the lists as they are now (MOB-22). */
export function showNow(flint: Workspace): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const hidden = appState().hideReminderText ?? false;
  const snapshot = JSON.stringify(widgetSnapshot(flint, placedLists(), new Date(), hidden));
  // (Drawing asks all of the home screen: only when something changed.)
  if (snapshot === shown) return;
  showWidgets(snapshot);
  shown = snapshot;
}

/** A change in the lists: the widgets follow a moment later. */
export function showSoon(flint: Workspace): void {
  timer ??= setTimeout(() => showNow(flint), TOGETHER_MS);
}

const listeners = new Set<() => void>();

/** Something from the home screen was saved: Undo in the app would now mean that. */
export function onTaken(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Saves what was ticked or written on the home screen; how much couldn't be saved. */
export async function takeFromHomeScreen(flint: Workspace, young = 0): Promise<number> {
  const before = flint.ownChanges;
  const left = await applyOutbox(flint, phoneOutbox, () => showNow(flint), young);
  if (flint.ownChanges !== before) for (const listener of listeners) listener();
  return left;
}

/** With no screen: a tick that was only just made can still be tapped off. */
export const takeWithNoScreen = (flint: Workspace): Promise<number> =>
  takeFromHomeScreen(flint, SECOND_THOUGHTS_MS);

/** Android runs this with no screen: after a tick, a text, a new widget, on a new day. */
async function run(): Promise<void> {
  const { workspace, sync, spaces, started, lookAtNetwork } = await openFlint();
  await applyReminderActions(workspace);
  const before = workspace.ownChanges;
  await takeWithNoScreen(workspace);
  const follow = (): void => {
    syncReminders(workspace, sync.view.email, new Date());
    showNow(workspace);
  };
  follow();
  lookAtNetwork();
  // (Opening Flint started a sync already; what was saved here goes up after it.)
  const synced =
    workspace.ownChanges === before
      ? started
      : started.then(() => Promise.all([sync.request(), spaces.sync.requestAll()]));
  let late: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise((done) => {
    late = setTimeout(done, SYNC_MS);
  });
  await Promise.race([synced.catch(() => undefined), enough]);
  clearTimeout(late);
  // What the sync brought rings and shows here too.
  follow();
}

AppRegistry.registerHeadlessTask(TASK, () => async () => {
  await run().catch((error: unknown) => console.log(`home screen: ${String(error)}`));
});

/**
 * While the small window is open (MOB-23): what its text means, each time it changes. The window
 * itself is Android's and doesn't wait for this.
 */
AppRegistry.registerHeadlessTask('flint-quick', () => async () => {
  try {
    const { workspace } = await openFlint();
    // Its menu has the lists as they are now.
    showNow(workspace);
    await new Promise<void>((done) => {
      const asked = quickWindow.onAsk((ask) => {
        if (ask) quickWindow.answer(readQuick(workspace, ask, new Date()));
        else {
          asked.remove();
          done();
        }
      });
      quickWindow.ready();
    });
  } catch (error) {
    console.log(`quick window: ${String(error)}`);
  }
});
