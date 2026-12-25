/**
 * The Flint folder on the phone (docs/04 §8, DATA-01): the native module's typed face, as the
 * workspace's file system (`src/workspace/files.ts`).
 */
import { requireNativeModule } from 'expo';
import type { FileEntry, FileRead, FlintFiles } from '../../src/workspace/files';

interface NativeFiles {
  list(path: string): Promise<FileEntry[]>;
  read(path: string): Promise<FileRead>;
  write(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

const native = requireNativeModule<NativeFiles>('FlintFiles');

export const phoneFiles: FlintFiles = {
  list: (path) => native.list(path),
  read: (path) => native.read(path),
  write: (path, text) => native.write(path, text),
  rename: (from, to) => native.rename(from, to),
  remove: (path) => native.remove(path),
};
