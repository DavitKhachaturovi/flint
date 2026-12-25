/**
 * Reminders on Android (MOB-08, D-165, docs/05 §8): the native module's typed face. Android rings
 * them as exact alarms while Flint isn't running; Done and Snooze from the notification act at once
 * and wait in a queue that Flint applies to the task when it next runs (`takeActions`).
 */
import { requireNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';

export interface ReminderAction {
  readonly id: string;
  readonly action: 'done' | 'snooze';
  /** When it was pressed, epoch milliseconds. */
  readonly at: number;
  /** For a snooze: when it rings again. */
  readonly until: number;
}

export interface ScheduledReminder {
  readonly id: string;
  readonly at: number;
  readonly title: string;
  /** The line under the title. */
  readonly text: string;
  readonly list: string;
}

export interface OpenedReminder {
  readonly id: string;
  /** Later… was pressed: its snooze presets are wanted (REM-04). */
  readonly later: boolean;
}

interface FlintReminders {
  canScheduleExact(): boolean;
  openExactAlarmSettings(): void;
  schedule(id: string, at: number, title: string, text: string, list: string): void;
  cancel(id: string): void;
  scheduled(): ScheduledReminder[];
  shown(): string[];
  clear(id: string): void;
  setSnoozeMinutes(minutes: number): void;
  notificationsAllowed(): boolean;
  openNotificationSettings(): void;
  takeActions(): ReminderAction[];
  takeOpened(): OpenedReminder | null;
}

const native = requireNativeModule<FlintReminders>('FlintReminders');

/** Whether Android lets Flint ring at the exact minute (Settings → Alarms & reminders). */
export const canScheduleExact = (): boolean => native.canScheduleExact();
export const openExactAlarmSettings = (): void => native.openExactAlarmSettings();

/** Rings at `at` (epoch ms), replacing that id's earlier reminder. */
export function scheduleReminder({ id, at, title, text, list }: ScheduledReminder): void {
  native.schedule(id, at, title, text, list);
}

export const cancelReminder = (id: string): void => native.cancel(id);
/** The reminders whose notifications are showing. */
export const shownReminders = (): string[] => native.shown();
/** Takes a notification away; its alarm, if it has one, stays. */
export const clearReminder = (id: string): void => native.clear(id);
export const scheduledReminders = (): ScheduledReminder[] => native.scheduled();
/** The reminder whose notification opened Flint, or null; each is given once. */
export const takeOpenedReminder = (): OpenedReminder | null => native.takeOpened();
export const takeReminderActions = (): ReminderAction[] => native.takeActions();

/** How long Snooze on a notification waits. */
export const setSnoozeMinutes = (minutes: number): void => native.setSnoozeMinutes(minutes);
export const notificationsAllowed = (): boolean => native.notificationsAllowed();
export const openNotificationSettings = (): void => native.openNotificationSettings();

/** Android 13+ asks before an app may show notifications; true when they may show. */
export async function allowNotifications(): Promise<boolean> {
  if (Platform.OS !== 'android' || Platform.Version < 33) return true;
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
  );
  return result === PermissionsAndroid.RESULTS.GRANTED;
}
