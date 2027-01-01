import { pickedOf } from './picked';
import { INBOX, type Workspace } from './workspace';

/**
 * What was ticked or written on the home screen (MOB-22, MOB-23): Android's side only puts it into
 * this queue, Flint applies it here, by the same way as in the app. So one writer has the files, and
 * a tick can't race Flint or a sync. An entry leaves the queue once it is saved, not before.
 */
export type OutboxEntry = {
  /** The entry's own ID in the queue. */
  readonly entry: string;
  /** When it was done, epoch milliseconds. */
  readonly at: number;
  /** Where it was going when Flint was stopped: its task's ID, or its note and that note's length. */
  readonly begun: string | null;
} & (
  | { readonly kind: 'done'; readonly key: string; readonly done: boolean }
  | {
      readonly kind: 'task';
      readonly text: string;
      /** The list of the widget it was written from; empty: the Inbox. */
      readonly list: string;
      /** From Today's widget: pinned there (TODAY-01). */
      readonly pinned: boolean;
      /** The list picked in the window's menu; its `##` is in the text (SPACE-04). */
      readonly picked?: string;
      /** How that was written; with no `picked`: "New list" was chosen. */
      readonly pickedAs?: string;
    }
  | { readonly kind: 'note'; readonly text: string }
);

export interface Outbox {
  /** What waits, oldest first. */
  waiting(): readonly OutboxEntry[];
  /**
   * On disk before the entry is applied: `id` is `begun`. False: it was taken back meanwhile (a
   * tick tapped off again).
   */
  begin(entry: string, id: string): boolean;
  /** Saved: it leaves the queue. */
  finish(entry: string): void;
}

const textOf = (flint: Workspace, id: string, now: Date): string | null =>
  flint.list(id, now)?.noteText?.replace(/\r\n/g, '\n') ?? null;

/** Where a note is about to be written: today's latest quick note and its length, or a new one. */
function placeFor(flint: Workspace, now: Date): string {
  const id = flint.latestQuickNote(now);
  return id === null ? '' : `${id}:${textOf(flint, id, now)?.trimEnd().length ?? 0}`;
}

/** Whether it is there already: saved just before Flint was stopped. */
function noted(flint: Workspace, place: string, text: string, now: Date): boolean {
  const [id = '', length] = place.split(':');
  const note = id === '' ? flint.latestQuickNote(now) : id;
  const there = note === null ? null : textOf(flint, note, now);
  if (there === null) return false;
  const written = text.replace(/\r\n/g, '\n').trim();
  return id === ''
    ? there.trimStart().startsWith(written)
    : there.slice(Number(length)).includes(written);
}

async function apply(flint: Workspace, outbox: Outbox, entry: OutboxEntry): Promise<void> {
  const at = new Date(entry.at);
  if (entry.kind === 'done') {
    // (Gone or done meanwhile, on another device too: it stays as it is.)
    if (outbox.begin(entry.entry, entry.key)) await flint.setDone(entry.key, entry.done, at);
    return;
  }
  if (entry.text.trim() === '') return;
  if (entry.kind === 'note') {
    if (entry.begun !== null && noted(flint, entry.begun, entry.text, at)) return;
    outbox.begin(entry.entry, placeFor(flint, at));
    await flint.captureToNote(entry.text, null, at);
    return;
  }
  if (entry.begun !== null && flint.taken(entry.begun)) return;
  const id = entry.begun ?? flint.freshId();
  outbox.begin(entry.entry, id);
  // Its list may be gone by now, or be one that can't be written: a capture always lands somewhere.
  const list = flint.list(entry.list, at);
  const usable = list?.mode === 'tasks' && list.readOnly === null;
  const into = usable ? list.id : INBOX;
  const picked = pickedOf(entry.picked, entry.pickedAs);
  const { target } = flint.parse(entry.text, at, picked);
  const named = target.kind === 'existing' || target.kind === 'close-match' ? target.list.id : null;
  const closed = named !== null && flint.list(named, at)?.readOnly !== null;
  const done = closed
    ? null
    : await flint.capture(entry.text, into, at, [], '', entry.pinned, picked, id);
  // Nothing but shorthand, or for a list that can't be written: kept as it was typed.
  if (done === null) await flint.captureAsIs(entry.text, at, entry.pinned, id);
}

/** How long a tick that can't be saved is tried again. */
const TICK_MS = 24 * 60 * 60_000;

let turn: Promise<unknown> = Promise.resolve();

/** How long a tick can be tapped off again before it is saved; Android asks again after it. */
export const SECOND_THOUGHTS_MS = 4_500;

/**
 * Applies all that waits, one after another, also when it is asked for twice at once. What can't be
 * saved now stays for the next time; how many those are.
 */
export function applyOutbox(
  flint: Workspace,
  outbox: Outbox,
  /** The widgets have what was just saved: only then may a tick leave the queue. */
  shown: () => void = () => undefined,
  /** With no screen: a tick this young is left for the next time. */
  young = 0,
): Promise<number> {
  const next = turn.then(async () => {
    const ticks: string[] = [];
    let saved = false;
    let failed = 0;
    for (const entry of outbox.waiting()) {
      const age = Date.now() - entry.at;
      // (Below zero, the clock was set back.)
      if (entry.kind === 'done' && age >= 0 && age < young) continue;
      try {
        await apply(flint, outbox, entry);
        saved = true;
        // (A tick waits for the widgets: its row would come back for a moment.)
        if (entry.kind === 'done') ticks.push(entry.entry);
        else outbox.finish(entry.entry);
      } catch {
        // A text waits for as long as it takes; a tick on a list that can't be written doesn't.
        if (entry.kind === 'done' && age > TICK_MS) ticks.push(entry.entry);
        else failed++;
      }
    }
    try {
      if (saved || ticks.length > 0) shown();
    } catch {
      // They are saved all the same: kept in the queue, they would be saved again and again.
    }
    ticks.forEach((entry) => outbox.finish(entry));
    return failed;
  });
  turn = next.catch(() => undefined);
  return next;
}
