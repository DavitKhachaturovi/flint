import type { TaskRow } from './views';

/**
 * The timeline on Today (MOB-20, D-217). At rest it is compact: today's reminders one under another,
 * each with its time, and a line for now between them. While one is held it is a rail of hours, so
 * that where the finger is means a time. All sizes in px; a place is the middle of a row.
 */

/** The card's window: what is longer scrolls inside. */
export const WINDOW = 238;
/** From one reminder to the next. */
export const ROW = 56;
/** The room the line for now takes between two reminders. */
const NOW = 18;
const EDGE = 26;
/** An hour while one is held: a quarter is 14 px of the finger's way. */
export const HOUR = 56;
const SNAP = 15;
const DAY = 24 * 60;

/** `next`: the first still to come; `overdue`: passed and not done. */
export type TimelineState = 'done' | 'overdue' | 'next' | 'later';

export interface TimelineRow {
  readonly task: TaskRow;
  /** Minutes since midnight. */
  readonly minutes: number;
  readonly state: TimelineState;
  readonly place: number;
}

export interface Timeline {
  readonly rows: readonly TimelineRow[];
  /** The line for now. */
  readonly now: number;
  readonly height: number;
  /** Where it opens: at the line for now, with a little of what was before it. */
  readonly scroll: number;
}

const minutesOf = (date: Date): number => date.getHours() * 60 + date.getMinutes();

export const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** `reminders`: today's, soonest first. */
export function timelineOf(reminders: readonly TaskRow[], now: Date): Timeline {
  let place = EDGE;
  let line: number | null = null;
  let next = false;
  const rows = reminders.flatMap((task): TimelineRow[] => {
    if (!task.reminder) return [];
    const coming = task.reminder.at > now.getTime();
    if (coming && line === null) {
      // Between the last that passed and the first to come; at the top when none passed.
      line = place === EDGE ? NOW / 2 : place - (ROW - NOW) / 2;
      place += NOW;
    }
    const first = coming && !task.done && !next;
    if (first) next = true;
    const row = {
      task,
      minutes: minutesOf(new Date(task.reminder.at)),
      state: task.done ? 'done' : first ? 'next' : coming ? 'later' : 'overdue',
      place,
    } as const;
    place += ROW;
    return [row];
  });
  const end = place - ROW + EDGE;
  const at = line ?? (rows.length === 0 ? NOW / 2 : end + NOW / 2);
  const height = Math.max(end, line === null ? at + NOW / 2 : 0);
  return {
    rows,
    now: at,
    height,
    scroll: Math.max(0, Math.min(height - WINDOW, at - EDGE)),
  };
}

/** The rail of hours while one is held. */
export interface HourRail {
  /** The first hour, in minutes: now's, or the held one's when that is earlier. */
  readonly start: number;
  readonly height: number;
  readonly hours: readonly { readonly label: string; readonly place: number }[];
  readonly now: number;
  /** Where the held one lies at its time. */
  readonly held: number;
  /** The others, dimmed; too close to show apart, one stands for them, `more` behind it. */
  readonly rows: readonly {
    readonly task: TaskRow;
    readonly minutes: number;
    readonly place: number;
    readonly more: number;
  }[];
}

export const placeOf = (rail: Pick<HourRail, 'start'>, minutes: number): number =>
  EDGE + ((minutes - rail.start) * HOUR) / 60;

export function hourRail(timeline: Timeline, key: string, now: Date): HourRail | null {
  const held = timeline.rows.find(({ task }) => task.key === key);
  // D-93: a done one's time says when it was; it isn't moved.
  if (!held || held.state === 'done') return null;
  const at = minutesOf(now);
  const start = Math.floor(Math.min(at, held.minutes) / 60) * 60;
  const place = (minutes: number): number => placeOf({ start }, minutes);
  const rows: { task: TaskRow; minutes: number; place: number; more: number }[] = [];
  for (const { task, minutes } of timeline.rows) {
    if (task.key === key || minutes < start) continue;
    const last = rows.at(-1);
    if (last && minutes - last.minutes < 60) last.more++;
    else rows.push({ task, minutes, place: place(minutes), more: 0 });
  }
  return {
    start,
    height: place(DAY) + EDGE,
    hours: Array.from({ length: (DAY - start) / 60 }, (_, index) => ({
      label: clock(start + index * 60),
      place: place(start + index * 60),
    })),
    now: place(at),
    held: place(held.minutes),
    rows,
  };
}

/** The time a held reminder has where it is, in quarter hours. */
export function minutesAt(start: number, place: number): number {
  'worklet';
  const raw = start + ((place - EDGE) * 60) / HOUR;
  return Math.max(start, Math.min(DAY - SNAP, Math.round(raw / SNAP) * SNAP));
}

/** When it would ring, dropped there; null when it goes back: that has passed, or nothing changed. */
export function droppedAt(minutes: number, from: number, now: Date): Date | null {
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(minutes / 60),
    minutes % 60,
  );
  return minutes === from || at.getTime() <= now.getTime() ? null : at;
}
