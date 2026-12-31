/**
 * SPACE-02 (D-190, docs/04 §9): a space's folder on this PC as its sync round sees it
 * (`LocalSpace`), through the workspace. Each write is made as another program's would be
 * (atomically, then the workspace reads it, DATA-06), so open views, undo and the editor see an
 * outside edit; each one runs in the workspace's queue together with the check that allows it
 * (`spaceRun`), so none of Flint's own writes slips in between. Nothing replaces a file: a new
 * list or a rename onto a taken name throws, and a list changed since the round read it is never
 * written over.
 */
import { constants } from 'node:fs';
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { parseDocument, type TaskNode } from '@flint/core';
import {
  isSafeAttachmentName,
  listIdOf,
  readSpaceFile,
  readSpaceGroups,
  readSpaceItems,
  windowsKeys,
  writeSpaceFile,
  writeSpaceGroups,
  writeSpaceItems,
  withUnshared,
  copyMayGo,
  followMoves,
  freeSpaceName,
  PERSONAL_SPACE,
  type MineEntry,
  type MineFile,
  type MovedTo,
  type SpaceRemoval,
  type ItemTimes,
  type SpaceItem,
  type LocalFiles,
  type LocalSpace,
  type SpaceMetaName,
} from '@flint/core/spaces';
import { SpaceFolderError } from '@flint/core/space-sync';
import type { Workspace } from '../capture/workspace.js';
import { readListFile, writeFileAtomic } from '../storage/atomic.js';
import { tempDirectoryFor } from '../storage/list-file.js';
import { spaceFilePath } from '../storage/spaces.js';
import { stamp, trashFolder, trashedTaskText } from '../storage/trash.js';
import { localStamp, parseStamp } from '../task-meta.js';
import { markFromWeb } from './platform.js';
import { unsharingTurn } from './space-data.js';

/** The space's bookkeeping files the folder doesn't hold itself (kept in app data, Proposed). */
export interface SpaceMetaStore {
  readMeta(name: SpaceMetaName): Promise<string | null>;
  writeMeta(name: SpaceMetaName, text: string): Promise<void>;
  /** D-195: its name for everyone, when it has another here ("Home 2": its own was taken). */
  readSharedName?(): Promise<string | null>;
  writeSharedName?(name: string | null): Promise<void>;
  /** D-190 Q15: lists moved out here, waiting for the next round (`SpaceData`'s). */
  readUnsharing?(): Promise<Map<string, number>>;
  writeUnsharing?(unsharing: ReadonlyMap<string, number>): Promise<void>;
  /** D-190 Q15: lists another member took out, kept here out of the space's sync. */
  readDetached?(): Promise<Map<string, { by: string; at: number }>>;
  writeDetached?(detached: ReadonlyMap<string, { by: string; at: number }>): Promise<void>;
  /** D-224 Q5: your own file for the space: what your devices took out of it, and where it went. */
  readOwn?(): Promise<MineFile>;
  /** Copies that went to the Trash by themselves, with when the list was taken out. */
  readTidied?(): Promise<Map<string, number>>;
  noteTidied?(id: string, at: number): Promise<void>;
}

export interface FolderSpaceOptions {
  readonly workspace: () => Workspace;
  /** The space's ID (its `space.json`'s). */
  readonly space: string;
  /** A note being typed in with nothing saved yet (an open editor): left for the next round. */
  readonly busy: (listId: string) => boolean;
  readonly meta: SpaceMetaStore;
  /** This member's address (the space's account here): who took a list out (Q15). */
  readonly member?: () => Promise<string | null>;
  /** D-224 Q5: whether your own drive has that list and brings it here next. */
  readonly offered?: (listId: string) => boolean;
  /** Such a copy went: your own drive's comes now. */
  readonly bring?: () => void;
  /** Your own file for another space, as this PC knows it. */
  readonly ownOf?: (space: string) => Promise<MineFile>;
  readonly now?: () => number;
}

export { SpaceFolderError };

/** One key per file name as Windows sees it. */
const keyOf = (name: string): string => windowsKeys(name)[0] ?? name;

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * A file written whole under a temporary name put in under its own, never over a file of that
 * name: a hard link fails when the name is taken. Where hard links don't work (exFAT, FAT32, some
 * network shares: the review of S2's app side), a copy that likewise refuses a taken name.
 */
async function placeNew(temp: string, path: string, name: string): Promise<void> {
  const taken = (error: unknown): boolean => (error as { code?: string }).code === 'EEXIST';
  try {
    await link(temp, path);
  } catch (error) {
    if (taken(error)) throw new SpaceFolderError('taken', `${name} exists`);
    try {
      await copyFile(temp, path, constants.COPYFILE_EXCL);
    } catch (copyError) {
      if (taken(copyError)) throw new SpaceFolderError('taken', `${name} exists`);
      throw copyError;
    }
  }
}

/** Whether two paths are one file (a name in another case or Unicode form may be another file). */
async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    stat(a, { bigint: true }).catch(() => null),
    stat(b, { bigint: true }).catch(() => null),
  ]);
  return x !== null && y !== null && x.ino === y.ino && x.dev === y.dev;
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
    // D-190 Q15: a list another member took out stays in the folder, out of the space's sync.
    const detached =
      (await this.options.meta.readDetached?.()) ?? new Map<string, { by: string; at: number }>();
    const present = new Set<string>();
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
      const id = listIdOf(name, read.text);
      present.add(id);
      const gone = detached.get(id);
      if (gone !== undefined) {
        if (await this.tidied(name, id, read.text, gone)) present.delete(id);
        continue;
      }
      out.set(name, read.text);
      this.seen.set(keyOf(name), read.text);
    }
    // D-190 Q15 (the S3 review): a list moved out whose Undo isn't gone yet would read as deleted
    // for everyone; the round waits until it is recorded as taken out (or back by Undo).
    const now = this.now().getTime();
    const unsharing = (await this.options.meta.readUnsharing?.()) ?? new Map<string, number>();
    for (const [id, due] of unsharing)
      if (due > now && !present.has(id))
        throw new SpaceFolderError('waiting', `a list moved out of the space is still undoable`);
    // A detached list moved to Personal or removed: its record goes.
    if ([...detached.keys()].some((id) => !present.has(id)))
      await this.options.meta.writeDetached?.(
        new Map([...detached].filter(([id]) => present.has(id))),
      );
    return out;
  }

  /**
   * D-224 Q5: a copy of a list you took out of the space yourself, on another device: it goes to the
   * Trash once the list is where it went, with all that the copy says. Someone else's stays.
   */
  private async tidied(
    name: string,
    id: string,
    text: string,
    { by, at }: { readonly by: string; readonly at: number },
  ): Promise<boolean> {
    const { meta, member, offered, bring, ownOf, space, busy } = this.options;
    if (!meta.readOwn || !meta.readTidied || !meta.noteTidied) return false;
    const account = await member?.();
    if (!account || by.toLowerCase() !== account) return false;
    const loaded = this.workspace.listAt(this.path(name));
    if (loaded === null || busy(loaded)) return false;
    // (Restored from the Trash: it was wanted.)
    if ((await meta.readTidied()).get(id) === at) return false;
    const mine = await meta.readOwn();
    const own = async (each: string): Promise<MineFile> =>
      each === space || !ownOf ? mine : ownOf(each);
    const { first, to, as } = await followMoves(
      space,
      id,
      async (each) => (await own(each)).moved ?? new Map<string, MovedTo>(),
    );
    if (to === space && as === id) return false;
    const moved = this.workspace.textElsewhere(as, to, to === space ? '' : space);
    const tasks =
      to === null || to === PERSONAL_SPACE ? new Map<string, MineEntry>() : (await own(to)).tasks;
    const next = moved === null && to === PERSONAL_SPACE && offered?.(as) === true;
    const may = copyMayGo({
      copy: text,
      move: first,
      moved,
      offered: next,
      known: (task, field) => tasks.get(task)?.[field] !== undefined,
      now: this.now(),
    });
    if (!may) return false;
    this.seen.set(keyOf(name), text);
    try {
      await this.trash(name);
      await meta.noteTidied(id, at);
      if (next) bring?.();
      return true;
    } catch {
      // Changed this very moment, or held by another program: the next round looks again.
      this.seen.delete(keyOf(name));
      return false;
    }
  }

  async meta(): Promise<ReadonlyMap<SpaceMetaName, string>> {
    const out = new Map<SpaceMetaName, string>();
    const read = await readListFile(spaceFilePath(this.folder()));
    if (read.kind === 'text') {
      const shared = (await this.options.meta.readSharedName?.()) ?? null;
      const file = shared === null ? null : readSpaceFile(read.text);
      out.set(
        'space.json',
        file && shared !== null ? writeSpaceFile({ ...file, name: shared }) : read.text,
      );
    }
    // The space's groups, from its sidebar (every group in a space is shared).
    out.set('groups.json', writeSpaceGroups(this.workspace.syncGroups(this.options.space)));
    // Who created and changed what, from the space's own meta.json (D-190 Q12).
    out.set('items.json', writeSpaceItems(this.items()));
    await this.recordUnshared();
    for (const name of ['removed.json', 'compat.json', 'people.json'] as const) {
      const text = await this.options.meta.readMeta(name);
      if (text !== null) out.set(name, text);
    }
    return out;
  }

  /**
   * D-190 Q15: lists moved out of the space here go into its `removed.json` (kept here first, so
   * the record survives a failed round); one an Undo brought back is forgotten.
   */
  private recordUnshared(): Promise<void> {
    return unsharingTurn(this.options.space, () => this.recordNow());
  }

  private async recordNow(): Promise<void> {
    const unsharing = (await this.options.meta.readUnsharing?.()) ?? new Map<string, number>();
    if (unsharing.size === 0) return;
    const member = (await this.options.member?.()) ?? null;
    const here = new Set(
      this.workspace.spaceItemIds(this.options.space).map((each) => each.listId),
    );
    // Each waits until its time (the move's Undo gone); one an Undo brought back is forgotten.
    const now = this.now().getTime();
    let removed = (await this.options.meta.readMeta('removed.json')) ?? undefined;
    const waiting = new Map<string, number>();
    let recorded = false;
    for (const [id, due] of unsharing) {
      // (Also while it is still here: its file may be about to leave.)
      if (due > now) {
        waiting.set(id, due);
        continue;
      }
      if (here.has(id)) continue;
      // Never up without its record (it would read as deleted for everyone): the round waits.
      if (member === null)
        throw new SpaceFolderError('waiting', "a list moved out waits for this PC's account");
      removed = withUnshared(removed, [id], member, due);
      recorded = true;
    }
    if (recorded && removed !== undefined)
      await this.options.meta.writeMeta('removed.json', removed);
    if (waiting.size !== unsharing.size) await this.options.meta.writeUnsharing?.(waiting);
  }

  /** D-190 Q15: another member took this list out: it stays here as it is, out of the sync. */
  async detach(name: string, id: string, removal: SpaceRemoval): Promise<void> {
    const store = this.options.meta;
    if (!store.readDetached || !store.writeDetached) return this.trash(name);
    const detached = await store.readDetached();
    detached.set(id, { by: removal.by, at: removal.at });
    await store.writeDetached(detached);
    this.seen.delete(keyOf(name));
  }

  /**
   * A new list's name held by a detached list's file (only on this PC): that file moves aside,
   * "Groceries (not shared)", so the space's list can come in.
   */
  private async moveDetachedAside(name: string): Promise<void> {
    const detached =
      (await this.options.meta.readDetached?.()) ?? new Map<string, { by: string; at: number }>();
    const text = await this.text(name);
    if (text === null || !detached.has(listIdOf(name, text))) return;
    const source = this.path(name);
    for (let n = 1; n < 100; n++) {
      const aside = n === 1 ? `${name} (not shared)` : `${name} (not shared ${n})`;
      const target = this.path(aside);
      if (await exists(target)) continue;
      await rename(source, target);
      await this.workspace.syncWritten(source);
      await this.workspace.syncWritten(target);
      return;
    }
  }

  /** The space's lists and tasks as its `.flint/meta.json` has them. */
  private items(): Map<string, SpaceItem> {
    const times = (id: string): ItemTimes | null => {
      const meta = this.workspace.meta.get(id);
      if (!meta) return null;
      const c = parseStamp(meta.created)?.getTime();
      const t = parseStamp(meta.lastTouched)?.getTime();
      return {
        ...(c !== undefined && { c }),
        ...(t !== undefined && { t }),
        ...(meta.createdPerson !== undefined && { cp: meta.createdPerson }),
        ...(meta.touchedPerson !== undefined && { tp: meta.touchedPerson }),
        ...(meta.createdBy !== undefined && { cb: meta.createdBy }),
        ...(meta.touchedBy !== undefined && { tb: meta.touchedBy }),
      };
    };
    const out = new Map<string, SpaceItem>();
    for (const { listId, tasks } of this.workspace.spaceItemIds(this.options.space)) {
      const entries = new Map<string, ItemTimes>();
      for (const id of tasks) {
        const entry = times(id);
        if (entry) entries.set(id, entry);
      }
      const own = times(listId);
      if (own || entries.size > 0) out.set(listId, { ...own, tasks: entries });
    }
    return out;
  }

  async changedSince(name: string, text: string): Promise<boolean> {
    const id = this.workspace.listAt(this.path(name));
    if (id !== null && this.options.busy(id)) return true;
    return (await this.text(name)) !== text;
  }

  write(name: string, text: string): Promise<boolean> {
    return this.workspace.spaceRun(async () => {
      const path = this.path(name);
      const now = await this.text(name);
      // Only over what the round read (or wrote) under this name, and never while a note is being
      // typed in: anything else is a change here, left for the next round.
      if (now === null || now !== this.seen.get(keyOf(name))) return false;
      const id = this.workspace.listAt(path);
      if (id !== null && this.options.busy(id)) return false;
      await writeFileAtomic(path, text, { tempDirectory: tempDirectoryFor(path) });
      this.seen.set(keyOf(name), text);
      await this.workspace.syncWritten(path);
      return true;
    });
  }

  create(name: string, text: string): Promise<void> {
    return this.workspace.spaceRun(async () => {
      const path = this.path(name);
      if (await exists(path)) await this.moveDetachedAside(name);
      if (await exists(path)) throw new SpaceFolderError('taken', `${name} exists`);
      // Written whole under a temporary name, then linked in: the link fails on a name taken
      // meanwhile, so no file is ever replaced, and no half-written list is ever seen.
      const temp = join(tempDirectoryFor(path), `${randomBytes(6).toString('hex')}.new`);
      await writeFileAtomic(temp, text, { tempDirectory: tempDirectoryFor(path) });
      try {
        await placeNew(temp, path, name);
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
      // A detached list holding the name (only on this PC) moves aside first (the S3 review).
      if (keyOf(from) !== keyOf(to) && (await exists(target))) await this.moveDetachedAside(to);
      // A name differing only in case is the same file to Windows: renamed in place. Only when it
      // really is the same file: two Unicode forms of a name are two files to NTFS.
      if (await exists(target)) {
        if (keyOf(from) !== keyOf(to) || !(await sameFile(source, target)))
          throw new SpaceFolderError('taken', `${to} exists`);
      }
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
    if (name === 'items.json') {
      // Into the space's meta.json: the earlier created, the later changed, who did each.
      const stamp = (ms: number | undefined): string | undefined =>
        ms === undefined ? undefined : localStamp(new Date(ms));
      const adopt = (id: string, entry: ItemTimes): void => {
        this.workspace.meta.adopt(id, stamp(entry.c), stamp(entry.t));
        this.workspace.meta.adoptAgents(id, entry.cb, entry.tb);
        this.workspace.meta.adoptPeople(id, entry.cp, entry.tp);
      };
      for (const [listId, item] of readSpaceItems(text)) {
        adopt(listId, item);
        for (const [id, entry] of item.tasks) adopt(id, entry);
      }
      return;
    }
    if (name === 'groups.json') {
      // Into the space's sidebar: groups made, renamed, their lists set; groups gone removed.
      const groups = readSpaceGroups(text);
      const kept = new Set(groups.map((group) => group.id));
      const removed = this.workspace
        .syncGroups(this.options.space)
        .map((group) => group.id)
        .filter((id) => !kept.has(id));
      await this.workspace.applySyncGroups(groups, removed, this.options.space);
      return;
    }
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
    const known = (await this.options.meta.readSharedName?.()) ?? here.name;
    const came = theirs && theirs.id === here.id ? theirs : here;
    // Its name of its own here stays, until a member really renames the space: then it gets the new
    // one, with a number where that is taken here, and everyone else's stays what they chose.
    let shown = here.name;
    if (came.name !== known) {
      const { space } = this.options;
      shown = freeSpaceName(
        came.name,
        this.workspace.spaces().flatMap((each) => (each.id === space ? [] : [each.name])),
      );
      await this.options.meta.writeSharedName?.(shown === came.name ? null : came.name);
    }
    const next = { ...came, name: shown };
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

  async size(name: string): Promise<number | null> {
    const path = this.path(name);
    if (path === null) return null;
    return stat(path).then(
      (info) => (info.isFile() ? info.size : null),
      () => null,
    );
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
      // Marked before it is put in place: never an unmarked file from someone else, even after a
      // crash (the stream belongs to the file, so the link has it too).
      await this.mark(temp);
      await placeNew(temp, path, name);
    } finally {
      await rm(temp, { force: true });
    }
    // Again on the file in place, for a copy (where hard links don't work) on a drive that keeps it.
    await this.mark(path);
  }
}
