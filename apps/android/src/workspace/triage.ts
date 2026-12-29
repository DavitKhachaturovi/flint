import type { TaskRow } from './views';

/**
 * TASK-14, MOB-16: Inbox one task at a time, by the PC's rules (D-113, D-114): oldest first, the
 * place kept while Flint runs, what arrives meanwhile last. What the buttons do to a task is the
 * workspace's; this is where triage is and what it counted.
 */
export type Outcome = 'moved' | 'done' | 'deleted' | 'kept';

interface Step {
  readonly key: string;
  /** Null: a change on the card (priority, pin, reminder), which stays. */
  readonly outcome: Outcome | null;
}

export interface Triage {
  /** The tasks' keys in the order they come. */
  readonly queue: readonly string[];
  /** The place in the queue; its length at the end. */
  readonly at: number;
  readonly steps: readonly Step[];
  /** The workspace's one undo is still the last change made here (D-165 Q5). */
  readonly fresh: boolean;
}

/** When Flint first saw it; those it never saw first, from the bottom of the file up. */
function oldestFirst(tasks: readonly TaskRow[]): string[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => a.task.added.localeCompare(b.task.added) || b.index - a.index)
    .map(({ task }) => task.key);
}

/** The place itself if its task is still there, else the nearest one on that way, else the end. */
function nearest(
  queue: readonly string[],
  open: ReadonlySet<string>,
  at: number,
  way: 'next' | 'back',
): number {
  const there = (place: number): boolean => open.has(queue[place] ?? '');
  if (way === 'back') for (let place = at; place >= 0; place--) if (there(place)) return place;
  let place = Math.max(0, at);
  while (place < queue.length && !there(place)) place++;
  return Math.min(place, queue.length);
}

const keysOf = (open: readonly TaskRow[]): Set<string> => new Set(open.map(({ key }) => key));

/** Inbox's open tasks as they are now: started, gone on with, or looked at again after a change. */
export function triage(open: readonly TaskRow[], before: Triage | null): Triage {
  if (!before) return { queue: oldestFirst(open), at: 0, steps: [], fresh: false };
  const known = new Set(before.queue);
  const queue = [...before.queue, ...oldestFirst(open.filter(({ key }) => !known.has(key)))];
  return { ...before, queue, at: nearest(queue, keysOf(open), before.at, 'next') };
}

/** The task on the card; null at the end. */
export const cardOf = (state: Triage): string | null => state.queue[state.at] ?? null;

/** A button on the card: with an outcome the next card comes, without one this one stays. */
export function stepped(state: Triage, open: readonly TaskRow[], outcome: Outcome | null): Triage {
  const key = cardOf(state);
  if (key === null) return state;
  return {
    ...state,
    at: outcome === null ? state.at : nearest(state.queue, keysOf(open), state.at + 1, 'next'),
    steps: [...state.steps, { key, outcome }],
    fresh: outcome === 'kept' ? state.fresh : true,
  };
}

/** Whether there is a card before this one that is still in Inbox. */
export function canGoBack(state: Triage, open: readonly TaskRow[]): boolean {
  const there = keysOf(open);
  return state.queue.slice(0, state.at).some((key) => there.has(key));
}

export function back(state: Triage, open: readonly TaskRow[]): Triage {
  if (!canGoBack(state, open)) return state;
  return { ...state, at: nearest(state.queue, keysOf(open), state.at - 1, 'back') };
}

/**
 * What Undo would do: `change` takes back the workspace's last change, `step` only goes back (Keep
 * changed nothing, so the workspace's undo would take back something older); null: nothing.
 */
export function undoes(state: Triage): 'change' | 'step' | null {
  const last = state.steps.at(-1);
  if (!last) return null;
  if (last.outcome === 'kept') return 'step';
  return state.fresh ? 'change' : null;
}

/** After an undo: the step uncounted, its card back. */
export function undone(state: Triage): Triage {
  const how = undoes(state);
  const last = state.steps.at(-1);
  if (how === null || !last) return state;
  return {
    ...state,
    at: Math.max(0, state.queue.indexOf(last.key)),
    steps: state.steps.slice(0, -1),
    fresh: how === 'step' && state.fresh,
  };
}

/** The end's count: each task once, by what happened to it last. */
export function counts(state: Triage): Readonly<Record<Outcome, number>> {
  const last = new Map<string, Outcome>();
  for (const { key, outcome } of state.steps) if (outcome) last.set(key, outcome);
  const result = { moved: 0, done: 0, deleted: 0, kept: 0 };
  for (const outcome of last.values()) result[outcome]++;
  return result;
}
