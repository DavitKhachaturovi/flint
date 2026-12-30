import { PERSONAL_SPACE } from '@flint/core/spaces';
import type { LocalGroup, LocalItem, LocalSide, LockFlag, TaskTimes } from '@flint/core/sync';
import type { Workspace } from '../workspace/workspace';

/**
 * This phone's side of sync (SYNC-01, MOB-13, docs/05 §8): the Flint folder through the workspace,
 * as the desktop's `WorkspaceSide`. A list is only written over the text the engine read last: what
 * was changed here in between stays, and the engine takes it along the next time.
 */
export class PhoneSide implements LocalSide {
  readonly device: string;
  private readonly workspace: Workspace;
  private readonly typing: (listId: string) => boolean;
  private readonly seen = new Map<string, string | null>();

  constructor(options: {
    readonly workspace: Workspace;
    readonly device: string;
    /** Its text is in an open editor and may not be saved yet. */
    readonly typing: (listId: string) => boolean;
    /** Whether a space's provider has a list by now (D-224 Q5). */
    readonly delivered?: (space: string, listId: string, since: number) => Promise<boolean>;
  }) {
    this.workspace = options.workspace;
    this.device = options.device;
    this.typing = options.typing;
    this.delivered = options.delivered ?? (() => Promise.resolve(false));
  }

  now(): number {
    return Date.now();
  }

  busy(listId: string): boolean {
    return this.typing(listId);
  }

  /** SPACE-07: a list that is in a space now is never taken for deleted, nor brought back beside it. */
  elsewhere(listId: string): boolean {
    return this.workspace.spaceOf(listId) !== PERSONAL_SPACE;
  }

  readonly delivered: (space: string, listId: string, since: number) => Promise<boolean>;

  arrived(space: string, listId: string): boolean {
    return (
      this.workspace.spaces().some(({ id }) => id === space) && this.workspace.holds(space, listId)
    );
  }

  items(): Promise<LocalItem[]> {
    return Promise.resolve(this.workspace.syncEntries());
  }

  async read(listId: string): Promise<string | null> {
    const text = await this.workspace.syncText(listId);
    this.seen.set(listId, text);
    return text;
  }

  async write(listId: string, text: string, name: string): Promise<string> {
    const used = await this.workspace.syncWrite(listId, text, name, this.seen.get(listId) ?? null);
    this.seen.set(listId, text);
    return used;
  }

  rename(listId: string, name: string): Promise<string> {
    return this.workspace.syncRename(listId, name);
  }

  trashList(listId: string): Promise<void> {
    return this.workspace.syncTrashList(listId, new Date(this.now()));
  }

  trashTask(listId: string, block: string): Promise<void> {
    return this.workspace.syncTrashTask(listId, block, new Date(this.now()));
  }

  groups(): Promise<LocalGroup[]> {
    return Promise.resolve(this.workspace.syncGroups());
  }

  applyGroups(groups: readonly LocalGroup[], removed: readonly string[]): Promise<void> {
    return this.workspace.applySyncGroups(groups, removed);
  }

  taskTimes(listId: string): Promise<ReadonlyMap<string, TaskTimes>> {
    return Promise.resolve(this.workspace.syncTimes(listId));
  }

  applyTaskTimes(_listId: string, times: ReadonlyMap<string, TaskTimes>): Promise<void> {
    return times.size === 0 ? Promise.resolve() : this.workspace.adoptTimes(times);
  }

  /** NOTE-11 (D-216): the locked notes. */
  lockFlags(): Promise<Readonly<Record<string, LockFlag>> | null> {
    return this.workspace.lockChanges();
  }

  applyLockFlags(flags: Readonly<Record<string, LockFlag>>): Promise<boolean> {
    return this.workspace.adoptLocks(flags);
  }

  renamedTasks(renamed: ReadonlyMap<string, string>): Promise<void> {
    return this.workspace.syncRenamed(renamed);
  }

  readAttachment(name: string): Promise<Uint8Array | null> {
    return this.workspace.readAttachment(name);
  }

  attachmentSize(name: string): Promise<number | null> {
    return this.workspace.attachmentSize(name);
  }

  writeAttachment(name: string, content: Uint8Array): Promise<void> {
    return this.workspace.writeAttachment(name, content);
  }

  /** A phone links no file outside its Flint folder (D-165 Q6). */
  linkedFileSize(): Promise<number | null> {
    return Promise.resolve(null);
  }
}
