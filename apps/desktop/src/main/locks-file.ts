import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LockMarks, type LockChange } from '@flint/core/locks';
import { writeFileAtomic } from './storage/atomic.js';
import { LateWrite } from './storage/late-write.js';
import { tempDirectoryFor } from './storage/list-file.js';

/**
 * NOTE-11 (D-216): `.flint/locks.json`, the locked notes (docs/04 §2). While it can't be read every
 * note counts as locked, it is never written over, and it is read again whenever it is asked for. A
 * write that failed is tried again by itself.
 */
export class LocksFile {
  private readonly marks = new LockMarks();
  private reading: Promise<void> | null = null;
  /** What is here isn't in the file yet. */
  private unsaved = false;
  private readonly late = new LateWrite(() => this.write());
  private readonly path: string;

  constructor(folder: string) {
    this.path = join(folder, '.flint', 'locks.json');
  }

  load(): Promise<void> {
    this.reading ??= this.read().finally(() => (this.reading = null));
    return this.reading;
  }

  private async read(): Promise<void> {
    let text: string | null | undefined;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      text = (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
    }
    if (!this.unsaved) this.marks.take(text);
  }

  /** It can be read; if not, it is tried once more. */
  async ready(): Promise<boolean> {
    if (this.marks.broken) await this.load();
    return !this.marks.broken;
  }

  get broken(): boolean {
    return this.marks.broken;
  }

  /** Whether every lock here is in the file: one that isn't would be gone after a restart. */
  get kept(): boolean {
    return !this.unsaved;
  }

  isLocked(id: string): boolean {
    return this.marks.isLocked(id);
  }

  /** The user locks a note, or takes its lock off. False: the file can't be read. */
  async set(id: string, lock: boolean, now: Date): Promise<boolean> {
    if (!(await this.ready())) return false;
    if (this.marks.set(id, lock, now)) await this.save();
    return true;
  }

  /** SYNC-01 (04 §7): another device's change, taken when it is the later one. */
  async adopt(changes: Readonly<Record<string, LockChange>>, now: Date): Promise<boolean> {
    if (!(await this.ready())) return false;
    let changed = false;
    for (const [id, change] of Object.entries(changes))
      changed = this.marks.adopt(id, change, now) || changed;
    if (changed) await this.save();
    return changed;
  }

  changes(): Record<string, LockChange> {
    return this.marks.changes();
  }

  /** A quit: what couldn't be written, once more. */
  settled(): Promise<void> {
    return this.late.settled();
  }

  private save(): Promise<void> {
    this.unsaved = true;
    return this.late.now();
  }

  private async write(): Promise<void> {
    if (this.marks.broken) return;
    const text = this.marks.text();
    await mkdir(dirname(this.path), { recursive: true });
    await writeFileAtomic(this.path, text, { tempDirectory: tempDirectoryFor(this.path) });
    // (Changed while it was written: that is on its way.)
    if (text === this.marks.text()) this.unsaved = false;
  }
}
