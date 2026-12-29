import type { UnsavedItem, UnsavedState } from '../shared/ipc.js';
import type { UnwrittenEntry } from './storage/unwritten.js';

/**
 * D-201: when Flint says that a list or note isn't saved: only after a while (most files are let go
 * within a moment), then for as long as it isn't. And that another version of a note was kept as a
 * note of its own, until it was seen.
 */
export const SAY_AFTER_MS = 10_000;

export type WaitingList = UnwrittenEntry & { readonly listId: string };

export class UnsavedNotice {
  private waiting: readonly WaitingList[] = [];
  private others: UnsavedState['others'] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private said = '';
  private readonly tell: (state: UnsavedState) => void;
  private readonly after: number;

  constructor(tell: (state: UnsavedState) => void, after = SAY_AFTER_MS) {
    this.tell = tell;
    this.after = after;
  }

  /** What isn't written now. */
  update(waiting: readonly WaitingList[]): void {
    this.waiting = waiting;
    this.look();
  }

  /** Another version of the note `of` is in the note `name`. */
  other(made: UnsavedState['others'][number]): void {
    this.others = [...this.others, made];
    this.look();
  }

  seen(listId: string): void {
    this.others = this.others.filter((each) => each.listId !== listId);
    this.look();
  }

  get state(): UnsavedState {
    const now = Date.now();
    const items = this.waiting
      .filter((each) => now - each.since >= this.after)
      .map(({ listId, name, mode, reason }): UnsavedItem => ({
        listId,
        name,
        kind: mode === 'note' ? 'note' : 'list',
        reason,
      }));
    return { items, others: this.others };
  }

  /** A list's text without Flint's header, for Copy text; null when it is written by now. */
  text(listId: string): string | null {
    const found = this.waiting.find((each) => each.listId === listId);
    return found ? found.result.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '') : null;
  }

  private look(): void {
    clearTimeout(this.timer);
    const next = this.waiting
      .map((each) => each.since + this.after - Date.now())
      .filter((left) => left > 0);
    if (next.length > 0) {
      this.timer = setTimeout(() => this.look(), Math.min(...next) + 5);
      this.timer.unref();
    }
    const { state } = this;
    const text = JSON.stringify(state);
    if (text === this.said) return;
    this.said = text;
    this.tell(state);
  }
}

/** The names in a sentence: “Trip”; “Trip” and “Work”; “Trip” and 2 others. */
export function named(names: readonly string[]): string {
  const [first = '', second] = names;
  if (second === undefined) return `“${first}”`;
  return names.length === 2
    ? `“${first}” and “${second}”`
    : `“${first}” and ${names.length - 1} others`;
}

export type QuitAnswer = 'stay' | 'again' | 'copy' | 'quit';

/**
 * Before quitting with text that is nowhere on disk (the list's file and Flint's own copy both
 * refused: a full disk): copy it, stay, or quit without it. Resolves to whether Flint may quit.
 */
export async function beforeLosing(options: {
  /** The lists whose text is nowhere on disk; tries to write them first. */
  readonly lost: () => Promise<readonly string[]>;
  /** `copyFailed`: Copy text was chosen, and another program had the clipboard. */
  readonly ask: (names: string, copyFailed: boolean) => Promise<QuitAnswer>;
  readonly copy: () => Promise<void>;
}): Promise<boolean> {
  let copyFailed = false;
  for (;;) {
    const names = await options.lost();
    if (names.length === 0) return true;
    const answer = await options.ask(named(names), copyFailed);
    copyFailed = false;
    if (answer === 'quit') return true;
    if (answer === 'stay') return false;
    if (answer === 'copy')
      await options.copy().catch(() => {
        copyFailed = true;
      });
  }
}
