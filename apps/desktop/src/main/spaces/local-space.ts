/**
 * SPACE-02 (D-190, docs/04 §9): a space's folder on this PC as its sync round sees it
 * (`LocalSpace`), through the workspace. Each write is made as another program's would be
 * (atomically, then the workspace reads it, DATA-06), so open views, undo and the editor see an
 * outside edit; each one runs in the workspace's queue together with the check that allows it
 * (`spaceRun`), so none of Flint's own writes slips in between. Nothing replaces a file: a new
 * list or a rename onto a taken name throws, and a list changed since the round read it is never
 * written over.
 */
import { link, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { parseDocument, type TaskNode } from '@flint/core';
import {
  isSafeAttachmentName,
  readSpaceFile,
  windowsKeys,
  writeSpaceFile,
  type LocalFiles,
  type LocalSpace,
  type SpaceMetaName,
} from '@flint/core/spaces';
import type { Workspace } from '../capture/workspace.js';
import { readListFile, writeFileAtomic } from '../storage/atomic.js';
import { tempDirectoryFor } from '../storage/list-file.js';
import { spaceFilePath } from '../storage/spaces.js';
import { stamp, trashFolder, trashedTaskText } from '../storage/trash.js';
import { markFromWeb } from './platform.js';

/** The space's bookkeeping files the folder doesn't hold itself (kept in app data, Proposed). */
export interface SpaceMetaStore {
  readMeta(name: SpaceMetaName): Promise<string | null>;
  writeMeta(name: SpaceMetaName, text: string): Promise<void>;
}

export interface FolderSpaceOptions {
  readonly workspace: () => Workspace;
  /** The space's ID (its `space.json`'s). */
  readonly space: string;
  /** A note being typed in with nothing saved yet (an open editor): left for the next round. */
  readonly busy: (listId: string) => boolean;
  readonly meta: SpaceMetaStore;
  readonly now?: () => number;
}

/** A local file changed in a way the round must not write over: the round stops, nothing lost. */
export class SpaceFolderError extends Error {
  readonly problem: 'gone' | 'unreadable' | 'changed' | 'taken';

  constructor(problem: SpaceFolderError['problem'], message: string) {
    super(message);
    this.name = 'SpaceFolderError';
    this.problem = problem;
  }
}

/** One key per file name as Windows sees it. */
const keyOf = (name: string): string => windowsKeys(name)[0] ?? name;

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export class FolderSpace implements LocalSpace {
  private readonly options: FolderSpaceOptions;
  /** What each list held when the round last read or wrote it (by Windows' key). */
  private readonly seen = new Map<string, string>();

  constructor(options: FolderSpaceOptions) {
    this.options = options;
  }

  private get workspace(): Workspace {
    return this.options.workspace();
  }

  private now(): Date {
    return new Date(this.options.now?.() ?? Date.now());
  }

  /** The space's folder now; a space gone from this PC (removed, folder moved) stops the round. */
  folder(): string {
    const space = this.workspace.spaces().find((each) => each.id === this.options.space);
    if (!space || space.id === 'personal')
      throw new SpaceFolderError('gone', `space ${this.options.space} isn't on this PC`);
    return space.folder;
  }

  private path(name: string): string {
    return join(this.folder(), `${name}.md`);
  }

  /** A list's text now; null when the file is gone. Unreadable stops the round (never "deleted"). */
  private async text(name: string): Promise<string | null> {
    const read = await readListFile(this.path(name));
    if (read.kind === 'missing') return null;
    if (read.kind !== 'text')
      throw new SpaceFolderError('unreadable', `${name} couldn't be read (${read.kind})`);
    return read.text;
  }

  async lists(): Promise<ReadonlyMap<string, string>> {
    const folder = this.folder();
    const out = new Map<string, string>();
    this.seen.clear();
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => {
      throw new SpaceFolderError('gone', `${folder} can't be read`);
    });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const name = entry.name.slice(0, -3);
      const read = await readListFile(join(folder, entry.name));
      // A file held by another program or being written (empty) would read as deleted, and the
      // round would delete it for everyone: the round waits instead.
      if (read.kind !== 'text' || read.text === '')
        throw new SpaceFolderError('unreadable', `${name} couldn't be read just now`);
      out.set(name, read.text);
      this.seen.set(keyOf(name), read.text);
    }
    return out;
  }

  async meta(): Promise<ReadonlyMap<SpaceMetaName, string>> {
    const out = new Map<SpaceMetaName, string>();
    const read = await readListFile(spaceFilePath(this.folder()));
    if (read.kind === 'text') out.set('space.json', read.text);
    for (const name of [
      'items.json',
      'groups.json',
      'removed.json',
      'compat.json',
      'people.json',
    ] as const) {
      const text = await this.options.meta.readMeta(name);
      if (text !== null) out.set(name, text);
    }
    return out;
  }

  async changedSince(name: string, text: string): Promise<boolean> {
    const id = this.workspace.listAt(this.path(name));
    if (id !== null && this.options.busy(id)) return true;
    return (await this.text(name)) !== text;
  }

  write(name: string, text: string): Promise<void> {
    return this.workspace.spaceRun(async () => {
      const path = this.path(name);
      const now = await this.text(name);
      // Only over what the round read (or wrote) under this name: anything else is a change here.
      if (now === null || now !== this.seen.get(keyOf(name)))
        throw new SpaceFolderError('changed', `${name} changed during the round`);
      await writeFileAtomic(path, text, { tempDirectory: tempDirectoryFor(path) });
      this.seen.set(keyOf(name), text);
      await this.workspace.syncWritten(path);
    });
  }

  create(name: string, text: string): Promise<void> {
    return this.workspace.spaceRun(async () => {
      const path = this.path(name);
      if (await exists(path)) throw new SpaceFolderError('taken', `${name} exists`);
      // Written whole under a temporary name, then linked in: the link fails on a name taken
      // meanwhile, so no file is ever replaced, and no half-written list is ever seen.
      const temp = join(tempDirectoryFor(path), `${randomBytes(6).toString('hex')}.new`);
      await writeFileAtomic(temp, text, { tempDirectory: tempDirectoryFor(path) });
      try {
        await link(temp, path).catch((error: unknown) => {
          throw (error as { code?: string }).code === 'EEXIST'
            ? new SpaceFolderError('taken', `${name} exists`)
            : error;
        });
      } finally {
        await rm(temp, { force: true });
      }
      this.seen.set(keyOf(name), text);
      await this.workspace.syncWritten(path);
    });
  }

  rename(from: string, to: string): Promise<void> {
    return this.workspace.spaceRun(async () => {
      const source = this.path(from);
      const target = this.path(to);
      const text = await this.text(from);
      if (text === null || text !== this.seen.get(keyOf(from)))
        throw new SpaceFolderError('changed', `${from} changed during the round`);
      // A name differing only in case is the same file to Windows: renamed in place.
      if (keyOf(from) !== keyOf(to) && (await exists(target)))
        throw new SpaceFolderError('taken', `${to} exists`);
      await rename(source, target);
      this.seen.delete(keyOf(from));
      this.seen.set(keyOf(to), text);
      await this.workspace.syncWritten(source);
      await this.workspace.syncWritten(target);
    });
  }

  trash(name: string): Promise<void> {
    return this.workspace.spaceRun(async () => {
      const path = this.path(name);
      const text = await this.text(name);
      if (text === null) return;
      if (text !== this.seen.get(keyOf(name)))
        throw new SpaceFolderError('changed', `${name} changed during the round`);
      // Through the workspace's own delete: into the space's Trash, and Undo-able.
      if (this.workspace.listAt(path) === null) await this.workspace.syncWritten(path);
      const id = this.workspace.listAt(path);
      if (id === null) throw new SpaceFolderError('unreadable', `${name} isn't loaded`);
      const outcome = await this.workspace.deleteList(id, this.now());
      if (!outcome.ok) throw new SpaceFolderError('changed', `${name}: ${outcome.problem}`);
      this.seen.delete(keyOf(name));
    });
  }

  async trashTask(name: string, block: string): Promise<void> {
    const document = parseDocument(`${block}\n`);
    const task = document.blocks.find((entry): entry is TaskNode => entry.kind === 'task');
    if (!task) return;
    const folder = this.folder();
    const id = this.workspace.listAt(this.path(name)) ?? `file:${name}`;
    const now = this.now();
    const trash = trashFolder(folder);
    await mkdir(trash, { recursive: true });
    const path = join(trash, `${stamp(now)}-task-${task.key}.md`);
    await writeFileAtomic(path, trashedTaskText(task, { id, name }, now), {
      tempDirectory: join(folder, '.flint', 'tmp'),
    });
  }

  async writeMeta(name: SpaceMetaName, text: string): Promise<void> {
    if (name !== 'space.json') {
      await this.options.meta.writeMeta(name, text);
      return;
    }
    // The space's own file: its name may change (renamed by a member), never its ID, and only to
    // a name Flint accepts; anything else in it is kept as it came.
    const path = spaceFilePath(this.folder());
    const here = readSpaceFile(
      await readListFile(path).then((read) => (read.kind === 'text' ? read.text : null)),
    );
    const theirs = readSpaceFile(text);
    if (!here) throw new SpaceFolderError('gone', `${basename(path)} can't be read`);
    const next = theirs && theirs.id === here.id ? theirs : here;
    const written = writeSpaceFile(next);
    await this.workspace.spaceRun(async () => {
      await writeFileAtomic(path, written, { tempDirectory: join(this.folder(), '.flint', 'tmp') });
    });
    await this.workspace.spacesChanged();
  }
}

/**
 * D-190 Q8, Q11: a space's `attachments/` folder as its attachments round sees it. Only plain
 * attachment names are read or written; one from the space never replaces a file (linked in under
 * its name, which fails when the name is taken, in any case) and is marked as from the internet.
 */
export class SpaceAttachments implements LocalFiles {
  private readonly folder: () => string;
  private readonly mark: (path: string) => Promise<void>;

  constructor(folder: () => string, mark: (path: string) => Promise<void> = markFromWeb) {
    this.folder = folder;
    this.mark = mark;
  }

  private path(name: string): string | null {
    return isSafeAttachmentName(name) ? join(this.folder(), 'attachments', name) : null;
  }

  async read(name: string): Promise<Uint8Array | null> {
    const path = this.path(name);
    if (path === null) return null;
    const data = await readFile(path).catch(() => null);
    return data ? new Uint8Array(data) : null;
  }

  async write(name: string, data: Uint8Array): Promise<void> {
    const path = this.path(name);
    if (path === null) throw new SpaceFolderError('taken', `${name} isn't an attachment name`);
    if (await exists(path)) throw new SpaceFolderError('taken', `${name} exists`);
    const folder = join(this.folder(), 'attachments');
    await mkdir(folder, { recursive: true });
    const temp = join(this.folder(), '.flint', 'tmp', `${randomBytes(6).toString('hex')}.new`);
    await writeFileAtomic(temp, data, { tempDirectory: join(this.folder(), '.flint', 'tmp') });
    try {
      await link(temp, path).catch((error: unknown) => {
        throw (error as { code?: string }).code === 'EEXIST'
          ? new SpaceFolderError('taken', `${name} exists`)
          : error;
      });
    } finally {
      await rm(temp, { force: true });
    }
    await this.mark(path);
  }
}
