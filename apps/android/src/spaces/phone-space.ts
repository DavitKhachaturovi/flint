import {
  copyMayGo,
  followMoves,
  freeSpaceName,
  isSafeAttachmentName,
  listIdOf,
  PERSONAL_SPACE,
  readSpaceFile,
  readSpaceGroups,
  readSpaceItems,
  windowsKeys,
  withUnshared,
  writeSpaceFile,
  writeSpaceGroups,
  writeSpaceItems,
  type LocalFiles,
  type LocalSpace,
  type MineEntry,
  type MineFile,
  type MovedTo,
  type SpaceMetaName,
  type SpaceRemoval,
} from '@flint/core/spaces';
import { SpaceFolderError } from '@flint/core/space-sync';
import type { Workspace } from '../workspace/workspace';
import type { Detached, PhoneSpaceData } from './space-data';

const keyOf = (name: string): string => windowsKeys(name)[0] ?? name;

/**
 * A space's folder as its sync round sees it (SPACE-02, SPACE-11), as the desktop's `FolderSpace`:
 * through the workspace, each write in its queue together with the check that allows it. Nothing
 * replaces a file: a list changed here since the round read it is left for the next one, and a name
 * that is taken throws.
 */
export class PhoneSpace implements LocalSpace {
  private readonly options: {
    readonly workspace: Workspace;
    readonly space: string;
    readonly data: PhoneSpaceData;
    /** Its text is in an open editor and may not be saved yet. */
    readonly typing: (listId: string) => boolean;
    readonly now?: () => number;
    /** D-224 Q5: whether your own drive has that list and brings it here next. */
    readonly offered?: (listId: string) => boolean;
    /** Such a copy went: your own drive's comes now. */
    readonly bring?: () => void;
    /** Your own file for another space, as this phone knows it. */
    readonly ownOf?: (space: string) => Promise<MineFile>;
  };
  /** What each list held when the round last read or wrote it. */
  private readonly seen = new Map<string, string>();

  constructor(options: PhoneSpace['options']) {
    this.options = options;
  }

  private now(): Date {
    return new Date(this.options.now?.() ?? Date.now());
  }

  /** A space gone from this phone stops the round. */
  private get here(): { readonly workspace: Workspace; readonly space: string } {
    const { workspace, space } = this.options;
    if (workspace.leaving.has(space) || !workspace.spaces().some(({ id }) => id === space))
      throw new SpaceFolderError('gone', `space ${space} isn't on this phone`);
    return { workspace, space };
  }

  private typedIn(name: string): boolean {
    const { workspace, space } = this.here;
    const id = workspace.spaceList(space, name);
    return id !== null && this.options.typing(id);
  }

  async lists(): Promise<ReadonlyMap<string, string>> {
    const { workspace, space } = this.here;
    const out = new Map<string, string>();
    this.seen.clear();
    // A list on the disk that the app doesn't have (its folder couldn't be read whole at the start)
    // would read as deleted for everyone.
    const unread = await workspace.unreadIn(space).catch(() => 'the folder');
    if (unread !== null) throw new SpaceFolderError('unreadable', `${unread} couldn't be read`);
    const detached = await this.options.data.readDetached();
    const present = new Set<string>();
    for (const [name, text] of await workspace.spaceTexts(space)) {
      // One that can't be read, or is empty, would read as deleted for everyone: the round waits.
      if (text === null || text === '')
        throw new SpaceFolderError('unreadable', `${name} couldn't be read just now`);
      const id = listIdOf(name, text);
      present.add(id);
      // (Taken out by another member: it stays here, out of the space's sync.)
      const gone = detached.get(id);
      if (gone !== undefined) {
        if (await this.tidied(name, id, text, gone)) present.delete(id);
        continue;
      }
      out.set(name, text);
      this.seen.set(keyOf(name), text);
    }
    // SPACE-07: one that just came in isn't shared, and one that left doesn't read as deleted, while
    // Undo may still bring it back: the round waits.
    const now = this.now().getTime();
    if (workspace.arriving.waiting(space, now).some((id) => present.has(id)))
      throw new SpaceFolderError('waiting', 'a list moved into the space is still undoable');
    for (const [id, due] of await this.options.data.readUnsharing())
      if (due > now && !present.has(id))
        throw new SpaceFolderError('waiting', 'a list moved out of the space is still undoable');
    const kept = new Map([...detached].filter(([id]) => present.has(id)));
    if (kept.size !== detached.size) await this.options.data.writeDetached(kept);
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
    { by, at }: Detached,
  ): Promise<boolean> {
    const { workspace, space } = this.here;
    const { data, offered, bring, ownOf } = this.options;
    const account = (await data.readLink())?.account.toLowerCase();
    if (account === undefined || by.toLowerCase() !== account || this.typedIn(name)) return false;
    // (Restored from the Trash: it was wanted.)
    if ((await data.readTidied()).get(id) === at) return false;
    const own = (each: string): Promise<MineFile> =>
      each === space || !ownOf ? data.readOwn() : ownOf(each);
    const { first, to, as } = await followMoves(
      space,
      id,
      async (each) => (await own(each)).moved ?? new Map<string, MovedTo>(),
    );
    if (to === space && as === id) return false;
    const moved = workspace.textElsewhere(as, to, to === space ? '' : space);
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
    if (!(await workspace.spaceTrash(space, name, text, this.now()))) return false;
    await data.noteTidied(id, at);
    if (next) bring?.();
    return true;
  }

  async meta(): Promise<ReadonlyMap<SpaceMetaName, string>> {
    const { workspace, space } = this.here;
    const { data } = this.options;
    const out = new Map<SpaceMetaName, string>();
    const text = await workspace.spaceFile(space);
    const file = readSpaceFile(text);
    if (text !== null) {
      const shared = await data.readSharedName();
      out.set(
        'space.json',
        file && shared !== null ? writeSpaceFile({ ...file, name: shared }) : text,
      );
    }
    out.set('groups.json', writeSpaceGroups(workspace.syncGroups(space)));
    out.set('items.json', writeSpaceItems(workspace.spaceItems(space)));
    await this.recordUnshared();
    for (const name of ['removed.json', 'compat.json', 'people.json'] as const) {
      const kept = await data.readMeta(name);
      if (kept !== null) out.set(name, kept);
    }
    return out;
  }

  /**
   * D-190 Q15: lists moved out of the space here go into its `removed.json` (kept here first, so the
   * record survives a round that fails): the others keep their copies. One Undo brought back is
   * forgotten.
   */
  private async recordUnshared(): Promise<void> {
    const { data } = this.options;
    const { workspace, space } = this.here;
    await data.changeUnsharing(async (unsharing) => {
      const now = this.now().getTime();
      let removed = (await data.readMeta('removed.json')) ?? undefined;
      let recorded = false;
      for (const [id, due] of [...unsharing]) {
        // (Also while it is still here: its file may be about to leave.)
        if (due > now) continue;
        if (workspace.holds(space, id)) {
          unsharing.delete(id);
          continue;
        }
        const member = (await data.readLink())?.account;
        // Never without its record: it would read as deleted for everyone.
        if (member === undefined)
          throw new SpaceFolderError('waiting', 'a list moved out waits for its account');
        removed = withUnshared(removed, [id], member, due);
        unsharing.delete(id);
        recorded = true;
      }
      if (recorded && removed !== undefined) await data.writeMeta('removed.json', removed);
    });
  }

  async changedSince(name: string, text: string): Promise<boolean> {
    if (this.typedIn(name)) return true;
    const { workspace, space } = this.here;
    const texts = await workspace.spaceTexts(space);
    for (const [each, now] of texts) if (keyOf(each) === keyOf(name)) return now !== text;
    return true;
  }

  async write(name: string, text: string): Promise<boolean> {
    const before = this.seen.get(keyOf(name));
    if (before === undefined || this.typedIn(name)) return false;
    const { workspace, space } = this.here;
    if (!(await workspace.spaceWrite(space, name, text, before))) return false;
    this.seen.set(keyOf(name), text);
    return true;
  }

  async create(name: string, text: string): Promise<void> {
    const { workspace, space } = this.here;
    if (!(await workspace.spaceCreate(space, name, text))) {
      await this.moveDetachedAside(name);
      if (!(await workspace.spaceCreate(space, name, text)))
        throw new SpaceFolderError('taken', `${name} exists`);
    }
    this.seen.set(keyOf(name), text);
  }

  async rename(from: string, to: string): Promise<void> {
    const { workspace, space } = this.here;
    const text = this.seen.get(keyOf(from));
    if (text === undefined) throw new SpaceFolderError('changed', `${from} isn't there`);
    let done = await workspace.spaceRename(space, from, to, text);
    if (done === 'taken') {
      await this.moveDetachedAside(to);
      done = await workspace.spaceRename(space, from, to, text);
    }
    if (done === 'taken') throw new SpaceFolderError('taken', `${to} exists`);
    if (done === 'changed')
      throw new SpaceFolderError('changed', `${from} changed during the round`);
    this.seen.delete(keyOf(from));
    this.seen.set(keyOf(to), text);
  }

  async trash(name: string): Promise<void> {
    const { workspace, space } = this.here;
    if (workspace.spaceList(space, name) === null) return;
    const text = this.seen.get(keyOf(name));
    if (text === undefined || !(await workspace.spaceTrash(space, name, text, this.now())))
      throw new SpaceFolderError('changed', `${name} changed during the round`);
    this.seen.delete(keyOf(name));
  }

  trashTask(name: string, block: string): Promise<void> {
    const { workspace, space } = this.here;
    return workspace.spaceTrashTask(space, name, block, this.now());
  }

  /** D-190 Q15: another member took this list out: it stays here as it is, out of the sync. */
  async detach(name: string, id: string, removal: SpaceRemoval): Promise<void> {
    const { data } = this.options;
    const detached = new Map(await data.readDetached());
    detached.set(id, { by: removal.by, at: removal.at });
    await data.writeDetached(detached);
    this.seen.delete(keyOf(name));
  }

  /** A list that is only on this phone now gives its name to the space's: "… (not shared)". */
  private async moveDetachedAside(name: string): Promise<void> {
    const { workspace, space } = this.here;
    const detached = await this.options.data.readDetached();
    const texts = await workspace.spaceTexts(space);
    const text = [...texts].find(([each]) => keyOf(each) === keyOf(name))?.[1];
    // (By its own ID: your own lists may have one with the same.)
    if (text === null || text === undefined || !detached.has(listIdOf(name, text))) return;
    for (let count = 1; count < 100; count++) {
      const aside = count === 1 ? `${name} (not shared)` : `${name} (not shared ${count})`;
      if ((await workspace.spaceRename(space, name, aside, text)) !== 'taken') return;
    }
  }

  async writeMeta(name: SpaceMetaName, text: string): Promise<void> {
    const { workspace, space } = this.here;
    if (name === 'items.json') return workspace.adoptSpaceItems(space, readSpaceItems(text));
    if (name === 'groups.json') {
      const groups = readSpaceGroups(text);
      const kept = new Set(groups.map(({ id }) => id));
      const removed = workspace
        .syncGroups(space)
        .map(({ id }) => id)
        .filter((id) => !kept.has(id));
      return workspace.applySyncGroups(groups, removed, space);
    }
    if (name !== 'space.json') return this.options.data.writeMeta(name, text);
    // Its name may be another now, never its ID; what this version doesn't know stays as it came.
    const mine = readSpaceFile(await workspace.spaceFile(space));
    if (!mine) throw new SpaceFolderError('gone', "the space's file can't be read");
    const theirs = readSpaceFile(text);
    const came = theirs?.id === mine.id ? theirs : mine;
    // Its name of its own here stays, until a member really renames the space: then it gets the new
    // one, with a number where that is taken here, and everyone else's stays what they chose.
    const known = (await this.options.data.readSharedName()) ?? mine.name;
    if (came.name === known) return workspace.writeSpaceFile(space, { ...came, name: mine.name });
    const shown = freeSpaceName(
      came.name,
      workspace.spaces().flatMap((each) => (each.id === space ? [] : [each.name])),
    );
    await this.options.data.writeSharedName(shown === came.name ? null : came.name);
    await workspace.writeSpaceFile(space, { ...came, name: shown });
  }
}

/** A space's `attachments/`: only plain names, and never over a file that is there. */
export function phoneAttachments(workspace: Workspace, space: string): LocalFiles {
  const files = workspace.spaceAttachments(space);
  const at = (name: string): string | null =>
    isSafeAttachmentName(name) ? `attachments/${name}` : null;
  return {
    size: (name) => {
      const path = at(name);
      return path === null ? Promise.resolve(null) : files.size(path);
    },
    read: (name) => {
      const path = at(name);
      return path === null ? Promise.resolve(null) : files.readBytes(path);
    },
    write: async (name, data) => {
      const path = at(name);
      if (path === null) throw new SpaceFolderError('taken', `${name} isn't an attachment name`);
      if ((await files.size(path)) !== null) throw new SpaceFolderError('taken', `${name} exists`);
      await files.writeBytes(path, data);
    },
  };
}
