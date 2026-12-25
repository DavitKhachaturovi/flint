import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { powerMonitor } from 'electron';
import { writeFileAtomic } from './storage/atomic.js';
import {
  dueReminders,
  heldStillDue,
  nextReminderAt,
  planToasts,
  type Due,
  type FiredReminders,
  type ReminderTask,
  type ToastPlan,
} from './reminders.js';

/**
 * The reminder scheduler (REM-01, REM-05, REM-07 basic; D-64, docs/05 §5). Not one long timer per
 * reminder, which sleep and clock changes break: it re-checks at the next due time but at least
 * every 30 seconds, after the PC wakes, and whenever a list changes. What was shown is kept in
 * `reminders-state.json` (docs/04 §2), so a reminder is shown once, also across restarts.
 */

const MAX_WAIT_MS = 30_000;

export interface ReminderServiceOptions {
  /** `reminders-state.json` in app data. */
  readonly statePath: string;
  readonly tasks: () => ReminderTask[];
  /** Every list's ID: one that wasn't there before has just arrived (D-198). */
  readonly lists: () => readonly string[];
  readonly show: (plan: ToastPlan) => void;
  readonly log: (message: string) => void;
}

export class ReminderService {
  private fired: FiredReminders;
  /** D-198: reminders from before this moment aren't this PC's to announce (ms; 0: all are). */
  private since: number;
  /** The lists at the last check. */
  private known: ReadonlySet<string>;
  private timer: NodeJS.Timeout | undefined;
  private saving: Promise<void> = Promise.resolve();
  /** D-182: the screen is locked (the lock screen or the PIN after a wake); what comes due waits. */
  private locked = false;
  private held: Due[] = [];
  private readonly options: ReminderServiceOptions;

  private constructor(
    options: ReminderServiceOptions,
    state: { fired: FiredReminders; since: number; lists: readonly string[] | null },
  ) {
    this.options = options;
    this.fired = state.fired;
    this.since = state.since;
    this.known = new Set(state.lists ?? options.lists());
  }

  /** Loads what was shown before and checks at once: anything due meanwhile shows as missed. */
  static async start(options: ReminderServiceOptions): Promise<ReminderService> {
    let fired: FiredReminders = {};
    let since = 0;
    let first = false;
    let lists: readonly string[] | null = null;
    try {
      const state = JSON.parse(await readFile(options.statePath, 'utf8')) as {
        fired?: unknown;
        since?: unknown;
        lists?: unknown;
      };
      if (typeof state.fired === 'object' && state.fired !== null)
        fired = state.fired as FiredReminders;
      if (typeof state.since === 'number') since = state.since;
      if (Array.isArray(state.lists))
        lists = state.lists.filter((id): id is string => typeof id === 'string');
    } catch (error) {
      // D-198: the first start on this PC: what was due before it isn't a miss of this PC. A file
      // that can't be read is something else: every reminder due now counts as missed once.
      first = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (first) since = Date.now();
    }
    const service = new ReminderService(options, { fired, since, lists });
    // Kept at once: only this start is the first, whether or not anything is due.
    if (first) service.save();
    powerMonitor.on('resume', () => service.check());
    // D-182: Windows drops a toast shown on the lock screen; the reminders wait for the unlock.
    powerMonitor.on('lock-screen', () => service.lock());
    powerMonitor.on('unlock-screen', () => service.unlock());
    service.check();
    return service;
  }

  /** Shows what is due and waits for the next one. Also called when a list changed. */
  check(now = new Date()): void {
    clearTimeout(this.timer);
    const tasks = this.options.tasks();
    const lists = this.options.lists();
    const newLists = new Set(lists.filter((id) => !this.known.has(id)));
    const { due, fired } = dueReminders(tasks, this.fired, now, { since: this.since, newLists });
    const changed =
      JSON.stringify(fired) !== JSON.stringify(this.fired) ||
      newLists.size > 0 ||
      lists.length !== this.known.size;
    this.fired = fired;
    this.known = new Set(lists);
    if (due.length > 0) {
      const ids = due.map((entry) => entry.task.id).join(', ');
      if (this.locked) {
        this.options.log(`reminders due while the screen is locked, held: ${ids}`);
        this.held.push(...due);
      } else {
        this.options.log(`reminders due: ${ids}`);
        this.options.show(planToasts(due));
      }
    }
    if (changed) this.save();
    const next = nextReminderAt(tasks, this.fired, now);
    const wait = next
      ? Math.max(250, Math.min(MAX_WAIT_MS, next.getTime() - now.getTime()))
      : MAX_WAIT_MS;
    this.timer = setTimeout(() => this.check(), wait);
  }

  /**
   * D-198: this PC has just been connected to lists kept elsewhere: the reminders in them that have
   * already passed rang there, or wait in Today's Overdue; they don't all ring here at once.
   */
  joined(now = new Date()): void {
    this.check(now);
    this.since = now.getTime();
    this.save();
  }

  /** D-182: the screen locks: reminders that come due wait for the unlock. */
  lock(): void {
    this.locked = true;
  }

  /** D-182: unlocked: what came due meanwhile and is still due shows now; then the usual check. */
  unlock(now = new Date()): void {
    if (!this.locked) return;
    this.locked = false;
    const held = heldStillDue(this.held, this.options.tasks(), now);
    this.held = [];
    if (held.length > 0) {
      this.options.log(
        `reminders held while locked, shown: ${held.map((entry) => entry.task.id).join(', ')}`,
      );
      this.options.show(planToasts(held));
    }
    this.check(now);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private save(): void {
    const state = { fired: this.fired, since: this.since, lists: [...this.known] };
    const text = `${JSON.stringify(state, null, 2)}\n`;
    const path = this.options.statePath;
    this.saving = this.saving
      .then(() => writeFileAtomic(path, text, { tempDirectory: join(dirname(path), 'tmp') }))
      .catch((error: unknown) =>
        this.options.log(`could not save reminders state: ${String(error)}`),
      );
  }
}
