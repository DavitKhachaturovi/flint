import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';

/**
 * Atomic writes (DATA-01, docs/04 §6): write a temporary file on the same volume, flush it to disk,
 * then rename it over the original. A crash or power loss leaves the old or the new file, never a
 * half-written one. On Windows, antivirus, the search indexer or OneDrive can hold a file for a
 * moment; the rename is retried with backoff instead of failing.
 */

/** Errors Windows reports while another process briefly holds the file. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 400, 800];

export interface AtomicWriteOptions {
  /** Folder for temporary files; must be on the same volume (Flint uses `.flint/tmp`). */
  readonly tempDirectory: string;
  /** Replaceable for tests. */
  readonly renameFile?: (from: string, to: string) => Promise<void>;
  readonly wait?: (ms: number) => Promise<void>;
  /** D-201: one try only (a held file is tried again later, without holding anything up). */
  readonly once?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function code(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

export async function writeFileAtomic(
  path: string,
  /** Text is written as UTF-8; bytes (pasted images, CAP-06) as they are. */
  text: string | Uint8Array,
  options: AtomicWriteOptions,
): Promise<void> {
  const renameFile = options.renameFile ?? rename;
  const wait = options.wait ?? sleep;
  await mkdir(options.tempDirectory, { recursive: true });
  const temp = join(
    options.tempDirectory,
    `${basename(path)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const handle = await open(temp, 'w');
  try {
    try {
      await (typeof text === 'string' ? handle.writeFile(text, 'utf8') : handle.writeFile(text));
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await renameFile(temp, path);
        return;
      } catch (error) {
        const delay = options.once ? undefined : RETRY_DELAYS_MS[attempt];
        if (delay === undefined || !TRANSIENT.has(code(error) ?? '')) throw error;
        await wait(delay);
      }
    }
  } catch (error) {
    // Also when the disk is full: tried again and again, they would keep it full.
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * A rename retried with backoff while Windows reports the path briefly held (a watcher, the
 * antivirus): S3c's Remove from this PC moves a whole space folder this way.
 */
export async function renameRetrying(
  from: string,
  to: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !TRANSIENT.has(code(error) ?? '')) throw error;
      await wait(delay);
    }
  }
}

/** Deletes a file, retried while Windows reports it held; one that isn't there is fine. */
export async function removeFile(
  path: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { force: true });
      return;
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !TRANSIENT.has(code(error) ?? '')) throw error;
      await wait(delay);
    }
  }
}

export type ReadResult =
  | { readonly kind: 'text'; readonly text: string }
  /** Not valid UTF-8: opened read-only so nothing is destroyed (docs/04 §6). */
  | { readonly kind: 'not-utf8' }
  | { readonly kind: 'missing' }
  /** Locked, or cloud-only and unavailable (D-24): shown plainly, never as an empty list. */
  | { readonly kind: 'unreadable'; readonly reason: string };

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Reads a list file as text, keeping a BOM (the format keeps it, docs/04 §6). */
export async function readListFile(path: string): Promise<ReadResult> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (code(error) === 'ENOENT') return { kind: 'missing' };
    return { kind: 'unreadable', reason: code(error) ?? String(error) };
  }
  try {
    return { kind: 'text', text: decoder.decode(bytes) };
  } catch {
    return { kind: 'not-utf8' };
  }
}
