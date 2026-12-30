import type { ListView } from '../shared/ipc.js';
import type { HelloResult } from './windows-hello.js';

/**
 * NOTE-11 (D-216): who may see a locked note. Its text leaves main only through `seal`, so no window
 * can show what it hasn't got: mini never gets it, the main window only of the one note that is open
 * now. That one closes as soon as it is left, and after five minutes untouched.
 */
export const LEFT_ALONE_MS = 5 * 60_000;

export interface NoteGateDeps {
  readonly isLocked: (id: string) => boolean;
  /** Windows Hello, for the note's name. */
  readonly ask: (name: string) => Promise<HelloResult>;
  /** A note opened or closed: the windows read it again. */
  readonly changed: () => void;
  readonly aloneAfter?: number;
}

export class NoteGate {
  private open: string | null = null;
  private asking: { readonly id: string; left: boolean } | null = null;
  /** How often a note was left: whoever waits for something can tell that it was. */
  leaves = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly deps: NoteGateDeps;

  constructor(deps: NoteGateDeps) {
    this.deps = deps;
  }

  /** Locked, and not open now. */
  isClosed(id: string): boolean {
    return this.deps.isLocked(id) && this.open !== id;
  }

  /** A view as `window` may have it. */
  seal(view: ListView | null, window: 'main' | 'mini'): ListView | null {
    if (!view || view.mode !== 'note' || !this.deps.isLocked(view.id)) return view;
    if (window === 'main' && this.open === view.id) return { ...view, locked: 'open' };
    return { ...view, noteText: null, locked: 'closed' };
  }

  /** The user opens a locked note. */
  async unlock(id: string, name: string): Promise<HelloResult> {
    if (!this.isClosed(id)) return 'verified';
    // (Windows shows one at a time.)
    if (this.asking) return 'cancelled';
    const asking = { id, left: false };
    this.asking = asking;
    const result = await this.deps.ask(name).finally(() => (this.asking = null));
    if (result !== 'verified') return result;
    // Left while Windows asked: it stays closed.
    if (asking.left) return 'cancelled';
    this.open = id;
    this.touch();
    this.deps.changed();
    return result;
  }

  /** Something that shows or copies a locked note's text, once: open now, or Windows Hello says so. */
  async allow(id: string, name: string): Promise<HelloResult> {
    if (!this.isClosed(id)) return 'verified';
    if (this.asking) return 'cancelled';
    this.asking = { id: '', left: false };
    return this.deps.ask(name).finally(() => (this.asking = null));
  }

  /** The note was just locked while it is on screen: it stays open until it is left. */
  keepOpen(id: string): void {
    this.open = id;
    this.touch();
  }

  /** `id` was left (any note, when none is given: the window hidden, the PC locked). */
  leave(id?: string): void {
    this.leaves++;
    if (this.asking && (id === undefined || this.asking.id === id)) this.asking.left = true;
    if (this.open === null || (id !== undefined && this.open !== id)) return;
    this.open = null;
    clearTimeout(this.timer);
    this.deps.changed();
  }

  /** The user did something in the open note. */
  touch(): void {
    clearTimeout(this.timer);
    if (this.open === null) return;
    this.timer = setTimeout(() => this.leave(), this.deps.aloneAfter ?? LEFT_ALONE_MS);
    this.timer.unref();
  }
}
