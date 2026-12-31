import {
  allTasks,
  applyOp,
  documentMode,
  isNewerFormat,
  parseDocument,
  prepareForSave,
  serializeDocument,
  type Applied,
  type FlintDocument,
  type Op,
} from '@flint/core';
import { fromDate } from '@flint/core/time';
import type { FileRead, FlintFiles } from './files';

/**
 * One list or note in memory (docs/04 §6), as the desktop's `ListFile`: the document and the text
 * last read or written. A change is written at once; the file is read again first, and when it is no
 * longer what Flint last saw, the change is applied to what is there now.
 */
export class ListFile {
  readonly path: string;
  private diskText: string | null;
  document: FlintDocument;
  /** Why it can't be edited: not text, unreadable, or written by a newer Flint (docs/04 §3). */
  readOnly: string | null;

  private constructor(path: string, read: FileRead) {
    this.path = path;
    this.diskText = read.kind === 'text' ? read.text : null;
    this.document = parseDocument(this.diskText ?? '', { keySeed: path });
    this.readOnly = readOnlyReason(read, this.document);
  }

  static async open(files: FlintFiles, path: string): Promise<ListFile> {
    return new ListFile(path, await files.read(path));
  }

  /** Something else wrote the file (a sync): what is in it now. */
  async reload(files: FlintFiles): Promise<void> {
    const read = await files.read(this.path);
    this.diskText = read.kind === 'text' ? read.text : null;
    this.document = parseDocument(this.diskText ?? '', { keySeed: this.path });
    this.readOnly = readOnlyReason(read, this.document);
  }

  /**
   * Applies an operation and writes the file. When it can't be written, nothing has changed: the
   * document in memory is as it was, and the error goes to whoever asked.
   */
  async change(
    files: FlintFiles,
    op: Op,
    now: Date,
    isTaken: (id: string) => boolean,
  ): Promise<{ readonly applied: Applied; readonly renamed: ReadonlyMap<string, string> }> {
    if (this.readOnly !== null) throw new Error(`read-only: ${this.readOnly}`);
    const read = await files.read(this.path);
    if (read.kind === 'not-utf8' || read.kind === 'unreadable') throw new Error(read.kind);
    const current =
      read.kind === 'text' && read.text !== this.diskText
        ? parseDocument(read.text, { keySeed: this.path })
        : this.document;
    const applied = applyOp(new Map([[this.path, current]]), op);
    let document = applied?.documents.get(this.path);
    if (!applied || !document) throw new Error('the change no longer applies');
    let renamed: ReadonlyMap<string, string> = new Map();
    if (documentMode(document) === 'tasks') {
      const context = { now: fromDate(now), isTaken };
      const prepared = prepareForSave(document, context);
      renamed = prepared.renamed;
      // Read back as the file will be: a checkbox line typed in a task's notes is a subtask there
      // (docs/04 §3), and gets its ID now.
      const written = parseDocument(serializeDocument(prepared.document), { keySeed: this.path });
      // Else it stays as it is: what undoes this change knows its blocks, the blank lines too.
      const tasks = (one: FlintDocument): number => [...allTasks(one)].length;
      document =
        tasks(written) === tasks(prepared.document)
          ? prepared.document
          : prepareForSave(written, context).document;
    }
    const text = serializeDocument(document);
    if (read.kind !== 'text' || text !== read.text) await files.write(this.path, text);
    this.document = document;
    this.diskText = text;
    return { applied, renamed };
  }
}

function readOnlyReason(read: FileRead, document: FlintDocument): string | null {
  if (read.kind !== 'text') return read.kind;
  if (isNewerFormat(document)) return 'newer-format';
  return documentMode(document) === 'unknown' ? 'unknown-mode' : null;
}
