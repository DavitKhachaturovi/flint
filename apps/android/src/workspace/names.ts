/** Names and times as the phone's rows say them (mockup 14). */

const QUICK_NAME = /^Quick note (\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})(?: \(\d+\))?$/;

/** `7 March`; with its year when that isn't this one. */
export const dayName = (date: Date, now: Date): string =>
  date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });

/** A quick note that was never given a name: its file is named after when it was made (NOTE-08). */
export const isUntitled = (name: string): boolean => QUICK_NAME.test(name);

/** `Quick note, 08:55` today, `Quick note, 7 March` later; any other name as it is. */
export function shownName(name: string, now: Date): string {
  const parts = QUICK_NAME.exec(name);
  if (!parts) return name;
  const [, year, month, day, hour, minute] = parts;
  const made = new Date(Number(year), Number(month) - 1, Number(day));
  return made.toDateString() === now.toDateString()
    ? `Quick note, ${hour ?? ''}:${minute ?? ''}`
    : `Quick note, ${dayName(made, now)}`;
}

/** When an overdue reminder was, as on the PC: `14:00` today, `Yesterday 17:00`, `Mon 2 Nov 09:30`. */
export function overdueWhen(at: number, now: Date): string {
  const when = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  const time = `${two(when.getHours())}:${two(when.getMinutes())}`;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.ceil((midnight - at) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  const day = when.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  return `${day.replace(',', '')} ${time}`;
}

/** On a Triage card: `Captured today, 08:41`, `Captured 7 March, 18:20`; null when not known. */
export function capturedWhen(added: string, now: Date): string | null {
  const at = new Date(added);
  if (Number.isNaN(at.getTime())) return null;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.ceil((midnight - at.getTime()) / 86_400_000);
  const day = days <= 0 ? 'today' : days === 1 ? 'yesterday' : dayName(at, now);
  return `Captured ${day}, ${added.slice(11, 16)}`;
}

/** When a picture was captured, from `2026-03-10T08:41`: `captured 08:41`, `captured 7 March`. */
export function capturedLabel(added: string, now: Date): string | null {
  const at = new Date(added);
  if (Number.isNaN(at.getTime())) return null;
  const today = at.toDateString() === now.toDateString();
  return `captured ${today ? added.slice(11, 16) : dayName(at, now)}`;
}
