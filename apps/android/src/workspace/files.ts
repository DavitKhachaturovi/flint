/**
 * The file system the phone's workspace works on (docs/05 §8, docs/04 §8): paths are relative to the
 * Flint folder, with `/`. The app uses the native module (`modules/flint-files`), tests the one in
 * memory (`memory-files.ts`).
 */
export interface FileEntry {
  readonly name: string;
  readonly directory: boolean;
  /** Last written, epoch milliseconds. */
  readonly modified: number;
}

export type FileRead =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'missing' }
  /** Not valid UTF-8, or the phone couldn't read it: shown, never written over (docs/04 §6). */
  | { readonly kind: 'not-utf8' }
  | { readonly kind: 'unreadable' };

export interface FlintFiles {
  /** What is directly in a folder; none when the folder isn't there. */
  list(path: string): Promise<readonly FileEntry[]>;
  read(path: string): Promise<FileRead>;
  /** Atomic (DATA-01): the old file or the new one, never half of one. Folders are made. */
  write(path: string, text: string): Promise<void>;
  /** An attachment's content as it is; null when it isn't there. */
  readBytes(path: string): Promise<Uint8Array | null>;
  /** As atomic as `write`. */
  writeBytes(path: string, content: Uint8Array): Promise<void>;
  size(path: string): Promise<number | null>;
  /** Fails when `to` is another file. */
  rename(from: string, to: string): Promise<void>;
  /** A file that isn't there is fine. */
  remove(path: string): Promise<void>;
}

export async function readText(files: FlintFiles, path: string): Promise<string | null> {
  const read = await files.read(path);
  return read.kind === 'text' ? read.text : null;
}
