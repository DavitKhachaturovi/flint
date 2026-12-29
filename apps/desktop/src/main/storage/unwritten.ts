import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Op } from '@flint/core';
import { writeFileAtomic } from './atomic.js';

/**
 * D-201: changes that couldn't be written to their list or note (another program holds the file, a
 * full disk). The workspace keeps them in memory and tries again by itself; `unwritten.json` in app
 * data keeps them across a quit, a crash or a power cut, for the next start to write.
 */

/** Why it couldn't be written, as the message says it. */
export type UnwrittenReason = 'held' | 'protected' | 'full' | 'other';

export interface UnwrittenEntry {
  readonly path: string;
  /** The list's ID: it is found again by it when its file was renamed meanwhile. */
  readonly id: string | null;
  readonly name: string;
  readonly mode: string;
  /** The file's text when the first write failed (null: there was none). */
  readonly base: string | null;
  /** What the file would have now: found there, the changes are written already. */
  readonly result: string;
  /** The changes, in order, for a file that changed meanwhile. */
  readonly ops: readonly Op[];
  readonly since: number;
  readonly reason: UnwrittenReason;
}

export async function reasonOf(error: unknown, path: string): Promise<UnwrittenReason> {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'full';
  if (!/^(EPERM|EBUSY|EACCES)$/.test(code) && !/cannot save|being written/.test(String(error)))
    return 'other';
  // Marked read-only in Windows, or only in use?
  return stat(path).then(
    ({ mode }) => ((mode & 0o200) === 0 ? 'protected' : 'held'),
    () => 'held',
  );
}

/** How long until the next try, by how many failed in a row. */
export function retryDelay(failures: number): number {
  return [2000, 4000, 8000][failures - 1] ?? 15_000;
}

const isEntry = (value: unknown): value is UnwrittenEntry => {
  const entry = value as Partial<UnwrittenEntry> | null;
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.path === 'string' &&
    typeof entry.name === 'string' &&
    typeof entry.result === 'string' &&
    (entry.base === null || typeof entry.base === 'string') &&
    Array.isArray(entry.ops)
  );
};

export class UnwrittenFile {
  private readonly path: string;
  private readonly log: (text: string) => void;
  private queue: Promise<void> = Promise.resolve();
  private next: readonly UnwrittenEntry[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly again: number;
  private refused = false;
  /** Whether what it was last given is on disk. */
  safe = true;

  constructor(path: string, log: (text: string) => void = () => undefined, again = 15_000) {
    this.again = again;
    this.path = path;
    this.log = log;
  }

  async load(): Promise<UnwrittenEntry[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.path, 'utf8'));
      return Array.isArray(value) ? value.filter(isEntry) : [];
    } catch {
      return [];
    }
  }

  /** The entries as they are now; one write at a time, the latest wins. */
  set(entries: readonly UnwrittenEntry[]): void {
    const waiting = this.next !== null;
    clearTimeout(this.timer);
    this.next = entries;
    this.safe = false;
    if (waiting) return;
    this.queue = this.queue.then(async () => {
      const now = this.next ?? [];
      this.next = null;
      try {
        if (now.length === 0) await rm(this.path, { force: true });
        else {
          await mkdir(dirname(this.path), { recursive: true });
          await writeFileAtomic(this.path, JSON.stringify(now), {
            tempDirectory: join(dirname(this.path), 'tmp'),
            // Refused the last time: one try, so a quit needn't wait for it.
            ...(this.refused && { once: true }),
          });
        }
        this.refused = false;
        if (this.next === null) this.safe = true;
      } catch (error) {
        this.refused = true;
        this.log(`unwritten changes not kept for the next start: ${String(error)}`);
        // Neither lost for the next start, nor left behind once they are written.
        if (this.next === null) {
          this.timer = setTimeout(() => this.set(now), this.again);
          this.timer.unref();
        }
      }
    });
  }

  settled(): Promise<void> {
    return this.queue;
  }
}
