/**
 * MINI-01, NOTE-08, D-109: one window edits a note at a time. The window where Davit types owns the
 * note; the other shows it updating live, read-only ("Editing in mini mode"). Clicking into the
 * other window's note moves the editing there: the owner takes no more keys, sends its save, hands over
 * its text, and only then may the other window type, so two windows' unsaved edits can never
 * overwrite each other. Main writes the saves in the order they were sent (D-201: nobody waits for
 * the disk).
 */

export type EditorWindow = 'main' | 'mini';

export interface NoteEditorEvents {
  /** Ask `to` to let go of `noteId`: it locks, saves and hands over its text (`released`). */
  readonly release: (to: EditorWindow, noteId: string) => void;
  /** The owner's text, for the window that only shows it. */
  readonly live: (to: EditorWindow, noteId: string, text: string) => void;
  /** Who edits `noteId` now, to both windows. */
  readonly editor: (noteId: string, editor: EditorWindow | null) => void;
}

const other = (window: EditorWindow): EditorWindow => (window === 'main' ? 'mini' : 'main');

/** How long a hand-over waits for the owner's answer (a window that doesn't answer is passed by). */
export const RELEASE_TIMEOUT_MS = 1500;

export class NoteEditors {
  private readonly owners = new Map<string, EditorWindow>();
  /** SYNC-01: when each note was last typed in. */
  private readonly typedAt = new Map<string, number>();
  private readonly waiting = new Map<string, (text: string | null) => void>();
  /** The claims of a note, one after another: the last one asked has it in the end. */
  private readonly claims = new Map<string, Promise<unknown>>();

  private readonly events: NoteEditorEvents;
  private readonly timeout: number;

  constructor(events: NoteEditorEvents, timeout = RELEASE_TIMEOUT_MS) {
    this.events = events;
    this.timeout = timeout;
  }

  owner(noteId: string): EditorWindow | null {
    return this.owners.get(noteId) ?? null;
  }

  /** `by` wants to type in the note: once this resolves it may. */
  claim(noteId: string, by: EditorWindow): Promise<boolean> {
    // D-201: to the other window and straight back: each hand-over ends before the next begins, so
    // no window keeps typing in a note that is the other's by then.
    const before = this.claims.get(noteId);
    const claimed = before ? before.then(() => this.take(noteId, by)) : this.take(noteId, by);
    this.claims.set(noteId, claimed);
    void claimed.finally(() => {
      if (this.claims.get(noteId) === claimed) this.claims.delete(noteId);
    });
    return claimed;
  }

  private async take(noteId: string, by: EditorWindow): Promise<boolean> {
    const owner = this.owners.get(noteId);
    if (owner === by) return true;
    if (owner) {
      const text = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), this.timeout);
        this.waiting.set(noteId, (handed) => {
          clearTimeout(timer);
          resolve(handed);
        });
        this.events.release(owner, noteId);
      });
      this.waiting.delete(noteId);
      // The text the owner saved, before the new owner's first key.
      if (text !== null) this.events.live(by, noteId, text);
    }
    this.owners.set(noteId, by);
    this.events.editor(noteId, by);
    return true;
  }

  /** The owner has locked and lets go (its answer to `release`); its save is on its way. */
  released(noteId: string, from: EditorWindow, text: string): void {
    if (this.owners.get(noteId) === from) this.owners.delete(noteId);
    this.waiting.get(noteId)?.(text);
  }

  /** The owner typed: the other window shows it. */
  live(noteId: string, from: EditorWindow, text: string): void {
    this.typedAt.set(noteId, Date.now());
    if (this.owners.get(noteId) === from) this.events.live(other(from), noteId, text);
  }

  /** `from` no longer shows the note (another list, mini hidden, the note gone). */
  leave(noteId: string, from: EditorWindow): void {
    if (this.owners.get(noteId) !== from) return;
    this.owners.delete(noteId);
    this.events.editor(noteId, null);
  }

  /**
   * SYNC-01, D-161: typed in during the last few seconds (the editor saves 600 ms after typing
   * stops), so a sync run leaves the note for its next run rather than land under unsaved typing.
   */
  busy(noteId: string, now = Date.now()): boolean {
    const at = this.typedAt.get(noteId);
    return at !== undefined && now - at < 3000;
  }

  /** A window went away (hidden, reloaded): it edits nothing. */
  leaveAll(from: EditorWindow): void {
    for (const [noteId, owner] of [...this.owners]) if (owner === from) this.leave(noteId, from);
  }
}
