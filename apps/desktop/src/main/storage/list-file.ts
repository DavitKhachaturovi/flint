import { dirname, join } from 'node:path';
import {
  applyOp,
  documentMode,
  isNewerFormat,
  parseDocument,
  prepareForSave,
  rebase,
  serializeDocument,
  type Applied,
  type FlintDocument,
  type Op,
} from '@flint/core';
import type { LocalDateTime } from '@flint/core/time';
import { readListFile, writeFileAtomic, type ReadResult } from './atomic.js';

/**
 * One list file in memory (docs/04 §6): the document, the text last read from or written to disk,
 * and the operations applied since the last save. Saving re-reads the file first; if another program
 * changed it, the pending operations are re-applied on top, so its change is never overwritten.
 */
export interface SaveContext {
  readonly now: LocalDateTime;
  readonly isTaken: (id: string) => boolean;
  /** D-201: one try only, for a file that couldn't be written before. */
  readonly once?: boolean;
}

export interface SaveOutcome {
  readonly written: boolean;
  /** The file had changed on disk; Flint's pending changes were re-applied on top of it. */
  readonly rebased: boolean;
  /** Task keys that got IDs on this save (for the undo history, `renameKeys`). */
  readonly renamed: ReadonlyMap<string, string>;
}

export type ReloadOutcome = 'unchanged' | 'reloaded' | 'unreadable';

export class ListFile {
  readonly path: string;
  private diskText: string | null;
  private pending: Op[] = [];
  /** What the last write that failed would have written. */
  private tried: {
    readonly from: FlintDocument;
    readonly document: FlintDocument;
    readonly renamed: ReadonlyMap<string, string>;
    readonly text: string;
  } | null = null;
  /** Since when a file that had text has been empty (ms). */
  private emptySince: number | null = null;
  document: FlintDocument;
  /** Why the file can't be edited, if it can't (not UTF-8, newer format, unknown mode, unreadable). */
  readOnly: string | null = null;

  private constructor(path: string, text: string | null) {
    this.path = path;
    this.diskText = text;
    this.document = parseDocument(text ?? '', { keySeed: path });
  }

  static async open(path: string): Promise<ListFile> {
    const read = await readListFile(path);
    const file = new ListFile(path, read.kind === 'text' ? read.text : null);
    file.readOnly = readOnlyReason(read, file.document);
    return file;
  }

  /** Whether there are changes not yet written. */
  get dirty(): boolean {
    return this.pending.length > 0;
  }

  /** D-201: only for now (another program holds it, or is writing it): what Flint has is right. */
  get heldForNow(): boolean {
    return /^(unreadable|being written)/.test(this.readOnly ?? '');
  }

  /** The changes not yet written; a whole new text leaves what came before it out. */
  get changes(): readonly Op[] {
    const whole = this.pending.findLastIndex((op) => op.type === 'setText');
    return whole > 0 ? this.pending.slice(whole) : this.pending;
  }

  /** The text the file will have once it can be written. */
  get nextText(): string {
    return this.tried?.text ?? serializeDocument(this.document);
  }

  /** The text last read from, or written to, the file. */
  get savedText(): string | null {
    return this.diskText;
  }

  /** D-201: changes kept from before (the last run, or the file's old name), to be written here. */
  adopt(ops: readonly Op[]): void {
    for (const op of ops) this.apply(retarget(op, this.path), { held: true });
  }

  /**
   * Applies an operation to this list (its `list` must be this file's path). `held`: also while
   * another program holds the file; it is written once it lets go.
   */
  apply(op: Op, options: { readonly held?: boolean } = {}): Applied | null {
    if (this.readOnly && !(options.held && this.heldForNow)) return null;
    const applied = applyOp(new Map([[this.path, this.document]]), op);
    const next = applied?.documents.get(this.path);
    if (!applied || !next) return null;
    this.document = next;
    this.pending.push(op);
    this.tried = null;
    return applied;
  }

  /** How many changes wait to be written: where `takeBack` goes back to. */
  get waiting(): number {
    return this.pending.length;
  }

  /**
   * D-27, D-198: the changes made since `waiting` was `mark`, whose write failed, are dropped: a
   * capture comes back as the draft, and Retry would otherwise write it a second time beside them.
   */
  takeBack(mark: number): void {
    if (this.pending.length <= mark) return;
    this.pending.length = mark;
    this.tried = null;
    const written = parseDocument(this.diskText ?? '', { keySeed: this.path });
    this.document = rebase(new Map([[this.path, written]]), this.pending).get(this.path) ?? written;
  }

  /**
   * Writes the changes. Until that has worked, the list stays as it was (D-201): the tasks' new IDs
   * are only in it once the file has them, as the changes waiting name the tasks by their old keys.
   */
  async save(context: SaveContext): Promise<SaveOutcome> {
    const nothing: SaveOutcome = { written: false, rebased: false, renamed: new Map() };
    if ((this.readOnly && !this.heldForNow) || this.pending.length === 0) return nothing;
    const read = await readListFile(this.path);
    // D-156: emptied by a program that is writing it. Still empty a minute later, it was emptied for
    // good: written as Flint has it.
    const emptied = read.kind === 'text' && read.text === '' && (this.diskText ?? '') !== '';
    if (emptied) {
      this.emptySince ??= Date.now();
      if (Date.now() - this.emptySince < EMPTY_FOR_GOOD_MS)
        throw new Error(`cannot save ${this.path}: being written`);
    } else this.emptySince = null;
    if (read.kind === 'unreadable' || read.kind === 'not-utf8')
      throw new Error(
        `cannot save ${this.path}: ${read.kind === 'unreadable' ? read.reason : 'not UTF-8'}`,
      );
    let { document } = this;
    const rebased = read.kind === 'text' && !emptied && read.text !== this.diskText;
    if (rebased) {
      const fresh = parseDocument(read.text, { keySeed: this.path });
      document = rebase(new Map([[this.path, fresh]]), this.pending).get(this.path) ?? fresh;
    }
    // The same text as at the last try, new IDs included, unless something changed since.
    let tried = this.tried?.from === document ? this.tried : null;
    if (!tried) {
      const prepared =
        documentMode(document) === 'tasks'
          ? prepareForSave(document, context)
          : { document, renamed: new Map<string, string>() };
      tried = {
        from: document,
        document: prepared.document,
        renamed: prepared.renamed,
        text: serializeDocument(prepared.document),
      };
      this.tried = tried;
    }
    const written = read.kind !== 'text' || tried.text !== read.text;
    if (written)
      await writeFileAtomic(this.path, tried.text, {
        tempDirectory: tempDirectoryFor(this.path),
        ...(context.once && { once: true }),
      });
    this.document = tried.document;
    this.diskText = tried.text;
    this.pending = [];
    this.tried = null;
    this.readOnly = null;
    return { written, rebased, renamed: tried.renamed };
  }

  /**
   * Called by the file watcher. Flint's own writes come back unchanged and are ignored by content;
   * another program's change is read, with unsaved Flint changes re-applied on top (DATA-06).
   */
  async reload(): Promise<ReloadOutcome> {
    const read = await readListFile(this.path);
    if (read.kind === 'text' && read.text === this.diskText) {
      // D-156: back as it was (after being read empty while written, say): no longer read-only.
      this.readOnly = readOnlyReason(read, this.document);
      return 'unchanged';
    }
    if (read.kind !== 'text') {
      this.readOnly = readOnlyReason(read, this.document);
      return 'unreadable';
    }
    // D-156: a file with text read empty is being written by another program (it empties the
    // file first): what Flint had is kept, read-only until the file reads with text again, so no
    // edit writes the list back without its header over the other program's write.
    if (read.text === '' && (this.diskText ?? '') !== '') {
      this.readOnly = 'being written';
      return 'unreadable';
    }
    const fresh = parseDocument(read.text, { keySeed: this.path });
    this.document = rebase(new Map([[this.path, fresh]]), this.pending).get(this.path) ?? fresh;
    this.diskText = read.text;
    this.readOnly = readOnlyReason(read, this.document);
    return 'reloaded';
  }
}

const EMPTY_FOR_GOOD_MS = 60_000;

/** An operation made for a list's file under another path. */
function retarget(op: Op, path: string): Op {
  return op.type === 'batch'
    ? { ...op, ops: op.ops.map((each) => retarget(each, path)) }
    : { ...op, list: path };
}

/** `.flint/tmp` next to the list: same volume, never shown as a list (docs/04 §2). */
export function tempDirectoryFor(listPath: string): string {
  return join(dirname(listPath), '.flint', 'tmp');
}

function readOnlyReason(read: ReadResult, document: FlintDocument): string | null {
  if (read.kind === 'not-utf8') return 'not-utf8';
  if (read.kind === 'unreadable') return `unreadable: ${read.reason}`;
  if (isNewerFormat(document)) return 'newer-format';
  if (documentMode(document) === 'unknown') return 'unknown-mode';
  return null;
}
