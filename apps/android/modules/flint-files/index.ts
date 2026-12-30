/**
 * The Flint folder on the phone (docs/04 §8, DATA-01): the native module's typed face, as the
 * workspace's file system (`src/workspace/files.ts`); and beside it what sync remembers (§7).
 */
import type { ZipCodec } from '@flint/core/spaces';
import { requireNativeModule } from 'expo';
import type { FileEntry, FileRead, FlintFiles } from '../../src/workspace/files';

type Root = 'Flint' | 'sync';

interface NativeFiles {
  list(root: Root, path: string): Promise<FileEntry[]>;
  read(root: Root, path: string): Promise<FileRead>;
  write(root: Root, path: string, text: string): Promise<void>;
  readBytes(root: Root, path: string): Promise<Uint8Array | null>;
  writeBytes(root: Root, path: string, content: Uint8Array): Promise<void>;
  size(root: Root, path: string): Promise<number | null>;
  rename(root: Root, from: string, to: string): Promise<void>;
  remove(root: Root, path: string): Promise<void>;
  deflate(data: Uint8Array): Uint8Array;
  inflate(data: Uint8Array, size: number): Uint8Array;
  sha256(data: Uint8Array): string;
}

const native = requireNativeModule<NativeFiles>('FlintFiles');

const filesIn = (root: Root): FlintFiles => ({
  list: (path) => native.list(root, path),
  read: (path) => native.read(root, path),
  write: (path, text) => native.write(root, path, text),
  readBytes: (path) => native.readBytes(root, path),
  writeBytes: (path, content) => native.writeBytes(root, path, content),
  size: (path) => native.size(root, path),
  rename: (from, to) => native.rename(root, from, to),
  remove: (path) => native.remove(root, path),
});

export const phoneFiles: FlintFiles = filesIn('Flint');
export const syncFiles: FlintFiles = filesIn('sync');

/** What a space's files need of the platform (docs/04 §9): never more than `size` bytes come out. */
export const phoneCodec: ZipCodec = {
  deflate: (data) => native.deflate(data),
  inflate: (data, size) => native.inflate(data, size),
};
export const phoneHash = (data: Uint8Array): string => native.sha256(data);
