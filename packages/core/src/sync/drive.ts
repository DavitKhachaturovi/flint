/**
 * What Google Drive sync needs from Drive and from this PC (SYNC-01, D-161, docs/05 §5). The app
 * implements them with Google's REST API and the workspace; the tests with `FakeDrive` and memory.
 */

/** A file in the Drive folder that Flint created (`drive.file` sees no other). */
export interface RemoteFile {
  readonly id: string;
  /**
   * The file's name: a list's without `.md` (`Groceries` for `Groceries.md` in Drive), an
   * attachment's as it is, `groups.json`.
   */
  readonly name: string;
  readonly kind: 'list' | 'attachment' | 'meta';
  /** The list ID for lists (from the file's `appProperties`), the file name otherwise. */
  readonly flintId: string;
  /** Changes whenever the content changes (Drive's `md5Checksum` or revision). */
  readonly revision: string;
  readonly size: number;
  /** When it was last written, by Google's clock (ms). */
  readonly modifiedTime: number;
  /** When it was made, by the provider's clock (ms), where two files can have one name (Google). */
  readonly created?: number;
  /** The PC that wrote it last (`appProperties.device`), when known (OneDrive can't say). */
  readonly device: string | null;
  /** Which stored version it is (`RemoteVersion.id`), when Drive says so. */
  readonly version?: string;
}

/** One stored version of a file in Drive (D-190 Q9: the check after a write), oldest first in a list. */
export interface RemoteVersion {
  /** Names this version for `readVersion`. */
  readonly id: string;
  /** Its content's revision, as `RemoteFile.revision` (two versions with one content share it). */
  readonly revision: string;
  readonly modifiedTime: number;
}

/**
 * A place's bookkeeping file, found in its listing. Google takes two of one name (PCs that made it in
 * the same moment): every PC reads and writes the oldest, the ID deciding between equals, however
 * they are listed (D-199).
 */
export function metaOf(files: readonly RemoteFile[], name: string): RemoteFile | undefined {
  let oldest: RemoteFile | undefined;
  for (const file of files) {
    if (file.kind !== 'meta' || file.flintId !== name) continue;
    const by = oldest ? (file.created ?? 0) - (oldest.created ?? 0) : -1;
    if (!oldest || by < 0 || (by === 0 && file.id < oldest.id)) oldest = file;
  }
  return oldest;
}

export interface RemoteFolder {
  readonly id: string;
  /** Where it is now, for Settings: `My Drive › Flint`. */
  readonly path: string;
}

export type DriveProblem =
  /** No network, or Google unreachable. */
  | 'offline'
  /** The sign-in expired or access was revoked. */
  | 'auth'
  /** Drive is full. */
  | 'quota'
  /** The Flint folder is in Drive's trash or deleted. */
  | 'folder-gone'
  /** The file changed in Drive since it was read: read, merge and write again. */
  | 'changed'
  | 'other';

export class DriveError extends Error {
  readonly problem: DriveProblem;

  constructor(problem: DriveProblem, message: string = problem) {
    super(message);
    this.name = 'DriveError';
    this.problem = problem;
  }
}

export interface Drive {
  /**
   * The sync folder: the known one by its ID (wherever it was moved or renamed to), or, when there
   * is none yet, a new one named `name` in My Drive. Throws `folder-gone` when the known one is in
   * Drive's trash or deleted.
   */
  folder(knownId: string | null, name: string): Promise<RemoteFolder>;
  /** Every file Flint created in the folder (lists, attachments, bookkeeping), not trashed. */
  list(folderId: string): Promise<RemoteFile[]>;
  /** A file's content; one in Drive's trash can be read too, until it is deleted for good. */
  read(file: Pick<RemoteFile, 'id'>, onBytes?: (bytes: number) => void): Promise<Uint8Array>;
  /**
   * Only where a revision is told by the content (Google's MD5): whether `content` is what the file
   * held at that revision. One read a moment later may be another's, and the file be back to the
   * first since: under its revision it would pass for that for good (D-199).
   */
  readonly holds?: (file: RemoteFile, content: Uint8Array) => boolean;
  create(
    folderId: string,
    kind: RemoteFile['kind'],
    name: string,
    flintId: string,
    content: Uint8Array,
    device: string,
  ): Promise<RemoteFile>;
  /**
   * Writes a file again. With `expect`, throws `changed` when its revision is no longer that (Drive
   * has no conditional write: it is checked right before writing).
   */
  update(
    file: RemoteFile,
    content: Uint8Array | null,
    options: { readonly name?: string; readonly device: string; readonly expect?: string },
  ): Promise<RemoteFile>;
  /** The file's stored versions, oldest first (Google keeps them 30 days). */
  versions(file: RemoteFile): Promise<readonly RemoteVersion[]>;
  /** One stored version's content. */
  readVersion(file: RemoteFile, version: string): Promise<Uint8Array>;
  /** Moves a file to Drive's trash (Google keeps it 30 days). */
  trash(file: RemoteFile): Promise<void>;
  /**
   * Only where a file in the trash can't be read (OneDrive, D-197): takes it out again, as it was,
   * its versions too. Null when it is gone for good, or can't be taken out (an organisation's
   * OneDrive, D-222); one that isn't in the trash is answered as it is.
   */
  restore?(file: Pick<RemoteFile, 'id' | 'kind' | 'flintId'>): Promise<RemoteFile | null>;
}

export interface LocalItem {
  readonly listId: string;
  /** The file's name without `.md`. */
  readonly name: string;
  /** The group it is in on this PC, if any. */
  readonly group: string | null;
  /** An empty quick note: never uploaded (D-161 Q9). */
  readonly skip: boolean;
}

export interface LocalGroup {
  readonly id: string;
  readonly name: string;
  readonly lists: readonly string[];
}

/** A task's bookkeeping carried between PCs (docs/04 §7): created and last touched, in ms. */
export interface TaskTimes {
  readonly c?: number;
  readonly t?: number;
  /** AGENT-01 (D-185 Q4): the AI agent that created the task, and the one that changed it last. */
  readonly cb?: string;
  readonly tb?: string;
}

/** AGENT-06 (D-185 Q15): a list's, note's or group's Hidden from agents, and when it last changed (ISO). */
export interface AgentFlag {
  readonly hidden: boolean;
  readonly at: string;
}

/** NOTE-11 (D-216): whether a note is locked, and when that last changed (ISO). */
export interface LockFlag {
  readonly locked: boolean;
  readonly at: string;
}

/** This PC's side: the Flint folder through the workspace (atomic, re-read before write). */
export interface LocalSide {
  readonly device: string;
  now(): number;
  items(): Promise<LocalItem[]>;
  /**
   * A list or note with typing not saved yet (an open note editor): this run leaves it alone and
   * the next one, moments later, takes it, so a merge never lands under unsaved typing.
   */
  busy?(listId: string): boolean;
  /**
   * SPACE-07 (D-190): a list that lives outside the synced folder here (in another space). It
   * never syncs on this PC, whatever the mode or choice: never downloaded, written or trashed
   * here; a list synced before is only forgotten (Drive and the other devices keep it).
   */
  elsewhere?(listId: string): boolean;
  /** D-224 Q5: whether that space is on this device and has the list by now. */
  arrived?(space: string, listId: string): boolean;
  /**
   * D-224 Q5: whether that space's provider has the list as it is: a round that ended after `since`
   * brought it there (before that, it may have an older version of one that was there before).
   */
  delivered?(space: string, listId: string, since: number): Promise<boolean>;
  read(listId: string): Promise<string | null>;
  /** Writes a list or note (creating it as `name`, or a free variant, when new); returns its name. */
  write(listId: string, text: string, name: string): Promise<string>;
  /** Renames a list or note; returns the name it got (a free variant when taken). */
  rename(listId: string, name: string): Promise<string>;
  /** Moves a list or note to Flint's Trash. */
  trashList(listId: string): Promise<void>;
  /** Puts a task the other PC deleted into Flint's Trash (its block's text). */
  trashTask(listId: string, block: string): Promise<void>;
  groups(): Promise<LocalGroup[]>;
  /** Makes these synced groups so here (create, rename, membership); `removed` groups go (lists stay). */
  applyGroups(groups: readonly LocalGroup[], removed: readonly string[]): Promise<void>;
  taskTimes(listId: string): Promise<ReadonlyMap<string, TaskTimes>>;
  /** Takes newer times from the other PC. */
  applyTaskTimes(listId: string, times: ReadonlyMap<string, TaskTimes>): Promise<void>;
  /**
   * AGENT-06 (D-204): lists whose hidden group isn't here (yet, or as it doesn't sync here) are hidden
   * from agents all the same; of those `looked` at, the others no longer are.
   */
  hideWithGroup?(hidden: readonly string[], looked: readonly string[]): Promise<boolean | void>;
  /** AGENT-06: this PC's Hidden-from-agents flags (lists, notes, groups), by ID. */
  /** (Null: they can't be read now, so what is hidden isn't known.) */
  agentFlags?(): Promise<Readonly<Record<string, AgentFlag>> | null>;
  /** AGENT-06: flags another PC changed later than this one. */
  /** (False: they couldn’t be kept here, so they would be gone after a restart.) */
  applyAgentFlags?(flags: Readonly<Record<string, AgentFlag>>): Promise<boolean | void>;
  /** NOTE-11: this device's locked notes, by ID. (Null: they can't be read now.) */
  lockFlags?(): Promise<Readonly<Record<string, LockFlag>> | null>;
  /** NOTE-11: locks another device changed later. (False: they couldn't be kept here.) */
  applyLockFlags?(flags: Readonly<Record<string, LockFlag>>): Promise<boolean | void>;
  /** Re-IDed incoming tasks (Today's order and reminder bookkeeping follow them). */
  renamedTasks(renamed: ReadonlyMap<string, string>): Promise<void>;
  readAttachment(name: string): Promise<Uint8Array | null>;
  attachmentSize(name: string): Promise<number | null>;
  writeAttachment(name: string, content: Uint8Array): Promise<void>;
  /** A linked file's size when it exists on this PC (`file:///…` target). */
  linkedFileSize(target: string): Promise<number | null>;
}

/** Where merge bases live (app data's `sync\base\`). */
export interface BaseStore {
  get(listId: string): Promise<string | null>;
  set(listId: string, text: string): Promise<void>;
  delete(listId: string): Promise<void>;
}
