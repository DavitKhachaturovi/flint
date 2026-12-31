/** How long after a save an older text can still come from outside (the save's own comes too). */
export const ECHO_MS = 2500;

/** A text as a short key: its length and two hashes (this editor's own texts are only compared). */
function keyOf(text: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01000193);
    b = (Math.imul(b, 33) + code) | 0;
  }
  return `${text.length}:${a}:${b}`;
}

/**
 * D-200: what one editor has typed and what the file has of it, and so whether a text that comes
 * from outside may go in now. A note's file is read again after every change of it, the editor's own
 * saves included, so what comes can be someone else's change, the editor's own text on its way back,
 * or one older than what was typed since; put in at the wrong moment, it takes letters back.
 *
 * Nothing goes in while something typed isn't in the file, nor for a moment after a save (a text read
 * before it may still come). Then the newest one does, so no change is left out for good. Pure (a
 * clock comes in), so Vitest can put saves, their echoes and changes elsewhere in any order.
 */
export class SavedText {
  /** The editor's text. */
  value: string;
  /** The text the file has, as far as this editor knows: the last one sent or taken in. */
  file: string;
  /** The last text known to be in it. */
  private written: string;
  private saving = 0;
  /** Of those, the ones begun before a text was handed over (D-201). */
  private before = 0;
  private savedAt = -Infinity;
  /** The last save's own text has come back: whatever comes after it is newer. */
  private echoed = false;
  /** Texts the file had from this editor's view: only these can come back later than they should. */
  private readonly had = new Set<string>();
  /** The last one sent was among them already, so its echo can't be told from an older one's. */
  private again = false;
  private readonly same: (a: string, b: string) => boolean;
  private readonly now: () => number;
  private readonly trims: boolean;
  /**
   * A text from outside that equals what is typed, but not what this editor last sent: the file may
   * have it now, so what is typed next has to be saved, also when it is what was sent before.
   */
  private came: string | null = null;
  /** Typed in since the keyboard came, or since a text from outside went in. */
  private touched = false;
  /** The text the window that had the note handed over: what it is now, whatever was saved when. */
  private handed: string | null = null;

  constructor(
    text: string,
    options: {
      /** The file keeps no white space at the text's ends (a task's body). */
      readonly trims?: boolean;
      readonly now?: () => number;
    } = {},
  ) {
    this.value = text;
    this.file = text;
    this.same = options.trims ? (a, b) => a.trim() === b.trim() : (a, b) => a === b;
    this.written = text;
    this.trims = options.trims ?? false;
    this.had.add(this.key(text));
    this.now = options.now ?? (() => Date.now());
  }

  /** Whether something typed isn't in the file, nor on its way there. */
  get unsaved(): boolean {
    return this.came !== null || !this.same(this.value, this.file);
  }

  private key(text: string): string {
    return keyOf(this.trims ? text.trim() : text);
  }

  /** Typed (or pasted, undone…) here. */
  typed(text: string): void {
    this.value = text;
    this.handed = null;
    this.touched = true;
  }

  /** D-201: this text comes from the window that has, or had, the note: it goes in at once. */
  handOver(text: string): void {
    this.handed = text;
  }

  /** The keyboard left the editor. */
  left(): void {
    this.touched = false;
  }

  /** The editor's text is being saved; the text the file had before. */
  save(): string {
    // (What the change is made from: that text, when only it is known to differ.)
    const before = this.came !== null && this.same(this.value, this.file) ? this.came : this.file;
    this.came = null;
    this.file = this.value;
    this.saving++;
    this.echoed = false;
    this.again = this.had.has(this.key(this.value));
    this.had.add(this.key(this.value));
    return before;
  }

  /** The save of `sent` is over (they end in the order they began). */
  saved(sent: string, ok: boolean): void {
    this.saving--;
    // What the note was before it went to the other window and came back.
    if (this.before > 0) {
      this.before--;
      return;
    }
    if (ok) {
      this.written = sent;
      this.savedAt = this.now();
    } else this.again = true;
    // None of those under way worked: the file has what the last one that did gave it.
    if (this.saving === 0) this.file = this.written;
  }

  /** A text from outside is in the editor. */
  took(text: string): void {
    this.value = text;
    this.file = text;
    this.written = text;
    this.came = null;
    this.had.add(this.key(text));
    // Handed over, it is only on its way to the file: as one just sent (D-201).
    this.before = this.saving;
    this.savedAt = text === this.handed ? this.now() : -Infinity;
    this.echoed = false;
    this.again = true;
    this.touched = false;
  }

  /**
   * What to do with a text from outside: `same` (it is there already), `take` it, or `wait` and ask
   * again. `composing`: a letter is being put together; `locked`: another window types here, whose
   * text it is; `keys`: the keyboard is in the editor.
   */
  judge(
    text: string,
    state: { composing: boolean; locked: boolean; keys: boolean },
  ): 'same' | 'take' | 'wait' {
    if (this.same(text, this.value)) {
      // The last save's echo, unless the file had that very text before (an older echo then looks
      // the same). Nothing else is learnt about the file from it.
      if (this.saving === 0 && !this.again && this.same(text, this.written)) this.echoed = true;
      if (this.saving === 0 && !this.same(text, this.file)) this.came = text;
      return 'same';
    }
    if (state.locked || text === this.handed) return 'take';
    if (state.composing || this.saving > 0) return 'wait';
    // A task's body comes back written its own way (trimmed, a `- [ ]` line made a subtask): not
    // under the caret of someone still typing it.
    if (this.trims && state.keys && this.touched) return 'wait';
    // D-198: something added under it (a capture) shows while the note is typed in, too. Not this
    // editor's own text from before a letter was taken back.
    if (
      this.value !== '' &&
      text.startsWith(this.value) &&
      /^\r?\n/.test(text.slice(this.value.length)) &&
      !this.had.has(this.key(text))
    )
      return 'take';
    if (this.unsaved) return 'wait';
    return this.echoed || this.now() - this.savedAt >= ECHO_MS ? 'take' : 'wait';
  }
}
