import { PERSONAL_SPACE } from '@flint/core/spaces';
import type { FlintFiles } from './files';
import { MetaFile, SidebarFile } from './side-files';

/** Where the spaces are in the Flint folder (docs/04 §9). */
export const SPACES = 'Spaces';

/** The same files, seen from one of its folders. */
export function inFolder(files: FlintFiles, folder: string): FlintFiles {
  if (folder === '') return files;
  const at = (path: string): string => (path === '' ? folder : `${folder}/${path}`);
  return {
    list: (path) => files.list(at(path)),
    read: (path) => files.read(at(path)),
    write: (path, text) => files.write(at(path), text),
    readBytes: (path) => files.readBytes(at(path)),
    writeBytes: (path, content) => files.writeBytes(at(path), content),
    size: (path) => files.size(at(path)),
    rename: (from, to) => files.rename(at(from), at(to)),
    remove: (path) => files.remove(at(path)),
  };
}

/**
 * Lists that just came into a space and that nobody else there has: while Undo may still bring one
 * back, that space's rounds wait (SPACE-07). In memory: after a restart there is no Undo either.
 */
export class Arrivals {
  private readonly due = new Map<string, Map<string, number>>();

  set(space: string, list: string, due: number): void {
    const lists = this.due.get(space) ?? new Map<string, number>();
    this.due.set(space, lists.set(list, due));
  }

  /** Until when; null: it isn't one. */
  get(space: string, list: string): number | null {
    return this.due.get(space)?.get(list) ?? null;
  }

  delete(space: string, list: string): void {
    this.due.get(space)?.delete(list);
  }

  /** Those of a space that still wait; the others are forgotten. */
  waiting(space: string, now: number): string[] {
    const lists = this.due.get(space) ?? new Map<string, number>();
    for (const [list, due] of lists) if (due <= now) lists.delete(list);
    return [...lists.keys()];
  }
}

/**
 * A space on this phone (SPACE-11, docs/04 §9): the Flint folder itself (your own lists), or a
 * folder in `Spaces/` with a `space.json`. Its lists, groups, times and Trash are its own.
 */
export class Space {
  /** Another one when it becomes a space of your own (`renewSpace`). */
  id: string;
  name: string;
  /** In the Flint folder; empty for your own lists. */
  readonly folder: string;
  /** Its files, their paths from its folder. */
  readonly files: FlintFiles;
  readonly meta = new MetaFile();
  readonly sidebar = new SidebarFile();
  trashCount = 0;

  constructor(files: FlintFiles, id: string = PERSONAL_SPACE, name = '', folder = '') {
    this.id = id;
    this.name = name;
    this.folder = folder;
    this.files = inFolder(files, folder);
  }

  get own(): boolean {
    return this.id === PERSONAL_SPACE;
  }

  /** A path in it, from the Flint folder: unique among all spaces. */
  path(inside: string): string {
    return this.folder === '' ? inside : `${this.folder}/${inside}`;
  }
}
