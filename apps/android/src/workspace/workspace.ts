import { LockMarks, type LockChange } from '@flint/core/locks';
import {
  addTask,
  applyOp,
  allTasks,
  bulk,
  convertToNote,
  convertToTasks,
  completeTask,
  deleteTask,
  documentMode,
  duplicateDocument,
  duplicateTask,
  editTitle,
  findTask,
  generateId,
  getBody,
  ID_PATTERN,
  moveTasksToList,
  parseDocument,
  placeTask,
  renameKeys,
  serializeDocument,
  setBody,
  setFrontmatterValues,
  setMuted,
  setPinned,
  setPriority,
  setReminder,
  taskAsNoteText,
  uncompleteTask,
  type Op,
  type Priority,
  type FlintDocument,
  type TaskNode,
} from '@flint/core';
import { titlePlain } from '@flint/core/markdown';
import {
  isValidListName,
  normalizeListName,
  paragraphAfter,
  parseCapture,
  taskLabel,
  type CaptureParse,
  type ListInfo,
} from '@flint/core/shorthand';
import {
  atDefaultTime,
  formatLocalDateTime,
  describeTime,
  fromDate,
  nextSameTime,
  toDate,
  type LocalDateTime,
} from '@flint/core/time';
import { readText, type FileEntry, type FlintFiles } from './files';
import { ListFile } from './list-file';
import {
  conflictTime,
  countConflicts,
  mergeText,
  type LocalGroup,
  type LocalItem,
  type TaskTimes,
  attachmentNames,
} from '@flint/core/sync';
import {
  PERSONAL_SPACE,
  readSpaceFile,
  windowsKeys,
  writeSpaceFile,
  type SpaceFile,
  type SpaceItem,
} from '@flint/core/spaces';
import { shownName } from './names';
import { noteStart, type NoteStart } from './notes-view';
import { search, type SearchResult } from './search';
import { Arrivals, Space, SPACES } from './space';
import { dayStamp, placeItem, TodayFile, type Destination, type SidebarItem } from './side-files';
import {
  HEADER,
  listView,
  taskRow,
  type ListsItem,
  type ListsSort,
  type ListSummary,
  type ListsView,
  type ListView,
  type TaskRow,
  type TodayView,
  type TrashItem,
} from './views';

/**
 * The Flint folder on the phone (docs/04 §8, docs/05 §8, MOB-04 to MOB-06, MOB-10): every list and
 * note in memory, changes through core's operations, each written before it counts as done. The
 * desktop's workspace does the same for its windows; both leave the format to `packages/core`.
 *
 * Changes run one after another. Each says what it did (`Task completed`) and can be undone once,
 * until the next one (the undo bar, D-165 Q5).
 */

export const INBOX = 'inbox';
const TRASH = '.flint/trash';
const SPACE_FILE = '.flint/space.json';
const TRASH_DAYS = 30;
const QUICK = /^quick:\s*(?:true|\d{4}-\d{2}-\d{2})\s*$/;
const TRASH_NAME = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})-(.+)\.md$/;

type Mode = 'tasks' | 'note';

interface Loaded {
  /** Whose it is (SPACE-11): its file is in that space's folder. */
  space: Space;
  name: string;
  file: ListFile;
  /** Last written, epoch ms (LIST-06, Recently edited). */
  edited: number;
}

type Undo = (now: Date) => Promise<void>;

/** `today 15:00`, inside a sentence. */
const lowerDay = (time: string): string => time.replace(/^To/, 'to');

/** Tasks of one list, for a change to several. */
interface Chosen {
  readonly list: Loaded;
  readonly tasks: readonly TaskNode[];
}

/** A list, or one to make for what is moved. */
export type MoveTarget = string | { readonly newList: string };

/** Where lists and notes go: a group, none, or one to make for them. */
export type GroupTarget = string | null | { readonly newGroup: string };

/** What a change did, for the undo bar; `listId` is where it can be seen. */
export interface Done {
  readonly label: string;
  readonly listId: string;
  readonly key: string | null;
}

/** A task whose reminder is still to ring. */
export interface RingingTask {
  readonly key: string;
  readonly at: number;
  readonly title: string;
  readonly listName: string;
  readonly priority: Priority | null;
}

/** Why a name can't be used, said next to it. */
export class NameProblem extends Error {}
/** It can be done later, not now: said as it is. */
export class NotYet extends Error {}

/** Around a file that moves between spaces (`SpaceMoves`). */
interface MoveOptions {
  readonly copied?: string[];
  /** Whether it comes in with new IDs, asked right before. */
  readonly fresh?: () => Promise<boolean>;
  readonly guard?: (movedId: string) => Promise<void>;
  /** Its name there, when its own is taken. */
  readonly name?: string;
}

/** Between a list's path and a task's ID: no list's name and no ID has it. */
const IN_LIST = '|';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const quickHeader = (id: string): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\nquick: true\n---\n`;
const header = (id: string, mode: Mode): string => `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;

/** TASK-17: a note's name from a task's title: what every device allows in a file name. */
const noteName = (title: string): string => {
  const name = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, '');
  return isValidListName(name) ? name : 'Note';
};

/** `2026-10-29-153012`: a Trash file's name starts with it (docs/04 §6). */
const stamp = (now: Date): string => {
  const { year, month, day, hour, minute } = fromDate(now);
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${year}-${two(month)}-${two(day)}-${two(hour)}${two(minute)}${two(now.getSeconds())}`;
};

const trashedAt = (file: string): Date | null => {
  const match = TRASH_NAME.exec(file);
  if (!match) return null;
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] = match
    .slice(1, 7)
    .map(Number);
  return new Date(year, month - 1, day, hour, minute, second);
};

/** A list a sync wanted to write was changed here since the sync read it: the next one takes it. */
export class ChangedHere extends Error {}

/** An editor's text is saved over what it started from. */
export interface Over {
  readonly base: string;
  /** Something else changed it since: what is saved has both. */
  readonly merged: () => void;
}

const LOCKS = '.flint/locks.json';

/** An operation that puts a whole text back, whatever is there by then. */
const wholeText = (op: Op): boolean =>
  op.type === 'setText' || (op.type === 'batch' && op.ops.some(wholeText));

export class Workspace {
  private readonly files: FlintFiles;
  /** Your own lists: the Flint folder itself. */
  private readonly personal: Space;
  /** Your own first, then the others by name. */
  private all: Space[];
  private lists: Loaded[] = [];
  private readonly today = new TodayFile();
  /** NOTE-11 (D-216): the locked notes, and the one that is open now. */
  private readonly locks = new LockMarks();
  private locksSaved = '';
  private openNow: string | null = null;
  /** IDs in the Trash stay taken (D-29). */
  private readonly trashedIds = new Set<string>();
  private lastUndo: Undo | null = null;
  /** The file whose whole text the last undo puts back: over a sync's changes it must not. */
  private undoText: ListFile | null = null;
  /** The Undo of a move between spaces, until something else is done (`SpaceMoves`). */
  private wayBack: (() => Promise<void>) | null = null;
  /** TASK-06: where a completed task was, for un-checking it in this session. */
  private readonly completedAfter = new Map<string, string | null>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly ownListeners = new Set<() => void>();
  /** Goes up with every change, so screens know to look again. */
  version = 0;
  /** Goes up with every change made here: the same as before, and Undo is still for that one. */
  ownChanges = 0;
  /** This phone's name, for conflict callouts (docs/04 §7). */
  device = 'THIS PHONE';

  private constructor(files: FlintFiles) {
    this.files = files;
    this.personal = new Space(files);
    this.all = [this.personal];
  }

  static async open(files: FlintFiles, now: Date): Promise<Workspace> {
    const workspace = new Workspace(files);
    workspace.lists = await workspace.load(workspace.personal);
    for (const space of await workspace.findSpaces())
      try {
        workspace.lists.push(...(await workspace.load(space)));
        workspace.all.push(space);
      } catch {
        // Its lists would read as deleted for everyone in it: it isn't there until it can be read.
        workspace.spacesUnread = true;
      }
    await workspace.today.load(files);
    await workspace.readLocks();
    // LIST-03, D-23: `id: inbox`, else a file called Inbox (made a task list), else a new one.
    const inbox = workspace.inboxOrNone();
    if (!inbox) await workspace.create('Inbox', 'tasks', INBOX);
    else if (inbox.file.readOnly === null && inbox.file.document.frontmatter?.id !== INBOX) {
      const values = { flint: '1', id: INBOX, mode: 'tasks' };
      const text = serializeDocument(setFrontmatterValues(inbox.file.document, values));
      await workspace.apply(inbox, { type: 'setText', list: inbox.file.path, text }, now);
    }
    await workspace.expireTrash(now);
    for (const space of workspace.all) {
      space.meta.seen(workspace.taskKeys(space), now);
      space.meta.seen(workspace.listIds(space), now);
    }
    await workspace.saveSideFiles();
    return workspace;
  }

  // ── Spaces (SPACE-11, docs/04 §9) ──

  /** A space's folder couldn't be read at the start: it is there, though it doesn't show. */
  spacesUnread = false;

  /** The folders in `Spaces/` that are spaces: those with a `space.json`, each ID once. */
  private async findSpaces(): Promise<Space[]> {
    const all = await this.files.list(SPACES).catch(() => {
      this.spacesUnread = true;
      return [];
    });
    const folders = all.filter(({ directory }) => directory);
    folders.sort((a, b) => a.name.localeCompare(b.name));
    const found: Space[] = [];
    for (const { name } of folders) {
      const folder = `${SPACES}/${name}`;
      const read = await this.files.read(`${folder}/${SPACE_FILE}`);
      if (read.kind !== 'text' && read.kind !== 'missing') this.spacesUnread = true;
      const said = readSpaceFile(read.kind === 'text' ? read.text : null);
      if (said && !found.some(({ id }) => id === said.id))
        found.push(new Space(this.files, said.id, said.name, folder));
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What is in a space's folder. One without its `.flint` wasn't read right: never "no lists". */
  private async entriesOf(space: Space): Promise<readonly FileEntry[]> {
    const entries = await space.files.list('');
    if (!space.own && !entries.some(({ name }) => name === '.flint'))
      throw new Error('the space’s folder can’t be read');
    return entries;
  }

  /** A space's bookkeeping, and its lists and notes. */
  private async load(space: Space): Promise<Loaded[]> {
    const entries = (await this.entriesOf(space)).filter(
      ({ name, directory }) => !directory && name.toLowerCase().endsWith('.md'),
    );
    entries.sort((a, b) => a.name.localeCompare(b.name));
    await Promise.all([space.meta, space.sidebar].map((file) => file.load(space.files)));
    return Promise.all(
      entries.map(async ({ name, modified }) => ({
        space,
        name: name.slice(0, -3),
        file: await ListFile.open(this.files, space.path(name)),
        edited: modified,
      })),
    );
  }

  /** The spaces on this phone, your own lists first. */
  spaces(): readonly { readonly id: string; readonly name: string; readonly folder: string }[] {
    return this.all.map(({ id, name, folder }) => ({ id, name, folder }));
  }

  private space(id: string): Space {
    const space = this.all.find((each) => each.id === id);
    if (!space) throw new Error('That space is gone');
    return space;
  }

  /** The space a list is in; your own when it is gone. */
  spaceOf(id: string): string {
    return this.lists.find((list) => this.idOf(list) === id)?.space.id ?? PERSONAL_SPACE;
  }

  /** Where a list's attachments are, from the Flint folder: ``, or `Spaces/Home`. */
  folderOf(id: string): string {
    return this.lists.find((list) => this.idOf(list) === id)?.space.folder ?? '';
  }

  private inSpace(space: Space): Loaded[] {
    return this.lists.filter((list) => list.space === space);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes made on this phone, not those a sync brought. */
  onOwnChange = (listener: () => void): (() => void) => {
    this.ownListeners.add(listener);
    return () => this.ownListeners.delete(listener);
  };

  // ── Locked notes (NOTE-11, MOB-21, D-216) ──

  /** While the file can't be read, every note is locked and it is never written over. */
  private async readLocks(): Promise<void> {
    const read = await this.files.read(LOCKS);
    this.locks.take(read.kind === 'text' ? read.text : read.kind === 'missing' ? null : undefined);
    if (!this.locks.broken) this.locksSaved = this.locks.text();
  }

  isLocked(id: string): boolean {
    const list = this.lists.find((each) => this.idOf(each) === id);
    return list !== undefined && this.lockedNote(list);
  }

  private lockedNote(list: Loaded): boolean {
    return this.modeOf(list) === 'note' && this.locks.isLocked(this.idOf(list));
  }

  /** Android said it is the user: this one note's text shows until it is closed. */
  openLocked(id: string): void {
    this.openNow = id;
    this.lookAgain();
  }

  closeLocked(): void {
    if (this.openNow === null) return;
    this.openNow = null;
    this.lookAgain();
  }

  private lookAgain(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  /** Locks a note, or takes its lock off. Null: which notes are locked can't be read. */
  lockNote(id: string, lock: boolean, now: Date): Promise<Done | null> {
    return this.run(async () => {
      if (this.locks.broken) await this.readLocks();
      const list = this.find(id);
      // (A file without Flint's header is known by its name, which can change: it gets an ID first.)
      // Only your own notes: a lock would seem to keep others out (D-216).
      if (!list.space.own) return null;
      if (this.locks.broken || this.modeOf(list) !== 'note' || id.startsWith('file:')) return null;
      this.locks.set(id, lock, now);
      this.lastUndo = (later) => {
        this.locks.set(id, !lock, later);
        return Promise.resolve();
      };
      return { label: lock ? 'Locked' : 'Lock removed', listId: id, key: null };
    });
  }

  /** SYNC-01: every lock with its last change; null while they can't be read. */
  async lockChanges(): Promise<Readonly<Record<string, LockChange>> | null> {
    if (this.locks.broken) await this.readLocks();
    return this.locks.broken ? null : this.locks.changes();
  }

  /** SYNC-01: locks another device changed. False: they aren't in the file here. */
  async adoptLocks(changes: Readonly<Record<string, LockChange>>): Promise<boolean> {
    let changed = false;
    for (const [id, change] of Object.entries(changes))
      changed = this.locks.adopt(id, change) || changed;
    if (changed) await this.run(() => Promise.resolve(), 'sync');
    // (While the file can't be read, every note is locked.)
    return this.locks.broken || this.locks.text() === this.locksSaved;
  }

  // ── Finding things ──

  private inboxOrNone(): Loaded | undefined {
    const own = this.inSpace(this.personal);
    return (
      own.find(({ file }) => file.document.frontmatter?.id === INBOX) ??
      own.find(({ name }) => name.toLowerCase() === 'inbox')
    );
  }

  /** A list's ID: its header's, or its file name until it has one (D-23) or when it is a copy's. */
  private idOf(list: Loaded): string {
    if (list === this.inboxOrNone()) return INBOX;
    const id = list.file.document.frontmatter?.id;
    const byName = `file:${list.space.path(list.name)}`;
    // (Inbox is only ever your own.)
    if (!id || id === INBOX) return byName;
    const first = this.lists.find(({ file }) => file.document.frontmatter?.id === id);
    return first === list ? id : byName;
  }

  /** Its ID for the others in a space, also when another space has one with the same (SPACE-07). */
  private sharedId(list: Loaded): string {
    const id = list.file.document.frontmatter?.id;
    return id && ID_PATTERN.test(id) ? id : `file:${list.name}`;
  }

  /** Each list's ID here, with the one the others in its space know; your own have only one. */
  private sharedIds(space: Space): ReadonlyMap<string, string> {
    if (space.own) return new Map();
    return new Map(this.inSpace(space).map((list) => [this.idOf(list), this.sharedId(list)]));
  }

  /** A list's text in another space (`to`, or any but `not`), by the ID it has there; null: none. */
  textElsewhere(sharedId: string, to: string | null, not: string): string | null {
    const list = this.lists.find(
      (each) =>
        each.space.id !== not &&
        (to === null || each.space.id === to) &&
        this.sharedId(each) === sharedId,
    );
    return list ? serializeDocument(list.file.document) : null;
  }

  /** Whether a space has a list with that ID, as the others know it. */
  holds(spaceId: string, sharedId: string): boolean {
    return this.inSpace(this.space(spaceId)).some((list) => this.sharedId(list) === sharedId);
  }

  /**
   * A task is known by its ID; where two lists have the same tasks (a list your PC moved into a space
   * leaves its copy here), those of the second one by their list as well.
   */
  private prefixOf(list: Loaded): string {
    const id = list.file.document.frontmatter?.id;
    // (A file that calls itself Inbox in a space is another list, not a copy of yours.)
    if (!id || id === INBOX || (this.idOf(list) === id && !this.sharesTasks(list))) return '';
    return `${list.space.path(list.name)}${IN_LIST}`;
  }

  private readonly keysOf = new WeakMap<FlintDocument, ReadonlySet<string>>();

  /** A list of a space with a task that is in your own lists too: moved home, and back there again. */
  private sharesTasks(list: Loaded): boolean {
    if (list.space.own) return false;
    const keys = ({ file }: Loaded): ReadonlySet<string> => {
      const known = this.keysOf.get(file.document);
      if (known) return known;
      const all = new Set([...allTasks(file.document)].map(({ task }) => task.key));
      this.keysOf.set(file.document, all);
      return all;
    };
    const its = [...keys(list)];
    return this.lists.some((own) => {
      if (!own.space.own) return false;
      const there = keys(own);
      return there.size > 0 && its.some((key) => there.has(key));
    });
  }

  /** The list a task is in, and its ID there. */
  private taskAt(key: string): { readonly list: Loaded; readonly key: string } | null {
    const at = key.lastIndexOf(IN_LIST);
    const own = key.slice(at < 0 ? 0 : at + IN_LIST.length);
    const prefix = key.slice(0, key.length - own.length);
    const lists = this.taskLists().filter(({ file }) => findTask(file.document, own));
    // (A notification may know it by a list that is gone or elsewhere now: the only one is meant.)
    const list =
      lists.find((each) => this.prefixOf(each) === prefix) ??
      (lists.length === 1 ? lists[0] : undefined);
    return list ? { list, key: own } : null;
  }

  private nameOf(list: Loaded): string {
    return this.idOf(list) === INBOX ? 'Inbox' : list.name;
  }

  private modeOf(list: Loaded): Mode {
    return documentMode(list.file.document) === 'tasks' ? 'tasks' : 'note';
  }

  private find(id: string): Loaded {
    const list = this.lists.find((each) => this.idOf(each) === id);
    if (!list) throw new Error('That list is gone');
    return list;
  }

  private isQuick(list: Loaded): boolean {
    return list.file.document.frontmatter?.lines.some(({ text }) => QUICK.test(text)) ?? false;
  }

  private home(list: Loaded): {
    readonly listId: string;
    readonly listName: string;
    readonly space?: string;
    readonly prefix?: string;
  } {
    const { space } = list;
    const prefix = this.prefixOf(list);
    return {
      ...(prefix !== '' && { prefix }),
      listId: this.idOf(list),
      listName: this.nameOf(list),
      ...(!space.own && { space: space.name }),
    };
  }

  private taskLists(): Loaded[] {
    return this.lists.filter((list) => this.modeOf(list) === 'tasks');
  }

  private taskKeys(space: Space): string[] {
    return this.taskLists().flatMap((list) =>
      list.space === space ? [...allTasks(list.file.document)].map(({ task }) => task.key) : [],
    );
  }

  /** The lists with an ID of their own: their first sight is kept as tasks' is. */
  private listIds(space: Space): string[] {
    return this.inSpace(space)
      .map((list) => this.idOf(list))
      .filter((id) => !id.startsWith('file:'));
  }

  private readonly added = (key: string): string | null => {
    for (const { meta } of this.all) {
      const at = meta.created(key);
      if (at !== null) return at;
    }
    return null;
  };

  /** The list a task is in now: a moved task keeps its ID (docs/04 §3). */
  locate(key: string): string | null {
    const at = this.taskAt(key);
    return at ? this.idOf(at.list) : null;
  }

  private readonly isTaken = (id: string): boolean =>
    this.trashedIds.has(id) ||
    this.lists.some(
      ({ file }) =>
        file.document.frontmatter?.id === id ||
        [...allTasks(file.document)].some(({ task }) => task.key === id),
    );

  private newId(): string {
    return generateId(this.isTaken);
  }

  /** An ID for a task that is saved later: known before, it can't be saved twice (`outbox.ts`). */
  freshId(): string {
    return this.newId();
  }

  // ── What the screens show ──

  list(id: string, now: Date): ListView | null {
    const list = this.lists.find((each) => this.idOf(each) === id);
    if (!list) return null;
    const { listId, listName } = this.home(list);
    const view = listView(
      list.file.document,
      { id: listId, name: listName, mode: this.modeOf(list), readOnly: list.file.readOnly },
      now,
      this.added,
      this.prefixOf(list),
    );
    if (!this.lockedNote(list)) return view;
    // (Closed, its text isn't here at all.)
    return this.openNow === listId
      ? { ...view, locked: 'open' }
      : { ...view, noteText: null, locked: 'closed' };
  }

  task(key: string, now: Date): TaskRow | null {
    const at = this.taskAt(key);
    const found = at && findTask(at.list.file.document, at.key);
    return found
      ? taskRow(found.task, this.home(at.list), now, this.added, found.parent !== null)
      : null;
  }

  private summary(list: Loaded): ListSummary {
    const mode = this.modeOf(list);
    const open = list.file.document.blocks.filter(
      (block) => block.kind === 'task' && block.line.status === ' ',
    ).length;
    return {
      id: this.idOf(list),
      name: this.nameOf(list),
      mode,
      open: mode === 'tasks' ? open : 0,
      quick: this.isQuick(list),
      ...(this.lockedNote(list) && { locked: true as const }),
      edited: list.edited,
      created: list.space.meta.created(this.idOf(list)) ?? '',
      ...(!list.space.own && { space: list.space.name }),
    };
  }

  /** A space's groups and lists as the screen shows them; under a sort, groups keep their places. */
  listsView(sort: ListsSort = 'manual', spaceId: string = PERSONAL_SPACE): ListsView {
    const space = this.all.find(({ id }) => id === spaceId) ?? this.personal;
    const all = this.inSpace(space)
      .map((list) => this.summary(list))
      .filter(({ id }) => id !== INBOX);
    const byId = new Map(all.filter(({ quick }) => !quick).map((list) => [list.id, list]));
    const pick = (ids: readonly string[]): ListSummary[] => {
      const lists = ids.flatMap((id) => byId.get(id) ?? []);
      if (sort === 'edited') lists.sort((a, b) => b.edited - a.edited);
      if (sort === 'created') lists.sort((a, b) => b.created.localeCompare(a.created));
      return lists;
    };
    const order = space.sidebar.arrange([...byId.keys()]);
    const loose = pick(order.flatMap((item) => (item.kind === 'list' ? [item.id] : [])));
    return {
      items: order.flatMap((item): ListsItem[] => {
        if (item.kind === 'group') return [{ ...item, lists: pick(item.lists) }];
        const list = loose.shift();
        return list ? [{ kind: 'list', list }] : [];
      }),
      // The newest first, as on the PC (NOTE-08); made in one minute, the later name is the newer.
      quick: all
        .filter(({ quick }) => quick)
        .sort((a, b) => b.created.localeCompare(a.created) || b.name.localeCompare(a.name)),
      trash: this.all.reduce((count, { trashCount }) => count + trashCount, 0),
    };
  }

  /** What a note's card or row shows of it (MOB-18). */
  noteStart(id: string): NoteStart {
    const list = this.lists.find((each) => this.idOf(each) === id && !this.lockedNote(each));
    return noteStart(list ? serializeDocument(list.file.document).replace(HEADER, '') : '');
  }

  /** Every list and note, quick ones too, for search's recent places (MOB-11). */
  summaries(): ListSummary[] {
    return this.lists.map((list) => this.summary(list));
  }

  search(query: string, now = new Date()): SearchResult {
    const inbox = this.inboxOrNone();
    const lists = [...this.lists].sort((a, b) => Number(b === inbox) - Number(a === inbox));
    return search(
      lists.map((list) => {
        const { listId, listName, prefix = '' } = this.home(list);
        const mode = this.modeOf(list);
        const { document } = list.file;
        // (NOTE-11: a locked note is found by its name only.)
        const noteText =
          mode === 'note' && !this.lockedNote(list)
            ? serializeDocument(document).replace(HEADER, '')
            : '';
        // A quick note as the Lists screen names it.
        return {
          id: listId,
          name: shownName(listName, now),
          mode,
          prefix,
          document,
          noteText,
          ...(!list.space.own && { space: list.space.name }),
        };
      }),
      query,
    );
  }

  inboxOpen(): number {
    return this.summary(this.find(INBOX)).open;
  }

  /** TODAY-01 to TODAY-03, by the desktop's rules (D-92, D-94). */
  todayView(now: Date): TodayView {
    const day = dayStamp(now);
    const isToday = (at: number | null): boolean => at !== null && dayStamp(new Date(at)) === day;
    const open: TaskRow[] = [];
    const done: TaskRow[] = [];
    const high: TaskRow[] = [];
    const overdue: TaskRow[] = [];
    const coming: TaskRow[] = [];
    const reminders: TaskRow[] = [];
    const counted = new Map<string, boolean>();
    for (const list of this.taskLists()) {
      for (const { task, parent } of allTasks(list.file.document)) {
        const { fields } = task.line;
        if (!fields.pinned && !fields.reminder && fields.priority?.value !== 'high') continue;
        const row = taskRow(task, this.home(list), now);
        const { reminder } = row;
        if (reminder && reminder.state !== 'off') {
          if (reminder.state === 'overdue') overdue.push(row);
          if (isToday(reminder.at) && (!row.done || isToday(row.doneAt))) {
            counted.set(row.key, row.done);
            reminders.push(row);
            if (!row.done && reminder.at > now.getTime()) coming.push(row);
          }
        }
        if (parent?.line.fields.pinned) continue;
        if (row.pinned && !row.done) {
          open.push(row);
          counted.set(row.key, false);
        } else if (row.pinned && isToday(row.doneAt)) {
          done.push(row);
          counted.set(row.key, true);
        } else if (!row.pinned && !row.done && row.priority === 'high')
          if (parent?.line.fields.priority?.value !== 'high') high.push(row);
      }
    }
    const order = new Map(this.today.order.map((key, index) => [key, index]));
    const rank = (row: TaskRow): number => order.get(row.key) ?? Number.MAX_SAFE_INTEGER;
    const byReminder = (a: TaskRow, b: TaskRow): number =>
      (a.reminder?.at ?? 0) - (b.reminder?.at ?? 0);
    open.sort((a, b) => rank(a) - rank(b));
    done.sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
    coming.sort(byReminder);
    reminders.sort(byReminder);
    overdue.sort(byReminder);
    return {
      pinned: [...open, ...done],
      open: open.length,
      high,
      next: coming[0] ?? null,
      later: coming.slice(1),
      remindersLeft: coming.length,
      reminders,
      overdue,
      progress: { done: [...counted.values()].filter(Boolean).length, total: counted.size },
      rollover:
        this.today.answered === day
          ? []
          : open.filter(({ key }) => this.today.pinnedDay(key, now) < day),
    };
  }

  /** Every task with a reminder, whatever became of it. */
  withReminders(now: Date): (RingingTask & { readonly listId: string; readonly off: boolean })[] {
    // One task that is in two lists (its old copy, SPACE-07) rings once, and is missed once.
    const known = new Set<string>();
    return this.taskLists().flatMap((list) =>
      [...allTasks(list.file.document)].flatMap(({ task }) => {
        const { reminder, muted } = task.line.fields;
        // A provisional key isn't in the file yet: a notification couldn't name the task by it.
        if (!reminder || task.key.startsWith('~')) return [];
        const at = toDate(atDefaultTime(reminder.value)).getTime();
        const off = Boolean(muted) || task.line.status !== ' ';
        // (Done or off in one of them, it still rings for the other.)
        if (known.has(`${task.key} ${at}`)) return [];
        if (!off) known.add(`${task.key} ${at}`);
        const { title, listName, priority } = taskRow(task, this.home(list), now);
        return [
          {
            key: this.prefixOf(list) + task.key,
            at,
            title,
            listId: this.idOf(list),
            listName,
            priority,
            off,
          },
        ];
      }),
    );
  }

  /** Every reminder still to ring, for Android's alarms (MOB-08). */
  reminders(now: Date): RingingTask[] {
    return this.withReminders(now)
      .filter(({ at, off }) => !off && at > now.getTime())
      .map(({ key, at, title, listName, priority }) => ({ key, at, title, listName, priority }));
  }

  // ── Changing things ──

  /** One change after another; every one ends with the screens looking again. */
  private run<T>(work: () => Promise<T>, by: 'user' | 'sync' = 'user'): Promise<T> {
    const start = (): Promise<T> => {
      if (by === 'user') {
        this.undoText = null;
        this.wayBack = null;
        this.ownChanges++;
      }
      return work();
    };
    const next = this.queue.then(start, start).finally(async () => {
      await this.saveSideFiles();
      this.version++;
      for (const listener of this.listeners) listener();
      if (by === 'user') for (const listener of this.ownListeners) listener();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async saveSideFiles(): Promise<void> {
    await Promise.all([
      this.today.save(this.files),
      ...this.all.flatMap(({ meta, sidebar, files }) => [meta.save(files), sidebar.save(files)]),
    ]);
    // A write that failed is tried again with the next change.
    const locks = this.locks.broken ? this.locksSaved : this.locks.text();
    if (locks === this.locksSaved) return;
    await this.files.write(LOCKS, locks).then(
      () => (this.locksSaved = locks),
      () => undefined,
    );
  }

  /** Applies an operation and writes it; what undoes it, naming tasks by the IDs just written. */
  private async apply(list: Loaded, op: Op, now: Date): Promise<Op> {
    const { applied, renamed } = await list.file.change(this.files, op, now, this.isTaken);
    list.edited = now.getTime();
    const id = (key: string): string => renamed.get(key) ?? key;
    const { meta } = list.space;
    meta.touch(
      applied.touched.map(({ key }) => id(key)),
      now,
    );
    meta.seen(
      [...allTasks(list.file.document)].map(({ task }) => task.key),
      now,
    );
    return (
      renameKeys(
        {
          done: [{ label: '', op, inverse: applied.inverse, mergeKey: null, time: 0 }],
          undone: [],
        },
        renamed,
      ).done[0]?.inverse ?? applied.inverse
    );
  }

  /** The list whose file this is: undo finds it again after a rename. */
  private at(file: ListFile): Loaded {
    const list = this.lists.find((each) => each.file === file);
    if (!list) throw new Error('That list is gone');
    return list;
  }

  private async change(list: Loaded, op: Op, label: string, key: string, now: Date): Promise<Done> {
    const { file } = list;
    const inverse = await this.apply(list, op, now);
    if (wholeText(inverse)) this.undoText = file;
    this.lastUndo = async (later) => {
      await this.apply(this.at(file), inverse, later);
    };
    // (A new task's own ID: as its row has it.)
    const row = key === '' || key.includes(IN_LIST) ? key : this.prefixOf(list) + key;
    return { label, listId: this.idOf(list), key: row };
  }

  private onTask(
    key: string,
    make: (
      list: Loaded,
      task: TaskNode,
      /** As its list knows it (`taskAt`). */
      id: string,
    ) => readonly [op: Op | null, label: string],
    now: Date,
  ): Promise<Done | null> {
    return this.run(async () => {
      const at = this.taskAt(key);
      const found = at && findTask(at.list.file.document, at.key);
      if (!at || !found) return null;
      const { list } = at;
      const [op, label] = make(list, found.task, at.key);
      return op ? this.change(list, op, label, key, now) : null;
    });
  }

  /** Undoes the last change, once; false when there is none. */
  async undo(now: Date): Promise<boolean> {
    const { wayBack } = this;
    if (wayBack) {
      // (Outside the queue: sync may have to finish something that waits for it.)
      this.wayBack = null;
      await wayBack();
      return true;
    }
    return this.run(async () => {
      const undo = this.lastUndo;
      if (!undo) return false;
      this.lastUndo = null;
      await undo(now);
      return true;
    });
  }

  setDone(key: string, done: boolean, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, task, id) => {
        if ((task.line.status !== ' ') === done) return [null, ''];
        if (!done)
          return [
            uncompleteTask(
              file.document,
              file.path,
              id,
              (each) => this.completedAfter.get(each) ?? null,
            ),
            'Task reopened',
          ];
        const completion = completeTask(file.document, file.path, id, fromDate(now));
        if (completion) this.completedAfter.set(id, completion.completedAfter);
        return [completion?.op ?? null, 'Task completed'];
      },
      now,
    );
  }

  /**
   * The title as typed, with shorthand (CAP-03, `title-edit.ts`); emptied without notes, nothing
   * changes. A `##list` moves the task there, a new one is made for it (D-111): one undo with it.
   */
  editTitle(
    key: string,
    text: string,
    now: Date,
    picked: string | null = null,
  ): Promise<Done | null> {
    return this.run(async () => {
      const at = this.taskAt(key);
      const task = at && findTask(at.list.file.document, at.key)?.task;
      if (!at || !task) return null;
      const { list, key: id } = at;
      const { file } = list;
      const parsed = this.parse(text, now, picked);
      const title = parsed.title.trim();
      const usable = title !== '' || getBody(task).trim() !== '';
      const op = bulk([
        usable && title !== task.line.title.trim() ? editTitle(file.path, id, title) : null,
        parsed.priority ? setPriority(file.path, id, parsed.priority) : null,
        parsed.reminder ? setReminder(file.path, id, parsed.reminder) : null,
      ]);
      const done = op && (await this.change(list, op, 'Task changed', key, now));
      const { target } = parsed;
      const to: MoveTarget | null =
        target.kind === 'new'
          ? { newList: target.name }
          : target.kind === 'existing' || target.kind === 'close-match'
            ? target.list.id
            : null;
      if (to === null || to === this.idOf(list)) return done;
      const undoEdit = done && this.lastUndo;
      const moved = await this.moveNow([key], to, now);
      const undoMove = this.lastUndo;
      if (moved && undoEdit)
        this.lastUndo = async (later) => {
          await undoMove?.(later);
          await undoEdit(later);
        };
      return moved ?? done;
    });
  }

  /** A task's notes from the editor (`overlaid`). */
  setBody(key: string, typed: string, now: Date, over?: Over): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, task, id) => {
        const current = getBody(task).trim();
        const from = over && { ...over, base: over.base.trim() };
        const body = this.overlaid(typed.trim(), current, now, from).trim();
        return [body === current ? null : setBody(file.path, id, body), 'Notes changed'];
      },
      now,
    );
  }

  setPriority(key: string, priority: Priority | null, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, _task, id) => [
        setPriority(file.path, id, priority),
        priority ? `Priority ${priority}` : 'No priority',
      ],
      now,
    );
  }

  setReminder(key: string, at: LocalDateTime | null, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, _task, id) => [
        setReminder(file.path, id, at),
        at ? 'Reminder set' : 'Reminder removed',
      ],
      now,
    );
  }

  setMuted(key: string, muted: boolean, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, task, id) => [
        task.line.fields.reminder ? setMuted(file.path, id, muted) : null,
        muted ? 'Reminder off' : 'Reminder on',
      ],
      now,
    );
  }

  setPinned(key: string, pinned: boolean, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, task, id) => {
        if ((task.line.fields.pinned !== undefined) === pinned) return [null, ''];
        if (pinned) this.today.pinnedNow(key, now);
        return [setPinned(file.path, id, pinned), pinned ? 'Pinned to Today' : 'Unpinned'];
      },
      now,
    );
  }

  duplicate(key: string, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, _task, id) => [
        duplicateTask(file.document, file.path, id, () => this.newId()),
        'Task duplicated',
      ],
      now,
    );
  }

  /** TASK-04: a subtask at the end of a task's own, shorthand read as in a title. */
  addSubtask(key: string, text: string, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, _task, id) => {
        const { title, priority, reminder } = parseCapture(text, { now, lists: [] });
        const parent = findTask(file.document, id)?.parent;
        if (title.trim() === '' || parent) return [null, ''];
        const task = { id: this.newId(), title, priority, reminder };
        const where = { at: 'child', parent: id, index: 'last' } as const;
        return [addTask(file.document, file.path, task, where), 'Subtask added'];
      },
      now,
    );
  }

  /** TASK-01: next to another task at its level. */
  place(key: string, at: 'before' | 'after', other: string, now: Date): Promise<Done | null> {
    return this.onTask(
      key,
      ({ file }, _task, id) => [
        placeTask(file.document, file.path, id, { at, key: this.taskAt(other)?.key ?? other }),
        'Task moved',
      ],
      now,
    );
  }

  /** Today's own order (TODAY-01); the lists stay as they are. */
  orderToday(keys: readonly string[]): Promise<Done | null> {
    return this.run(() => {
      const before = this.today.order;
      if (before.join('\n') === keys.join('\n')) return Promise.resolve(null);
      this.today.setOrder(keys);
      this.lastUndo = () => Promise.resolve(this.today.setOrder(before));
      return Promise.resolve({ label: 'Task moved', listId: INBOX, key: null });
    });
  }

  /** TODAY-02: yesterday's unfinished tasks stay pinned, or are unpinned. */
  answerRollover(keep: boolean, now: Date): Promise<Done | null> {
    return this.run(async () => {
      const rows = this.todayView(now).rollover;
      this.today.answer(now);
      if (keep) {
        this.today.keep(
          rows.map(({ key }) => key),
          now,
        );
        return null;
      }
      const undo: { file: ListFile; inverse: Op }[] = [];
      for (const list of this.taskLists()) {
        const op = bulk(
          rows
            .filter(({ listId }) => listId === this.idOf(list))
            .map(({ key }) => setPinned(list.file.path, key, false)),
        );
        if (op) undo.unshift({ file: list.file, inverse: await this.apply(list, op, now) });
      }
      if (undo.length === 0) return null;
      this.lastUndo = async (later) => {
        for (const { file, inverse } of undo) await this.apply(this.at(file), inverse, later);
      };
      return { label: 'Unpinned', listId: INBOX, key: null };
    });
  }

  /** REM-11 (D-220): overdue reminders to their own time, today or tomorrow; all without `key`. */
  moveOverdue(now: Date, key?: string): Promise<Done | null> {
    return this.run(async () => {
      const due = new Map(
        this.todayView(now)
          .overdue.filter((row) => key === undefined || row.key === key)
          .map((row) => [row.key, nextSameTime(fromDate(new Date(row.reminder?.at ?? 0)), now)]),
      );
      const chosen = this.taskLists().flatMap((list) => {
        if (list.file.readOnly !== null) return [];
        const prefix = this.prefixOf(list);
        const tasks = [...allTasks(list.file.document)]
          .map(({ task }) => task)
          .filter(({ key }) => due.has(prefix + key));
        return tasks.length > 0 ? [{ list, tasks }] : [];
      });
      if (chosen.length === 0) return null;
      this.lastUndo = await this.applyAll(
        chosen.map(({ list, tasks }) => ({
          list,
          op: bulk(
            tasks.map((task) =>
              setReminder(
                list.file.path,
                task.key,
                due.get(this.prefixOf(list) + task.key) ?? null,
              ),
            ),
          ),
        })),
        now,
      );
      const to = key === undefined ? undefined : due.get(key);
      return this.said(
        chosen,
        to ? `Rolled over to ${lowerDay(describeTime(to, now))}` : 'Rolled over',
        'rolled over',
      );
    });
  }

  /** TASK-12: into the Trash first, so it is never only in memory. */
  deleteTask(key: string, now: Date): Promise<Done | null> {
    return this.deleteTasks([key], now);
  }

  /** Each into a Trash file of its own, all of them back with one undo (TASK-07). */
  deleteTasks(keys: readonly string[], now: Date): Promise<Done | null> {
    return this.run(async () => {
      const chosen = this.chosen(keys);
      if (chosen.length === 0) return null;
      const kept = chosen.flatMap(({ list, tasks }) =>
        tasks.map((task) => ({
          space: list.space,
          path: list.space.path(
            `${TRASH}/${stamp(now)}-task-${task.key.replace(/[^\w-]/g, '')}.md`,
          ),
          text: this.trashText(task, list, now),
        })),
      );
      const written: string[] = [];
      let back: Undo;
      try {
        for (const { path, text } of kept) {
          written.push(path);
          await this.files.write(path, text);
        }
        back = await this.applyAll(
          chosen.map(({ list, tasks }) => ({
            list,
            op: bulk(tasks.map(({ key }) => deleteTask(list.file.path, key))),
          })),
          now,
        );
      } catch (error) {
        for (const path of written) await this.files.remove(path).catch(() => undefined);
        throw error;
      }
      for (const { space, text } of kept) {
        space.trashCount++;
        this.remember(text);
      }
      this.lastUndo = async (later) => {
        await back(later);
        for (const { space, path } of kept) {
          await this.files.remove(path);
          space.trashCount--;
        }
      };
      return this.said(chosen, 'Task deleted', 'deleted');
    });
  }

  /** A deleted task's file, as the desktop writes it (docs/04 §6, Trash). */
  private trashText(task: TaskNode, list: Loaded, now: Date): string {
    const { listId, listName } = this.home(list);
    const head = `---\nflint: 1\ntrashed: ${formatLocalDateTime(fromDate(now))}\nlist: ${listId}\nlistName: ${JSON.stringify(listName)}\n---\n`;
    // Inserted, not pasted: a subtask becomes a task of its own, without its indentation.
    const path = 'trash.md';
    const op: Op = {
      type: 'insert',
      list: path,
      task: { ...task, eol: '\n' },
      where: { at: 'top' },
    };
    const document = applyOp(new Map([[path, parseDocument(head)]]), op)?.documents.get(path);
    if (!document) throw new Error('the task could not be kept');
    return serializeDocument(document);
  }

  /**
   * TASK-11: to the top of another list. The target is written first: stopped in between, there is
   * a copy, never a loss.
   */
  moveTo(key: string, to: MoveTarget, now: Date): Promise<Done | null> {
    return this.moveTasks([key], to, now);
  }

  /**
   * Together, in the order they have (D-29), with one undo (TASK-07). A new list is made for them;
   * the undo removes it again, if nothing else came into it.
   */
  moveTasks(keys: readonly string[], to: MoveTarget, now: Date): Promise<Done | null> {
    return this.run(() => this.moveNow(keys, to, now));
  }

  private async moveNow(keys: readonly string[], to: MoveTarget, now: Date): Promise<Done | null> {
    const chosen = this.chosen(keys).filter(({ list }) => this.idOf(list) !== to);
    if (chosen.length === 0) return null;
    if (typeof to !== 'string') {
      const problem = this.nameProblem(to.newList);
      if (problem) throw new NameProblem(problem);
    }
    // (Asked before a new list is made: one of their pictures may still be on its way.)
    const goal = typeof to === 'string' ? this.find(to).space : this.personal;
    for (const { list, tasks } of chosen)
      if (list.space !== goal) await this.carry(JSON.stringify(tasks), list.space, goal);
    const made = typeof to === 'string' ? null : await this.create(to.newList.trim(), 'tasks');
    const target = made ?? this.find(to as string);
    if (this.modeOf(target) === 'note') return null;
    const undos: Undo[] = [];
    const back: Undo = async (later) => {
      for (const undo of [...undos].reverse()) await undo(later);
      if (made) await this.dropEmpty(made);
    };
    try {
      // Each goes on top, so the last list first: they end up in the order they were chosen from.
      for (const { list: source, tasks } of [...chosen].reverse()) {
        const op = moveTasksToList(
          new Map([source, target].map(({ file }) => [file.path, file.document])),
          source.file.path,
          tasks.map(({ key }) => key),
          target.file.path,
        );
        const ops = op?.type === 'batch' ? op.ops : [];
        const part = (list: Loaded): Op | null =>
          bulk(ops.filter((each) => 'list' in each && each.list === list.file.path));
        const [sourceFile, targetFile] = [source.file, target.file];
        const [insert, remove] = [part(target), part(source)];
        if (!insert || !remove) continue;
        // (The whole of what goes in: a task's notes and its subtasks'.)
        await this.carry(JSON.stringify(insert), source.space, target.space);
        const inserted = await this.apply(target, insert, now);
        const removed = await this.apply(source, remove, now);
        undos.push(async (later) => {
          await this.apply(this.at(sourceFile), removed, later);
          await this.apply(this.at(targetFile), inserted, later);
        });
      }
    } catch (error) {
      // What had moved can still go back, with Undo; what was being moved is there twice at most.
      if (undos.length > 0) this.lastUndo = back;
      throw error;
    }
    if (undos.length === 0) return null;
    this.lastUndo = back;
    const where = `moved to ${this.nameOf(target)}`;
    return { ...this.said(chosen, `M${where.slice(1)}`, where), listId: this.idOf(target) };
  }

  // ── Several tasks at once (TASK-07, MOB-17): one change, one undo ──

  /**
   * The tasks, by list and in its order; a subtask whose task is chosen too goes with it. Today's
   * are from several lists (MOB-19).
   */
  private chosen(keys: readonly string[]): Chosen[] {
    const wanted = new Set(keys);
    return this.taskLists().flatMap((list) => {
      if (list.file.readOnly !== null) return [];
      const prefix = this.prefixOf(list);
      const tasks = [...allTasks(list.file.document)]
        .filter(
          ({ task, parent }) =>
            wanted.has(prefix + task.key) && !(parent && wanted.has(prefix + parent.key)),
        )
        .map(({ task }) => task);
      return tasks.length > 0 ? [{ list, tasks }] : [];
    });
  }

  /** `Task deleted` for one, `3 tasks deleted` for more. */
  private said(chosen: readonly Chosen[], one: string, many: string): Done {
    const tasks = chosen.flatMap((each) => each.tasks);
    const single = tasks.length === 1 ? tasks[0] : undefined;
    return {
      label: single ? one : `${tasks.length} tasks ${many}`,
      listId: chosen[0] ? this.idOf(chosen[0].list) : INBOX,
      key: single?.key ?? null,
    };
  }

  /** One list after another; when one can't be written, those before it go back. */
  private async applyAll(
    changes: readonly { readonly list: Loaded; readonly op: Op | null }[],
    now: Date,
  ): Promise<Undo> {
    const done: { readonly file: ListFile; readonly inverse: Op }[] = [];
    const back: Undo = async (later) => {
      for (const { file, inverse } of [...done].reverse())
        await this.apply(this.at(file), inverse, later);
    };
    try {
      for (const { list, op } of changes) {
        const { file } = list;
        if (op) done.push({ file, inverse: await this.apply(list, op, now) });
      }
    } catch (error) {
      await back(now).catch(() => undefined);
      throw error;
    }
    return back;
  }

  /** `make` runs when its turn comes: it sees the tasks as every change before it left them. */
  private onChosen(
    keys: readonly string[],
    make: (chosen: readonly Chosen[]) => {
      readonly tasks: (task: TaskNode) => boolean;
      readonly op: (task: TaskNode, list: Loaded) => Op | null;
      readonly said: readonly [one: string, many: string];
    },
    now: Date,
  ): Promise<Done | null> {
    return this.run(async () => {
      const all = this.chosen(keys);
      const { tasks: which, op, said } = make(all);
      const chosen = all.flatMap(({ list, tasks }) => {
        const changed = tasks.filter(which);
        return changed.length > 0 ? [{ list, tasks: changed }] : [];
      });
      if (chosen.length === 0) return null;
      this.lastUndo = await this.applyAll(
        chosen.map(({ list, tasks }) => ({ list, op: bulk(tasks.map((task) => op(task, list))) })),
        now,
      );
      return this.said(chosen, ...said);
    });
  }

  /** Completes the open ones; when none is open, reopens them all (D-77). */
  toggleTasks(keys: readonly string[], now: Date): Promise<Done | null> {
    return this.onChosen(
      keys,
      (chosen) => {
        const isOpen = ({ line }: TaskNode): boolean => line.status === ' ';
        if (!chosen.some(({ tasks }) => tasks.some(isOpen)))
          return {
            tasks: () => true,
            op: ({ key }, { file }) =>
              uncompleteTask(
                file.document,
                file.path,
                key,
                (id) => this.completedAfter.get(id) ?? null,
              ),
            said: ['Task reopened', 'reopened'],
          };
        return {
          tasks: isOpen,
          op: ({ key }, { file }) => {
            const completion = completeTask(file.document, file.path, key, fromDate(now));
            if (completion) this.completedAfter.set(key, completion.completedAfter);
            return completion?.op ?? null;
          },
          said: ['Task completed', 'completed'],
        };
      },
      now,
    );
  }

  /** Only open tasks have a priority to set (TASK-07). */
  prioritiseTasks(
    keys: readonly string[],
    priority: Priority | null,
    now: Date,
  ): Promise<Done | null> {
    return this.onChosen(
      keys,
      () => ({
        tasks: ({ line }) =>
          line.status === ' ' && (line.fields.priority?.value ?? null) !== priority,
        op: ({ key }, { file }) => setPriority(file.path, key, priority),
        said: [
          priority ? `Priority ${priority}` : 'No priority',
          `set to ${priority ?? 'no'} priority`,
        ],
      }),
      now,
    );
  }

  pinTasks(keys: readonly string[], pinned: boolean, now: Date): Promise<Done | null> {
    return this.onChosen(
      keys,
      (chosen) => {
        const changes = ({ line }: TaskNode): boolean =>
          (line.fields.pinned !== undefined) !== pinned;
        // On top of Today, in the order the lists have them (D-90).
        const tasks = chosen.flatMap((each) => each.tasks).filter(changes);
        if (pinned) for (const { key } of tasks.reverse()) this.today.pinnedNow(key, now);
        return {
          tasks: changes,
          op: ({ key }, { file }) => setPinned(file.path, key, pinned),
          said: pinned ? ['Pinned to Today', 'pinned to Today'] : ['Unpinned', 'unpinned'],
        };
      },
      now,
    );
  }

  // ── Capture (CAP-01 to CAP-05, MOB-02) ──

  listInfos(): ListInfo[] {
    const infos = this.lists.map((list): ListInfo => {
      const { listId, listName } = this.home(list);
      return {
        id: listId,
        name: listName,
        mode: this.modeOf(list),
        ...(!list.space.own && { space: { id: list.space.id, name: list.space.name } }),
      };
    });
    // (Your own before a space's: of two with one name, `##` means yours.)
    return infos.sort((a, b) => Number(b.id === INBOX) - Number(a.id === INBOX));
  }

  /** `picked`: the list chosen in the `##` menu; it wins while `##` still names it (SPACE-04). */
  parse(text: string, now: Date, picked: string | null = null): CaptureParse {
    const lists = this.listInfos();
    // (Of several lists with one name, the first is meant: the one picked, else your own.)
    if (picked !== null) lists.sort((a, b) => Number(b.id === picked) - Number(a.id === picked));
    return parseCapture(text, { now, lists });
  }

  /**
   * Saves a capture into the list it was opened from, or the one its `##` names. `links`: what was
   * added to it, `attachments/…`, and what else goes into its notes as it is (a shared text).
   * `pinned`: added on Today (MOB-14, TODAY-01). `given`: the ID it gets, from `freshId` (MOB-23).
   */
  capture(
    text: string,
    listId: string,
    now: Date,
    links: readonly string[] = [],
    notes = '',
    pinned = false,
    picked: string | null = null,
    given: string | null = null,
  ): Promise<Done | null> {
    return this.run(async () => {
      const parsed = this.parse(text, now, picked);
      const body = [parsed.body.trim(), notes.trim(), ...links.map((link) => `![](${link})`)]
        .filter((part) => part !== '')
        .join('\n');
      if (parsed.title.trim() === '' && body === '') return null;
      const { target } = parsed;
      let created = false;
      let list: Loaded;
      if (target.kind === 'new') {
        list = await this.create(target.name, 'tasks');
        created = true;
      } else if (target.kind === 'existing' || target.kind === 'close-match')
        list = this.find(target.list.id);
      else list = this.find(listId);
      await this.carry(body, this.personal, list.space);
      const id = given ?? this.newId();
      const op = addTask(list.file.document, list.file.path, {
        id,
        title: parsed.title,
        ...(body === '' ? {} : { body }),
        priority: parsed.priority,
        reminder: parsed.reminder,
        pinned,
      });
      const done = await this.change(list, op, `Added to ${this.nameOf(list)}`, id, now);
      list.space.meta.touch([id], now, true);
      if (pinned) this.today.pinnedNow(id, now);
      const undo = this.lastUndo;
      if (created && undo)
        this.lastUndo = async (later) => {
          await undo(later);
          await this.dropEmpty(list);
        };
      return done;
    });
  }

  /**
   * A capture as it was typed, in the Inbox: nothing in it is shorthand. For one that would otherwise
   * be lost: only shorthand, or for a list that can't be written (MOB-23).
   */
  captureAsIs(text: string, now: Date, pinned: boolean, id: string): Promise<Done | null> {
    return this.run(async () => {
      const [title = '', ...rest] = text.trim().split(/\r?\n/);
      const body = rest.join('\n').trim();
      const list = this.find(INBOX);
      await this.carry(body, this.personal, list.space);
      const op = addTask(list.file.document, list.file.path, {
        id,
        title: title.trim(),
        ...(body === '' ? {} : { body }),
        priority: null,
        reminder: null,
        pinned,
      });
      const done = await this.change(list, op, `Added to ${this.nameOf(list)}`, id, now);
      list.space.meta.touch([id], now, true);
      if (pinned) this.today.pinnedNow(id, now);
      return done;
    });
  }

  /** CAP-12: today's latest quick note, or null; what a capture into a note goes to. */
  latestQuickNote(now: Date): string | null {
    const today = dayStamp(now);
    let latest: { readonly id: string; readonly at: string } | null = null;
    for (const list of this.lists) {
      const id = this.idOf(list);
      // (NOTE-11: nothing is written into a note you can't see.)
      const at =
        this.isQuick(list) && !this.lockedNote(list) ? (list.space.meta.created(id) ?? '') : '';
      // Made in the same minute, the later one in the list was made last.
      if (at.startsWith(today) && list.file.readOnly === null && at >= (latest?.at ?? ''))
        latest = { id, at };
    }
    return latest?.id ?? null;
  }

  /**
   * CAP-12, MOB-14: a capture as a paragraph at the end of a note: `noteId`, today's latest quick
   * note (`null`), or a new quick one (`'+'`, or when that note can't be written: a capture always
   * lands somewhere). Nothing in it is shorthand.
   */
  captureToNote(
    typed: string,
    noteId: string | null,
    now: Date,
    links: readonly string[] = [],
  ): Promise<Done | null> {
    return this.run(async () => {
      const text = [
        typed.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd(),
        ...links.map((link) => `![](${link})`),
      ]
        .filter((part) => part !== '')
        .join('\n\n');
      if (text === '') return null;
      const wanted = noteId ?? this.latestQuickNote(now);
      const there = this.lists.find((list) => this.idOf(list) === wanted);
      const usable =
        there &&
        this.modeOf(there) === 'note' &&
        there.file.readOnly === null &&
        !this.lockedNote(there);
      const note = usable ? there : await this.createQuick(now);
      await this.carry(text, this.personal, note.space);
      const before = serializeDocument(note.file.document);
      const head = HEADER.exec(before)?.[0] ?? '';
      const added = `${paragraphAfter(before.slice(head.length), text)}\n`;
      const next = before + added.replace(/\r?\n/g, note.file.document.eol);
      const label = usable ? `Added to ${shownName(note.name, now)}` : 'Added to a new quick note';
      const op: Op = { type: 'setText', list: note.file.path, text: next };
      const done = await this.change(note, op, label, '', now);
      const undo = this.lastUndo;
      if (!usable && undo)
        this.lastUndo = async (later) => {
          await undo(later);
          await this.dropUnchanged(note, before);
        };
      return { ...done, key: null };
    });
  }

  // ── Lists and notes (LIST-01, LIST-03, MOB-10) ──

  /** Why a name can't be used, or null. */
  nameProblem(name: string, except?: string, spaceId: string = PERSONAL_SPACE): string | null {
    const wanted = name.trim();
    if (wanted === '') return 'It needs a name';
    if (!isValidListName(wanted)) return 'That can’t be a file name on every device';
    const same = this.lists.some(
      (list) =>
        list.space.id === spaceId &&
        this.idOf(list) !== except &&
        normalizeListName(this.nameOf(list)) === normalizeListName(wanted),
    );
    return same ? 'A list with that name exists' : null;
  }

  private async create(
    name: string,
    mode: Mode,
    id = this.newId(),
    text = header(id, mode),
    space = this.personal,
  ): Promise<Loaded> {
    const path = space.path(`${name}.md`);
    if ((await this.files.read(path)).kind !== 'missing')
      throw new NameProblem('A list with that name exists');
    await this.files.write(path, text);
    const list = { space, name, file: await ListFile.open(this.files, path), edited: Date.now() };
    this.lists.push(list);
    space.meta.seen([id], new Date());
    return list;
  }

  /** Removes a list Flint just made, only while nothing is in it. */
  private async dropEmpty(list: Loaded): Promise<void> {
    const id = list.file.document.frontmatter?.id ?? '';
    await this.dropUnchanged(list, header(id, this.modeOf(list)));
  }

  /** Removes a list Flint made, only while it is still exactly as made. */
  private async dropUnchanged(list: Loaded, text: string): Promise<void> {
    if (serializeDocument(list.file.document) !== text) return;
    await this.files.remove(list.file.path);
    this.lists = this.lists.filter((each) => each !== list);
  }

  newList(name: string, mode: Mode, now: Date, spaceId: string = PERSONAL_SPACE): Promise<Done> {
    void now;
    return this.run(async () => {
      const problem = this.nameProblem(name, undefined, spaceId);
      if (problem) throw new NameProblem(problem);
      const list = await this.create(name.trim(), mode, undefined, undefined, this.space(spaceId));
      this.lastUndo = () => this.dropEmpty(list);
      return { label: `Created ${list.name}`, listId: this.idOf(list), key: null };
    });
  }

  renameList(id: string, name: string): Promise<Done | null> {
    return this.run(async () => {
      const list = this.find(id);
      const wanted = name.trim();
      if (id === INBOX || wanted === list.name) return null;
      const problem = this.nameProblem(wanted, id, list.space.id);
      if (problem) throw new NameProblem(problem);
      const before = list.name;
      const text = serializeDocument(list.file.document);
      await this.moveFile(list, wanted);
      this.lastUndo = () => this.moveFile(list, before);
      // A quick note given a name is a note like the others (NOTE-08, Keep as a note).
      if (this.isQuick(list)) {
        const kept = text
          .split('\n')
          .filter((line) => !QUICK.test(line.trim()))
          .join('\n');
        await this.apply(list, { type: 'setText', list: list.file.path, text: kept }, new Date());
        this.undoText = list.file;
        this.lastUndo = async (later) => {
          await this.apply(list, { type: 'setText', list: list.file.path, text }, later);
          await this.moveFile(list, before);
        };
      }
      return { label: `Renamed to ${wanted}`, listId: this.idOf(list), key: null };
    });
  }

  private async moveFile(list: Loaded, name: string): Promise<void> {
    const path = list.space.path(`${name}.md`);
    await this.files.rename(list.file.path, path);
    list.name = name;
    list.file = await ListFile.open(this.files, path);
  }

  deleteList(id: string, now: Date): Promise<Done | null> {
    return this.deleteLists([id], now);
  }

  /** Each into the Trash, all of them back with one undo (MOB-19); Inbox stays. */
  deleteLists(ids: readonly string[], now: Date): Promise<Done | null> {
    return this.run(async () => {
      const lists = this.chosenLists(ids);
      if (lists.length === 0) return null;
      const label = this.saidLists(lists, ({ name }) => `Deleted ${name}`, 'deleted');
      const gone: { readonly list: Loaded; readonly path: string; readonly trashed: string }[] = [];
      const back = async (): Promise<void> => {
        for (let last = gone.at(-1); last; last = gone.at(-1)) {
          await this.files.rename(last.trashed, last.path);
          this.lists.push(last.list);
          last.list.space.trashCount--;
          gone.pop();
        }
      };
      try {
        for (const list of lists) {
          const { path } = list.file;
          gone.push({ list, path, trashed: await this.trashFile(list, now) });
        }
      } catch (error) {
        await back().catch(() => undefined);
        throw error;
      }
      this.lastUndo = back;
      return { label, listId: INBOX, key: null };
    });
  }

  /** Lists and notes by their IDs, in the sidebar's order, quick notes last; never Inbox. */
  private chosenLists(ids: readonly string[]): Loaded[] {
    const wanted = new Set(ids);
    const order = this.all.flatMap((space) =>
      this.arranged(space).flatMap((item) => (item.kind === 'group' ? item.lists : item.id)),
    );
    const place = (list: Loaded): number => {
      const at = order.indexOf(this.idOf(list));
      return at < 0 ? order.length : at;
    };
    return this.lists
      .filter((list) => this.idOf(list) !== INBOX && wanted.has(this.idOf(list)))
      .sort((a, b) => place(a) - place(b));
  }

  /** `3 notes deleted`; with a task list among them, `3 lists deleted`. */
  private saidLists(lists: readonly Loaded[], one: (list: Loaded) => string, many: string): string {
    const [first] = lists;
    if (first && lists.length === 1) return one(first);
    const kind = lists.every((list) => this.modeOf(list) === 'note') ? 'notes' : 'lists';
    return `${lists.length} ${kind} ${many}`;
  }

  private async trashFile(list: Loaded, now: Date): Promise<string> {
    const { path } = list.file;
    const trashed = list.space.path(`${TRASH}/${stamp(now)}-${list.name}.md`);
    await this.files.rename(path, trashed);
    this.lists = this.lists.filter((each) => each !== list);
    list.space.trashCount++;
    this.remember(serializeDocument(list.file.document));
    return trashed;
  }

  /** LIST-04: a note becomes a task list or the other way; nothing in it is lost (D-22, D-77). */
  convertList(id: string, now: Date): Promise<Done | null> {
    return this.run(async () => {
      const list = this.find(id);
      if (id === INBOX || list.file.readOnly !== null) return null;
      const toNote = this.modeOf(list) === 'tasks';
      const { document, path } = list.file;
      const op = (toNote ? convertToNote : convertToTasks)(document, path);
      const label = toNote ? 'Now a note' : 'Now a task list';
      const done = await this.change(list, op, label, '', now);
      return { ...done, listId: this.idOf(list), key: null };
    });
  }

  /**
   * TASK-17: the task becomes a note named after it (its body, its subtasks as a checklist) and
   * leaves its list. The note is written first: a crash in between leaves a copy, never a loss.
   */
  taskToNote(key: string, now: Date): Promise<Done | null> {
    return this.run(async () => {
      const at = this.taskAt(key);
      const task = at && findTask(at.list.file.document, at.key)?.task;
      if (!at || !task || at.list.file.readOnly !== null) return null;
      const { list } = at;
      const base = noteName(taskLabel(titlePlain(task.line.title.trim()), getBody(task)));
      let name = base;
      for (let count = 2; this.nameProblem(name, undefined, list.space.id) !== null; count++)
        name = `${base} ${count}`;
      const id = this.newId();
      const body = taskAsNoteText(task);
      const text = header(id, 'note') + (body === '' ? '' : `${body}\n`);
      const note = await this.create(name, 'note', id, text, list.space);
      const label = `Converted to note ${name}`;
      const done = await this.change(list, deleteTask(list.file.path, at.key), label, key, now);
      const back = this.lastUndo;
      this.lastUndo = async (later) => {
        await back?.(later);
        await this.dropUnchanged(note, text);
      };
      return { ...done, listId: id, key: null };
    });
  }

  // ── Moving between spaces (SPACE-07; `SpaceMoves` does what sync needs around it) ──

  readonly arriving = new Arrivals();

  has(id: string): boolean {
    return this.lists.some((list) => this.idOf(list) === id);
  }

  /** Why a list or note can't move to that space; null: it can. */
  moveProblem(id: string, to: string): string | null {
    const list = this.lists.find((each) => this.idOf(each) === id);
    if (!list) return 'That list is gone';
    const target = this.all.find((each) => each.id === to);
    if (!target) return 'That space is gone';
    if (id === INBOX) return 'Inbox stays in Personal';
    if (this.isQuick(list)) return 'Give it a name first, so it is a note';
    if (id.startsWith('file:')) return 'Change something in it first, so Flint knows it';
    if (list.file.readOnly !== null) return 'It can’t be changed on this phone';
    // (Its old copy here, of a list your PC moved there: two files would be one list.)
    if (list.space !== target && this.holds(to, this.sharedId(list)))
      return `${target.own ? 'Personal' : target.name} has this list already`;
    if (this.nameProblem(list.name, id, to) !== null)
      return `${target.own ? 'Personal' : target.name} has one named ${list.name}`;
    return null;
  }

  /** What goes along: its open and completed tasks, and its pictures and files that are here. */
  async moveContents(id: string): Promise<{
    readonly mode: Mode;
    readonly tasks: number;
    readonly files: number;
    readonly bytes: number;
  }> {
    const list = this.find(id);
    const { document } = list.file;
    const names = attachmentNames(serializeDocument(document));
    const sizes = await Promise.all(
      names.map((name) => {
        const path = this.attachment(name);
        return path === null ? Promise.resolve(null) : list.space.files.size(path);
      }),
    );
    const here = sizes.flatMap((size) => (size === null ? [] : [size]));
    const mode = this.modeOf(list);
    return {
      mode,
      tasks: mode === 'note' ? 0 : [...allTasks(document)].length,
      files: here.length,
      bytes: here.reduce((sum, size) => sum + size, 0),
    };
  }

  /**
   * Its file goes to that space's folder, with its pictures, its times and its place at the end of
   * the order; Undo brings it back to where it was. `fresh`: with new IDs (D-190 Q15). `guard` is
   * called right before the file moves, with the ID it gets, and again right after: what sync needs
   * then (`SpaceMoves`). `undo` gets the way back, to do the same around it.
   */
  moveToSpace(
    id: string,
    to: string,
    now: Date,
    options: MoveOptions & {
      readonly undo?: (
        movedId: string,
        back: (options: MoveOptions) => Promise<void>,
      ) => Promise<void>;
    } = {},
  ): Promise<Done | null> {
    return this.run(async () => {
      const problem = this.moveProblem(id, to);
      if (problem !== null) throw new NameProblem(problem);
      const list = this.find(id);
      const [from, target] = [list.space, this.space(to)];
      const order = this.arranged(from);
      const wasLocked = this.lockedNote(list);
      const original = serializeDocument(list.file.document);
      const movedId = await this.intoSpace(list, target, now, options);
      const moved = serializeDocument(list.file.document);
      // At the end, as on the PC; else a list the order doesn't know yet comes first.
      const there = this.arranged(target);
      target.sidebar.setItems([
        ...there.filter((item) => item.id !== movedId),
        ...there.filter((item) => item.id === movedId),
      ]);
      // (A lock would seem to keep the others out, D-216; the question said that it comes off.)
      if (wasLocked && !target.own) this.locks.set(id, false, now);
      const back = (around: MoveOptions = {}): Promise<void> =>
        this.run(async () => {
          const current = this.lists.find((each) => this.idOf(each) === movedId);
          if (current?.space !== target || !this.all.includes(from))
            throw new Error('it is elsewhere now');
          if (this.nameProblem(current.name, movedId, from.id) !== null)
            throw new Error('that name is taken now');
          // As it was, its IDs too: nobody has seen the ones it got.
          const asWas = serializeDocument(current.file.document) === moved ? original : null;
          const homeId = await this.intoSpace(current, from, new Date(), around, asWas);
          from.sidebar.setItems(
            order.map((item) =>
              item.kind === 'group'
                ? { ...item, lists: item.lists.map((each) => (each === id ? homeId : each)) }
                : item.id === id
                  ? { ...item, id: homeId }
                  : item,
            ),
          );
          if (wasLocked && !target.own) this.locks.set(homeId, true, new Date());
        });
      this.lastUndo = null;
      this.wayBack = () => (options.undo ? options.undo(movedId, back) : back());
      const name = target.own ? 'Personal' : target.name;
      return { label: `Moved to ${name}`, listId: movedId, key: null };
    });
  }

  /** Its pictures and files, ahead of it: a large one takes a while. `copied`: those it copied. */
  async carryTo(id: string, to: string, copied: string[] = []): Promise<void> {
    const list = this.find(id);
    await this.carry(serializeDocument(list.file.document), list.space, this.space(to), copied);
  }

  /** Copies a move made and that nothing in that space links (an Undo, a move that failed). */
  async dropCopies(spaceId: string, names: readonly string[]): Promise<void> {
    const space = this.all.find(({ id }) => id === spaceId);
    if (!space || names.length === 0) return;
    const linked = new Set(
      this.inSpace(space).flatMap(({ file }) => attachmentNames(serializeDocument(file.document))),
    );
    for (const name of names)
      if (!linked.has(name)) await space.files.remove(`attachments/${name}`).catch(() => undefined);
  }

  /** The pictures and files a list links that aren't on this phone. */
  async missingFiles(id: string): Promise<string[]> {
    const list = this.find(id);
    const missing: string[] = [];
    for (const name of attachmentNames(serializeDocument(list.file.document))) {
      const path = this.attachment(name);
      if (path !== null && (await list.space.files.size(path)) === null) missing.push(name);
    }
    return missing;
  }

  /**
   * Its file, and what is known of its times, in another space's folder; never over a file. The ID
   * it has there. One whose text changes on the way (new IDs, a picture under another name) is
   * written there whole before it leaves here, so that a phone that is full changes nothing.
   */
  private async intoSpace(
    list: Loaded,
    target: Space,
    now: Date,
    options: MoveOptions,
    /** The text to write there instead of its own (an Undo), unless it gets new IDs. */
    asWas: string | null = null,
  ): Promise<string> {
    const id = this.idOf(list);
    const { document } = list.file;
    const name = options.name ?? list.name;
    const path = target.path(`${name}.md`);
    if ((await this.files.read(path)).kind !== 'missing')
      throw new NameProblem('A list with that name exists');
    const before = serializeDocument(document);
    const renamed = await this.carry(before, list.space, target, options.copied, true);
    let movedId = id;
    let text = before;
    const made = new Set<string>();
    if (await options.fresh?.()) {
      const fresh = (): string => {
        const next = generateId((taken) => made.has(taken) || this.isTaken(taken));
        made.add(next);
        return next;
      };
      movedId = fresh();
      text = duplicateDocument(document, movedId, fresh);
    } else if (asWas !== null && asWas !== before) {
      text = asWas;
      movedId = parseDocument(asWas).frontmatter?.id ?? id;
    }
    for (const [name, other] of text === asWas ? [] : renamed)
      for (const form of new Set([name, encodeURIComponent(name), encodeURI(name)]))
        text = text.replaceAll(`attachments/${form}`, () => `attachments/${other}`);
    await options.guard?.(movedId);
    const old = list.file.path;
    if (text === before) await this.files.rename(old, path);
    else {
      await this.files.write(path, text);
      try {
        await this.files.remove(old);
      } catch (error) {
        await this.files.remove(path).catch(() => undefined);
        throw error;
      }
    }
    const { meta } = list.space;
    list.space = target;
    list.name = name;
    list.file = await ListFile.open(this.files, path);
    if (made.size > 0) target.meta.seen([...made], now);
    else
      for (const each of [id, ...[...allTasks(document)].map(({ task }) => task.key)]) {
        const times = meta.times(each);
        if (times) target.meta.adopt(each, times);
      }
    // (It has moved: a phone that is full now doesn't make that untrue. What the first call wrote
    // stands.)
    await options.guard?.(movedId).catch(() => undefined);
    return movedId;
  }

  duplicateList(id: string, now: Date): Promise<Done> {
    return this.run(async () => {
      const { copy, text } = await this.copyList(this.find(id), now);
      this.lastUndo = () => this.dropUnchanged(copy, text);
      return { label: `Duplicated as ${copy.name}`, listId: this.idOf(copy), key: null };
    });
  }

  /** Each below its own, one undo for all (MOB-19). */
  duplicateLists(ids: readonly string[], now: Date): Promise<Done | null> {
    return this.run(async () => {
      const lists = this.chosenLists(ids);
      if (lists.length === 0) return null;
      const copies: { readonly copy: Loaded; readonly text: string }[] = [];
      const back = async (): Promise<void> => {
        for (const { copy, text } of copies) await this.dropUnchanged(copy, text);
      };
      try {
        for (const list of lists) copies.push(await this.copyList(list, now));
      } catch (error) {
        await back().catch(() => undefined);
        throw error;
      }
      this.lastUndo = back;
      const [first] = copies;
      return {
        label: this.saidLists(lists, () => `Duplicated as ${first?.copy.name ?? ''}`, 'duplicated'),
        listId: first ? this.idOf(first.copy) : INBOX,
        key: null,
      };
    });
  }

  /** LIST-01, D-72: "<name> copy" right below it, new IDs, no reminders (they would ring twice). */
  private async copyList(
    list: Loaded,
    now: Date,
  ): Promise<{ readonly copy: Loaded; readonly text: string }> {
    const id = this.idOf(list);
    const base = `${this.nameOf(list)} copy`;
    let name = base;
    for (let count = 2; this.nameProblem(name, undefined, list.space.id) !== null; count++) {
      if (count > 99) throw new NameProblem('The copy needs a shorter name');
      name = `${base} ${count}`;
    }
    const made = new Set<string>();
    const fresh = (): string => {
      const next = generateId((taken) => made.has(taken) || this.isTaken(taken));
      made.add(next);
      return next;
    };
    const copyId = fresh();
    const text = duplicateDocument(list.file.document, copyId, fresh);
    // NOTE-11: a locked note's copy is locked from the first moment.
    if (this.lockedNote(list) && !this.locks.set(copyId, true, now))
      throw new NameProblem('Flint can’t read which notes are locked');
    const { space } = list;
    const copy = await this.create(name, this.modeOf(list), copyId, text, space);
    space.meta.seen([...made], now);
    const items = this.arranged(space);
    const group = items.find((item) => item.kind === 'group' && item.lists.includes(id));
    const place: Destination =
      group?.kind === 'group'
        ? { group: group.id, index: group.lists.indexOf(id) + 1 }
        : { group: null, index: items.findIndex((item) => item.id === id) + 1 };
    if (id !== INBOX) space.sidebar.setItems(placeItem(items, copyId, place));
    return { copy, text };
  }

  // ── Groups and the order of lists (LIST-05, LIST-06) ──

  private arranged(space: Space = this.personal): SidebarItem[] {
    return space.sidebar.arrange(
      this.inSpace(space)
        .filter((list) => this.idOf(list) !== INBOX && !this.isQuick(list))
        .map((list) => this.idOf(list)),
    );
  }

  /** The space a group or a list is in: no order ever mixes two of them. */
  private spaceWith(id: string): Space {
    return (
      this.all.find((space) =>
        this.arranged(space).some(
          (item) => item.id === id || (item.kind === 'group' && item.lists.includes(id)),
        ),
      ) ?? this.personal
    );
  }

  private arrange(
    space: Space,
    items: readonly SidebarItem[],
    label: string,
    listId: string = INBOX,
  ): Done {
    const before = this.arranged(space);
    space.sidebar.setItems(items);
    this.lastUndo = () => {
      space.sidebar.setItems(before);
      return Promise.resolve();
    };
    return { label, listId, key: null };
  }

  /** A list or a group to a place among the others, or a list into a group. */
  placeList(id: string, to: Destination): Promise<Done | null> {
    return this.run(() => {
      const space = this.spaceWith(id);
      const before = this.arranged(space);
      const after = placeItem(before, id, to);
      const same = JSON.stringify(after) === JSON.stringify(before);
      return Promise.resolve(same ? null : this.arrange(space, after, 'Moved', id));
    });
  }

  /**
   * Several into a group, at its end, or out of theirs, to the top (MOB-19), in the order they have.
   * Those already there stay where they are; a quick note has no place of its own to move from.
   */
  moveLists(ids: readonly string[], to: GroupTarget): Promise<Done | null> {
    return this.run(() => {
      const [first] = ids;
      if (first === undefined) return Promise.resolve(null);
      const space = this.spaceWith(first);
      const wanted = new Set(ids);
      let items = this.arranged(space);
      let group: string | null;
      let where: string;
      if (to !== null && typeof to !== 'string') {
        const problem = this.groupNameProblem(to.newGroup, undefined, space.id);
        if (problem) return Promise.reject(new NameProblem(problem));
        const made = this.groupOf(to.newGroup, items);
        items = [made, ...items];
        [group, where] = [made.id, `moved to ${made.name}`];
      } else {
        const found = items.find((item) => item.kind === 'group' && item.id === to);
        if (to !== null && found?.kind !== 'group') return Promise.resolve(null);
        group = to;
        where = found?.kind === 'group' ? `moved to ${found.name}` : 'moved out of the group';
      }
      const moving = items.flatMap((item) =>
        item.kind === 'group'
          ? item.id === group
            ? []
            : item.lists.filter((id) => wanted.has(id))
          : group !== null && wanted.has(item.id)
            ? [item.id]
            : [],
      );
      if (moving.length === 0) return Promise.resolve(null);
      const end = items.find((item) => item.id === group);
      const from = end?.kind === 'group' ? end.lists.length : 0;
      moving.forEach((id, at) => {
        items = placeItem(items, id, { group, index: from + at });
      });
      const label = this.saidLists(this.chosenLists(moving), () => `M${where.slice(1)}`, where);
      return Promise.resolve(this.arrange(space, items, label, moving[0]));
    });
  }

  /** A new, empty group. */
  private groupOf(
    name: string,
    items: readonly SidebarItem[],
  ): Extract<SidebarItem, { kind: 'group' }> {
    const id = `g-${generateId((taken) => items.some((item) => item.id === `g-${taken}`))}`;
    return { kind: 'group', id, name: name.trim(), lists: [] };
  }

  groupNameProblem(name: string, except?: string, spaceId: string = PERSONAL_SPACE): string | null {
    const wanted = name.trim().toLowerCase();
    if (wanted === '') return 'It needs a name';
    if ([...wanted].length > 60) return 'That name is too long';
    return this.arranged(this.space(spaceId)).some(
      (item) =>
        item.kind === 'group' && item.id !== except && item.name.trim().toLowerCase() === wanted,
    )
      ? 'A group with that name exists'
      : null;
  }

  /** D-80: a new group goes to the top; `listId` goes into it. */
  newGroup(name: string, listId?: string, spaceId: string = PERSONAL_SPACE): Promise<Done> {
    return this.run(() => {
      const space = listId === undefined ? this.space(spaceId) : this.spaceWith(listId);
      const problem = this.groupNameProblem(name, undefined, space.id);
      if (problem) return Promise.reject(new NameProblem(problem));
      const items = this.arranged(space);
      const group = this.groupOf(name, items);
      const made = [group, ...items];
      return Promise.resolve(
        this.arrange(
          space,
          listId ? placeItem(made, listId, { group: group.id, index: 0 }) : made,
          `Created ${group.name}`,
        ),
      );
    });
  }

  renameGroup(id: string, name: string): Promise<Done> {
    return this.run(() => {
      const space = this.spaceWith(id);
      const problem = this.groupNameProblem(name, id, space.id);
      if (problem) return Promise.reject(new NameProblem(problem));
      const items = this.arranged(space).map((item) =>
        item.kind === 'group' && item.id === id ? { ...item, name: name.trim() } : item,
      );
      return Promise.resolve(this.arrange(space, items, `Renamed to ${name.trim()}`));
    });
  }

  /** Its lists stay, in its place (D-73). */
  deleteGroup(id: string): Promise<Done | null> {
    return this.run(() => {
      const space = this.spaceWith(id);
      const items = this.arranged(space);
      const group = items.find((item) => item.kind === 'group' && item.id === id);
      if (group?.kind !== 'group') return Promise.resolve(null);
      const after = items.flatMap((item): SidebarItem[] =>
        item === group ? group.lists.map((list) => ({ kind: 'list', id: list })) : [item],
      );
      return Promise.resolve(this.arrange(space, after, `Deleted ${group.name} · its lists stay`));
    });
  }

  /** MOB-03: something shared, at the end of a note, under a line that says when. */
  appendToNote(id: string, text: string, now: Date): Promise<Done | null> {
    return this.run(async () => {
      const list = this.find(id);
      if (this.modeOf(list) !== 'note' || text.trim() === '' || this.lockedNote(list)) return null;
      await this.carry(text, this.personal, list.space);
      const { day, month, year, hour, minute } = fromDate(now);
      const two = (value: number): string => String(value).padStart(2, '0');
      const line = `**${day} ${MONTHS[month - 1] ?? ''} ${year}, ${two(hour)}:${two(minute)}**`;
      const current = serializeDocument(list.file.document);
      const eol = list.file.document.eol;
      const gap =
        current === '' || /\n\r?\n$/.test(current) || HEADER.exec(current)?.[0] === current;
      const added = [line, '', text.trim(), ''].join('\n').replace(/\r?\n/g, eol);
      const next = `${current}${/\n$/.test(current) || current === '' ? '' : eol}${gap ? '' : eol}${added}`;
      const done = await this.change(
        list,
        { type: 'setText', list: list.file.path, text: next },
        `Added to ${list.name}`,
        '',
        now,
      );
      return { ...done, key: null };
    });
  }

  /** NOTE-08: an untitled note named after now; left empty, it goes (`dropEmptyQuick`). */
  newQuickNote(now: Date): Promise<Done> {
    return this.run(async () => {
      const list = await this.createQuick(now);
      this.lastUndo = null;
      return { label: 'Quick note', listId: this.idOf(list), key: null };
    });
  }

  private async createQuick(now: Date): Promise<Loaded> {
    const { year, month, day, hour, minute } = fromDate(now);
    const two = (value: number): string => String(value).padStart(2, '0');
    const base = `Quick note ${year}-${two(month)}-${two(day)} ${two(hour)}${two(minute)}`;
    let name = base;
    for (let count = 2; this.nameProblem(name) !== null; count++) name = `${base} (${count})`;
    const id = this.newId();
    this.personal.meta.seen([id], now);
    return this.create(name, 'note', id, quickHeader(id));
  }

  /** An untitled quick note nothing was written in is deleted for good when it is left (D-99). */
  dropEmptyQuick(id: string): Promise<void> {
    return this.run(async () => {
      const list = this.lists.find((each) => this.idOf(each) === id);
      if (!list || !this.isQuick(list)) return;
      if (serializeDocument(list.file.document).replace(HEADER, '').trim() !== '') return;
      await this.files.remove(list.file.path);
      this.lists = this.lists.filter((each) => each !== list);
    });
  }

  /**
   * MEDIA-04: attachments nothing mentions any more are deleted: no list, note, archive or Trash
   * file has their name, and `kept` (a draft's) doesn't either. Only ones over a day old, when Flint
   * starts, so no undo can want them back. A space's own are gone at its provider once no list there links them; this is the copy here.
   */
  async cleanAttachments(now: Date, kept: readonly string[]): Promise<string[]> {
    const removed: string[] = [];
    for (const space of this.all) removed.push(...(await this.cleanSpace(space, now, kept)));
    return removed;
  }

  private async cleanSpace(space: Space, now: Date, kept: readonly string[]): Promise<string[]> {
    const { files } = space;
    const there = (await files.list('attachments')).filter(({ directory }) => !directory);
    if (there.length === 0) return [];
    const lists = this.inSpace(space);
    // A file Flint couldn't read may mention any of them.
    if (lists.some(({ file }) => file.readOnly !== null)) return [];
    if (!space.own && (await this.unreadIn(space.id).catch(() => '')) !== null) return [];
    const texts = lists.map(({ file }) => serializeDocument(file.document));
    for (const folder of [TRASH, '.flint/archive'])
      for (const { name, directory } of await files.list(folder)) {
        if (directory) continue;
        const text = await readText(files, `${folder}/${name}`);
        if (text === null) return [];
        texts.push(text);
      }
    const all = [...texts, ...kept].join('\n');
    const removed: string[] = [];
    for (const { name, modified } of there) {
      if (
        all.includes(name) ||
        all.includes(encodeURIComponent(name)) ||
        all.includes(encodeURI(name))
      )
        continue;
      if (now.getTime() - modified < 86_400_000) continue;
      await files.remove(`attachments/${name}`);
      removed.push(name);
    }
    return removed;
  }

  /** Conflicts in the spaces' lists and notes that nobody settled yet, by list. */
  spaceConflicts(): ReadonlyMap<string, { readonly space: string; readonly count: number }> {
    const found = new Map<string, { readonly space: string; readonly count: number }>();
    for (const list of this.lists) {
      if (list.space.own) continue;
      const text = serializeDocument(list.file.document);
      const count = countConflicts(text.replace(/^[ \t]+(?=>[ \t]?\[!conflict\])/gim, ''));
      if (count > 0) found.set(this.idOf(list), { space: list.space.id, count });
    }
    return found;
  }

  /**
   * What an editor hands in, over what is there now. When a sync wrote since the editor's `base`,
   * both changes are kept, as when two devices changed it (docs/04 §7), and `over.merged` says so.
   */
  private overlaid(text: string, current: string, now: Date, over: Over | undefined): string {
    const plain = (each: string): string => each.replace(/\r\n?/g, '\n');
    if (!over || plain(current) === plain(over.base)) return text;
    const labels = { mine: this.device, theirs: 'another device', when: conflictTime(now) };
    const { text: both } = mergeText(plain(over.base), text, current, labels);
    if (both !== text) over.merged();
    return both;
  }

  /**
   * A note's text (without its header) from the editor (`overlaid`); a file without a
   * header gets it now (D-23).
   */
  saveNote(id: string, typed: string, now: Date, over?: Over): Promise<string> {
    return this.run(async () => {
      const list = this.find(id);
      if (this.modeOf(list) !== 'note') throw new Error('not a note');
      const current = serializeDocument(list.file.document);
      const head = HEADER.exec(current)?.[0];
      const text = this.overlaid(typed, current.slice(head?.length ?? 0), now, over);
      const hasId = list.file.document.frontmatter?.id && !id.startsWith('file:');
      if (head !== undefined && hasId) {
        if (head + text !== current)
          await this.apply(list, { type: 'setText', list: list.file.path, text: head + text }, now);
        return id;
      }
      const newId = this.newId();
      // Whatever else the header holds stays (docs/04 §4).
      const kept = (head ?? '')
        .split(/\r?\n/)
        .slice(1, -2)
        .filter((line) => !/^(flint|id|mode):/.test(line));
      const fresh = ['---', 'flint: 1', `id: ${newId}`, 'mode: note', ...kept, '---', ''].join(
        '\n',
      );
      await this.apply(list, { type: 'setText', list: list.file.path, text: fresh + text }, now);
      return this.idOf(list);
    });
  }

  // ── Sync (SYNC-01, MOB-13): what `sync/side.ts` needs; its changes are the other devices' ──
  // Of your own lists only: a space syncs through its own files (SPACE-02).

  /** What can sync: everything with an ID of its own (D-23); an empty quick note doesn't (D-161). */
  syncEntries(): LocalItem[] {
    const groups = this.syncGroups();
    return this.inSpace(this.personal).flatMap((list) => {
      const listId = this.idOf(list);
      if (listId.startsWith('file:') || !list.file.document.frontmatter?.id) return [];
      const group = groups.find(({ lists }) => lists.includes(listId))?.id ?? null;
      const empty = serializeDocument(list.file.document).replace(HEADER, '').trim() === '';
      return [{ listId, name: this.nameOf(list), group, skip: this.isQuick(list) && empty }];
    });
  }

  syncGroups(spaceId: string = PERSONAL_SPACE): LocalGroup[] {
    const shared = this.sharedIds(this.space(spaceId));
    return this.arranged(this.space(spaceId)).flatMap((item) =>
      item.kind === 'group'
        ? [{ id: item.id, name: item.name, lists: item.lists.map((id) => shared.get(id) ?? id) }]
        : [],
    );
  }

  private known(id: string): Loaded | undefined {
    return this.inSpace(this.personal).find((list) => this.idOf(list) === id);
  }

  /** The file as it is now. */
  async syncText(id: string): Promise<string | null> {
    const list = this.known(id);
    return list ? readText(this.files, list.file.path) : null;
  }

  /** A free file name: another list has this one ("Groceries 2", D-161 Q2). */
  private freeName(name: string, id: string): string {
    const clean = [...name]
      .map((char) => (char < ' ' || /[<>:"/\\|?*]/.test(char) ? ' ' : char))
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
      .replace(/[. ]+$/, '');
    const wanted = isValidListName(clean) ? clean : 'Synced list';
    const taken = new Set(
      this.inSpace(this.personal)
        .filter((list) => this.idOf(list) !== id)
        .map((list) => list.name.toLowerCase()),
    );
    let free = wanted;
    for (let count = 2; taken.has(free.toLowerCase()); count++) free = `${wanted} ${count}`;
    return free;
  }

  /**
   * A merged list or note. Only over what the sync read (`expected`): what was written here since
   * then stays, and the next sync takes it along. Returns its name.
   */
  syncWrite(id: string, text: string, name: string, expected: string | null): Promise<string> {
    return this.run(async () => {
      const list = this.known(id);
      const free = list?.name ?? this.freeName(name, id);
      const path = list?.file.path ?? `${free}.md`;
      const read = await this.files.read(path);
      if ((read.kind === 'text' ? read.text : null) !== expected || read.kind === 'not-utf8')
        throw new ChangedHere(`${free} was changed meanwhile`);
      if (read.kind === 'unreadable') throw new Error(`${free} can't be read`);
      await this.files.write(path, text);
      if (!list) {
        const file = await ListFile.open(this.files, path);
        this.lists.push({ space: this.personal, name: free, file, edited: Date.now() });
        return free;
      }
      if (this.undoText === list.file) this.lastUndo = null;
      await list.file.reload(this.files);
      list.edited = Date.now();
      return free;
    }, 'sync');
  }

  syncRename(id: string, name: string): Promise<string> {
    return this.run(async () => {
      const list = this.known(id);
      if (!list) return name;
      const free = this.freeName(name, id);
      if (free !== list.name) await this.moveFile(list, free);
      return free;
    }, 'sync');
  }

  /** Deleted on another device: to the Trash here. */
  syncTrashList(id: string, now: Date): Promise<void> {
    return this.run(async () => {
      const list = this.known(id);
      if (list && id !== INBOX) await this.trashFile(list, now);
    }, 'sync');
  }

  /** A task deleted on another device: its lines into the Trash here. */
  syncTrashTask(listId: string, block: string, now: Date): Promise<void> {
    return this.run(() => this.trashBlock(this.known(listId), block, now), 'sync');
  }

  private async trashBlock(list: Loaded | undefined, block: string, now: Date): Promise<void> {
    const task = parseDocument(`${block}\n`).blocks.find(
      (each): each is TaskNode => each.kind === 'task',
    );
    if (!task || !list) return;
    const text = this.trashText(task, list, now);
    const name = `${TRASH}/${stamp(now)}-task-${task.key.replace(/[^\w-]/g, '')}.md`;
    const path = list.space.path(name);
    const again = (await this.files.read(path)).kind !== 'missing';
    await this.files.write(path, text);
    if (!again) list.space.trashCount++;
    this.remember(text);
  }

  /** Synced groups made so here (D-161 Q3): new ones last; a list that left one stays beside it. */
  applySyncGroups(
    given: readonly LocalGroup[],
    removed: readonly string[],
    spaceId: string = PERSONAL_SPACE,
  ): Promise<void> {
    return this.run(() => {
      const space = this.space(spaceId);
      const here = new Map([...this.sharedIds(space)].map(([id, shared]) => [shared, id]));
      const groups = given.map((group) => ({
        ...group,
        lists: group.lists.map((id) => here.get(id) ?? id),
      }));
      const before = this.arranged(space);
      const known = new Set(
        before.flatMap((item) => (item.kind === 'group' ? item.lists : [item.id])),
      );
      let items = before.flatMap((item): SidebarItem[] =>
        item.kind === 'group' && removed.includes(item.id)
          ? item.lists.map((id) => ({ kind: 'list', id }))
          : [item],
      );
      for (const { id, name, lists } of groups) {
        const own = items.find((item) => item.kind === 'group' && item.id === id);
        items = own
          ? items.map((item) => (item === own ? { ...item, name } : item))
          : [...items, { kind: 'group', id, name, lists: [] }];
        for (const list of own?.kind === 'group' ? own.lists : [])
          if (!lists.includes(list)) {
            const at = items.findIndex((item) => item.id === id);
            items = placeItem(items, list, { group: null, index: at + 1 });
          }
        lists
          .filter((list) => known.has(list))
          .forEach((list, index) => {
            items = placeItem(items, list, { group: id, index });
          });
      }
      if (JSON.stringify(items) !== JSON.stringify(before)) space.sidebar.setItems(items);
      return Promise.resolve();
    }, 'sync');
  }

  syncTimes(listId: string): ReadonlyMap<string, TaskTimes> {
    const list = this.known(listId);
    const keys = list ? [...allTasks(list.file.document)].map(({ task }) => task.key) : [];
    return new Map(
      keys.flatMap((key) => {
        const times = this.personal.meta.times(key);
        return times ? [[key, times] as const] : [];
      }),
    );
  }

  adoptTimes(times: ReadonlyMap<string, TaskTimes>): Promise<void> {
    return this.run(() => {
      for (const [id, time] of times) this.personal.meta.adopt(id, time);
      return Promise.resolve();
    }, 'sync');
  }

  /** Incoming tasks given new IDs: Today's order follows them (the pin is in the line). */
  syncRenamed(renamed: ReadonlyMap<string, string>): Promise<void> {
    return this.run(() => {
      this.today.setOrder(this.today.order.map((id) => renamed.get(id) ?? id));
      return Promise.resolve();
    }, 'sync');
  }

  // ── A space's sync (SPACE-02): what `spaces/phone-space.ts` needs; its changes are others' ──

  /** Whether an ID is any list's or task's here, the Trash's too (D-29). */
  taken(id: string): boolean {
    return this.isTaken(id);
  }

  /** A space's list by its file's name, as Windows tells names apart: others' devices do. */
  private named(space: Space, name: string): Loaded | undefined {
    const [key] = windowsKeys(name);
    return this.inSpace(space).find((list) => windowsKeys(list.name)[0] === key);
  }

  /** A space's list's ID by its file's name; null when there is none. */
  spaceList(spaceId: string, name: string): string | null {
    const list = this.named(this.space(spaceId), name);
    return list ? this.idOf(list) : null;
  }

  /** Its files as they are now: null for one that can't be read. */
  async spaceTexts(spaceId: string): Promise<ReadonlyMap<string, string | null>> {
    const texts = await Promise.all(
      this.inSpace(this.space(spaceId)).map(
        async ({ name, file }) => [name, await readText(this.files, file.path)] as const,
      ),
    );
    return new Map(texts);
  }

  /** A merged list, only over what the round read (`expected`). False: it changed here since. */
  spaceWrite(spaceId: string, name: string, text: string, expected: string): Promise<boolean> {
    return this.run(async () => {
      const list = this.named(this.space(spaceId), name);
      if (!list || (await readText(this.files, list.file.path)) !== expected) return false;
      await this.files.write(list.file.path, text);
      if (this.undoText === list.file) this.lastUndo = null;
      await list.file.reload(this.files);
      list.edited = Date.now();
      return true;
    }, 'sync');
  }

  /** A new list from the space; false when its name is taken. */
  spaceCreate(spaceId: string, name: string, text: string): Promise<boolean> {
    return this.run(async () => {
      const space = this.space(spaceId);
      const path = space.path(`${name}.md`);
      if (this.named(space, name) || (await this.files.read(path)).kind !== 'missing') return false;
      await this.files.write(path, text);
      const file = await ListFile.open(this.files, path);
      this.lists.push({ space, name, file, edited: Date.now() });
      return true;
    }, 'sync');
  }

  /** Renamed by another member; only while it is as the round read it. */
  spaceRename(
    spaceId: string,
    from: string,
    to: string,
    expected: string,
  ): Promise<'done' | 'changed' | 'taken'> {
    return this.run(async () => {
      const space = this.space(spaceId);
      const list = this.named(space, from);
      if (!list || (await readText(this.files, list.file.path)) !== expected) return 'changed';
      const other = this.named(space, to);
      if (other && other !== list) return 'taken';
      await this.moveFile(list, to);
      return 'done';
    }, 'sync');
  }

  /** Deleted by another member: into the space's Trash. False: it changed here since. */
  spaceTrash(spaceId: string, name: string, expected: string, now: Date): Promise<boolean> {
    return this.run(async () => {
      const list = this.named(this.space(spaceId), name);
      if (!list) return true;
      if ((await readText(this.files, list.file.path)) !== expected) return false;
      if (this.undoText === list.file) this.lastUndo = null;
      await this.trashFile(list, now);
      return true;
    }, 'sync');
  }

  spaceTrashTask(spaceId: string, name: string, block: string, now: Date): Promise<void> {
    return this.run(
      () => this.trashBlock(this.named(this.space(spaceId), name), block, now),
      'sync',
    );
  }

  /** Who made and changed its lists and tasks, and when (D-190 Q12). */
  spaceItems(spaceId: string): ReadonlyMap<string, SpaceItem> {
    const space = this.space(spaceId);
    const out = new Map<string, SpaceItem>();
    for (const list of this.inSpace(space)) {
      const listId = this.sharedId(list);
      const tasks = new Map(
        [...allTasks(list.file.document)].flatMap(({ task }) => {
          const times = space.meta.times(task.key);
          return times ? [[task.key, times] as const] : [];
        }),
      );
      const own = space.meta.times(listId);
      if (own || tasks.size > 0) out.set(listId, { ...own, tasks });
    }
    return out;
  }

  adoptSpaceItems(spaceId: string, items: ReadonlyMap<string, SpaceItem>): Promise<void> {
    return this.run(() => {
      const { meta } = this.space(spaceId);
      for (const [listId, { tasks, ...own }] of items) {
        meta.adopt(listId, own);
        for (const [id, times] of tasks) meta.adopt(id, times);
      }
      return Promise.resolve();
    }, 'sync');
  }

  /** Its `space.json` as it is; null when it can't be read. */
  async spaceFile(spaceId: string): Promise<string | null> {
    return readText(this.space(spaceId).files, SPACE_FILE);
  }

  /** Its `space.json` as the space has it now: its name may be another. */
  writeSpaceFile(spaceId: string, file: SpaceFile): Promise<void> {
    return this.run(async () => {
      const space = this.space(spaceId);
      if (file.id !== space.id) throw new Error('another space');
      await space.files.write(SPACE_FILE, writeSpaceFile(file));
      space.name = file.name;
    }, 'sync');
  }

  /** A space from another device, empty until its first round (SPACE-11). */
  addSpace(file: SpaceFile): Promise<void> {
    return this.run(async () => {
      if (this.all.some(({ id }) => id === file.id)) return;
      const there = new Set(
        (await this.files.list(SPACES)).flatMap(({ name }) => windowsKeys(name)),
      );
      const base = isValidListName(file.name) ? file.name : 'Space';
      let name = base;
      for (let count = 2; windowsKeys(name).some((key) => there.has(key)); count++)
        name = `${base} ${count}`;
      const space = new Space(this.files, file.id, file.name, `${SPACES}/${name}`);
      await space.files.write(SPACE_FILE, writeSpaceFile(file));
      const [own, ...others] = [...this.all, space];
      this.all = [...(own ? [own] : []), ...others.sort((a, b) => a.name.localeCompare(b.name))];
    }, 'sync');
  }

  /**
   * SPACE-08, D-227: a space goes from this phone, one that no longer syncs. Its lists and notes come
   * into your own (`keep`), or go to your Trash for 30 days: a phone's folders can't be opened, so
   * nothing may be left where only Flint could find it. What was in the space's Trash goes along.
   * Everything is copied or moved first; only then does its folder go, its `space.json` before all
   * else, so that no stop on the way leaves a space that has lost lists. Not undoable.
   */
  removeSpace(id: string, keep: boolean, now: Date): Promise<void> {
    return this.run(async () => {
      const space = this.space(id);
      if (space.own) throw new Error('Personal stays');
      const unread = await this.unreadable(space);
      if (unread !== null)
        throw new NameProblem(`${unread} can’t be read now, so nothing was changed`);
      this.leaving.add(id);
      const order = this.arranged(space).flatMap((item) =>
        item.kind === 'group' ? item.lists : [item.id],
      );
      const lists = [...this.inSpace(space)].sort(
        (a, b) => order.indexOf(this.idOf(a)) - order.indexOf(this.idOf(b)),
      );
      if (keep) for (const list of lists) await this.takeHome(list, now);
      else
        for (const list of lists) {
          // As it is on the phone, not as it was read once.
          const read = await this.files.read(list.file.path);
          if (read.kind !== 'text') throw new NameProblem(`${list.name} can’t be read now`);
          await this.intoOwnTrash(space, list.name, read.text, now);
        }
      for (const { file, at } of await this.trashFiles(space)) {
        const text = await readText(space.files, `${TRASH}/${file}`);
        const name = TRASH_NAME.exec(file)?.[7];
        if (text !== null && name !== undefined) await this.intoOwnTrash(space, name, text, at);
      }
      await space.files.remove(SPACE_FILE);
      this.lastUndo = null;
      this.all = this.all.filter((each) => each !== space);
      this.lists = this.lists.filter((list) => list.space !== space);
      // (What is left is no space any more, whatever stops this.)
      await this.clear(space.files, '').catch(() => undefined);
    }).finally(() => void this.leaving.delete(id));
  }

  /**
   * SPACE-08 (D-228): a space that no longer syncs becomes one of your own, only on this phone: the
   * same folder under a new ID, so that nothing it was shared as ever reaches it again. The new ID.
   */
  renewSpace(id: string): Promise<string> {
    return this.run(async () => {
      const space = this.space(id);
      if (space.own) throw new Error('Personal stays');
      const next = `s-${generateId(() => false)}${generateId(() => false)}`;
      await space.files.write(
        SPACE_FILE,
        writeSpaceFile({ id: next, name: space.name, extra: {} }),
      );
      space.id = next;
      this.lastUndo = null;
      return next;
    });
  }

  /** Spaces that are going from this phone: no round may read them any more. */
  readonly leaving = new Set<string>();

  /** Something in the space that would be lost, as it can't be read; null: nothing. */
  private async unreadable(space: Space): Promise<string | null> {
    const unread = await this.unreadIn(space.id);
    if (unread !== null) return unread;
    for (const { name, file } of this.inSpace(space))
      if ((await this.files.read(file.path)).kind !== 'text') return name;
    for (const { file } of await this.trashFiles(space))
      if ((await readText(space.files, `${TRASH}/${file}`)) === null)
        return `${TRASH_NAME.exec(file)?.[7] ?? file}, in its Trash,`;
    return null;
  }

  /** One of its lists into your own, under a name that is free there, with IDs of its own if need be. */
  private async takeHome(list: Loaded, now: Date): Promise<void> {
    const taken = (name: string): boolean => this.nameProblem(name) !== null;
    let name = list.name;
    for (let count = 2; taken(name) && count < 1000; count++) {
      const end = ` ${count}`;
      name = `${list.name.slice(0, 200 - end.length).trimEnd()}${end}`;
    }
    const known = this.holds(PERSONAL_SPACE, this.sharedId(list));
    await this.intoSpace(list, this.personal, now, { name, fresh: () => Promise.resolve(known) });
  }

  /** A text of a space into your own Trash, with its pictures. */
  private async intoOwnTrash(space: Space, name: string, text: string, at: Date): Promise<void> {
    let kept = text;
    for (const [old, other] of await this.carry(text, space, this.personal, [], true, true))
      for (const form of new Set([old, encodeURIComponent(old), encodeURI(old)]))
        kept = kept.replaceAll(`attachments/${form}`, () => `attachments/${other}`);
    for (let second = 0; ; second++) {
      const file = `${TRASH}/${stamp(new Date(at.getTime() + second * 1000))}-${name}.md`;
      const there = await this.files.read(file);
      // (Put there by a try before that was stopped.)
      if (there.kind === 'text' && there.text === kept) return;
      if (there.kind !== 'missing') continue;
      await this.files.write(file, kept);
      this.personal.trashCount++;
      this.remember(kept);
      return;
    }
  }

  private async clear(files: FlintFiles, folder: string): Promise<void> {
    for (const { name, directory } of await files.list(folder)) {
      const path = folder === '' ? name : `${folder}/${name}`;
      if (directory) await this.clear(files, path);
      else await files.remove(path);
    }
  }

  /** A list in a space's folder that isn't loaded here; null: all are. Fails when it can't be read. */
  async unreadIn(spaceId: string): Promise<string | null> {
    const space = this.space(spaceId);
    const entries = await this.entriesOf(space);
    const here = new Set(this.inSpace(space).map(({ name }) => `${name}.md`.toLowerCase()));
    const unread = entries.find(
      ({ name, directory }) =>
        !directory && name.toLowerCase().endsWith('.md') && !here.has(name.toLowerCase()),
    );
    return unread?.name ?? null;
  }

  spaceAttachments(spaceId: string): FlintFiles {
    return this.space(spaceId).files;
  }

  /** Why a space's pictures and files may still be on their way; null: they aren't (D-224 Q3). */
  filesLate: (spaceId: string) => string | null = () => null;

  /**
   * SPACE-07: the pictures and files a text links go along into another space, as copies: other
   * lists may use the originals. `copied` gets the names of those made. One that isn't here yet stops
   * it: it would never come. With `rename`, one whose name another file has there goes under a new
   * name (the answer: old to new); else the one that is there is meant.
   */
  private async carry(
    text: string,
    from: Space,
    to: Space,
    copied: string[] = [],
    rename = false,
    /** One that isn't here yet is left out: the text goes where it can never come. */
    without = false,
  ): Promise<ReadonlyMap<string, string>> {
    const renamed = new Map<string, string>();
    if (from === to) return renamed;
    for (const name of attachmentNames(text)) {
      const path = this.attachment(name);
      if (path === null) continue;
      const size = await from.files.size(path);
      if (size === null) {
        const late =
          !without && (await to.files.size(path)) === null ? this.filesLate(from.id) : null;
        if (late !== null) throw new NotYet(late);
        continue;
      }
      const there = await to.files.size(path);
      if (there !== null && !rename) continue;
      const content = await from.files.readBytes(path);
      if (!content) continue;
      let free = path;
      if (there !== null) {
        const other = there === size ? await to.files.readBytes(path) : null;
        if (other?.every((byte, index) => byte === content[index])) continue;
        const dot = name.lastIndexOf('.');
        const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
        const next = `${stem}-${generateId(() => false)}${end}`;
        free = `attachments/${next}`;
        renamed.set(name, encodeURIComponent(next));
        copied.push(next);
      } else copied.push(name);
      await to.files.writeBytes(free, content);
    }
    return renamed;
  }

  /** What was just added, `attachments/…`, where a list's own files are: the same links. */
  async filesFor(listId: string, links: readonly string[]): Promise<readonly string[]> {
    const list = this.lists.find((each) => this.idOf(each) === listId);
    const text = links.map((link) => `![](${link})`).join('\n');
    if (list) await this.carry(text, this.personal, list.space);
    return links;
  }

  /** An attachment's file: a plain name in `attachments/`, never a way out of it. */
  private attachment(name: string): string | null {
    return name === '' || /[\\/]/.test(name) || name.startsWith('.') ? null : `attachments/${name}`;
  }

  async readAttachment(name: string): Promise<Uint8Array | null> {
    const path = this.attachment(name);
    return path === null ? null : this.files.readBytes(path);
  }

  async attachmentSize(name: string): Promise<number | null> {
    const path = this.attachment(name);
    return path === null ? null : this.files.size(path);
  }

  async writeAttachment(name: string, content: Uint8Array): Promise<void> {
    const path = this.attachment(name);
    if (path !== null) await this.files.writeBytes(path, content);
  }

  // ── Trash (DATA-02, MOB-10) ──

  /** A trash file's IDs stay taken (D-29). */
  private remember(text: string): void {
    const document = parseDocument(text);
    if (document.frontmatter?.id) this.trashedIds.add(document.frontmatter.id);
    for (const { task } of allTasks(document)) this.trashedIds.add(task.key);
  }

  private async trashFiles(space: Space): Promise<{ readonly file: string; readonly at: Date }[]> {
    return (await space.files.list(TRASH)).flatMap(({ name, directory }) => {
      const at = directory ? null : trashedAt(name);
      return at ? [{ file: name, at }] : [];
    });
  }

  private async expireTrash(now: Date): Promise<void> {
    const oldest = now.getTime() - TRASH_DAYS * 86_400_000;
    for (const space of this.all) {
      space.trashCount = 0;
      for (const { file, at } of await this.trashFiles(space)) {
        if (at.getTime() < oldest) await space.files.remove(`${TRASH}/${file}`);
        else {
          space.trashCount++;
          this.remember((await readText(space.files, `${TRASH}/${file}`)) ?? '');
        }
      }
    }
  }

  async trash(): Promise<TrashItem[]> {
    const files = await Promise.all(
      this.all.map(async (space) =>
        (await this.trashFiles(space)).map((each) => ({ ...each, space })),
      ),
    );
    const items = await Promise.all(
      files.flat().map(async ({ file: name_, at, space }): Promise<TrashItem | null> => {
        const text = await readText(space.files, `${TRASH}/${name_}`);
        if (text === null) return null;
        const name = TRASH_NAME.exec(name_)?.[7] ?? name_;
        const file = space.own ? name_ : `${space.id}/${name_}`;
        const from_ = !space.own && { space: space.name };
        const deleted = deletedTask(text);
        if (!deleted) {
          const document = parseDocument(text);
          const list = documentMode(document) === 'tasks';
          return {
            file,
            kind: list ? 'list' : 'note',
            title: name,
            from: null,
            tasks: list ? document.blocks.filter(({ kind }) => kind === 'task').length : null,
            at: at.getTime(),
            ...from_,
          };
        }
        const { task, listId, listName } = deleted;
        const home = this.lists.find((list) => this.idOf(list) === listId);
        return {
          file,
          kind: 'task',
          title: taskLabel(titlePlain(task.line.title.trim()), getBody(task), 400),
          from: home ? this.nameOf(home) : listName,
          tasks: null,
          at: at.getTime(),
          ...from_,
        };
      }),
    );
    return items.flatMap((item) => item ?? []).sort((a, b) => b.at - a.at);
  }

  /** A task to the top of its list (Inbox if that is gone); a list or note under its own name. */
  restore(file: string, now: Date): Promise<Done | null> {
    return this.run(async () => {
      const { space, path } = this.trashed(file);
      const text = await readText(this.files, path);
      if (text === null) return null;
      const deleted = deletedTask(text);
      if (deleted) {
        const { task, listId } = deleted;
        const home = this.taskLists().find((list) => this.idOf(list) === listId);
        const list = home && home.file.readOnly === null ? home : this.find(INBOX);
        const op: Op = { type: 'insert', list: list.file.path, task, where: { at: 'top' } };
        const done = await this.change(list, op, `Restored to ${this.nameOf(list)}`, task.key, now);
        await this.files.remove(path);
        space.trashCount--;
        const undo = this.lastUndo;
        this.lastUndo = async (later) => {
          await this.files.write(path, text);
          await undo?.(later);
          space.trashCount++;
        };
        return done;
      }
      const name = TRASH_NAME.exec(file.split('/').at(-1) ?? '')?.[7] ?? 'Restored';
      let free = name;
      for (let count = 1; this.nameProblem(free, undefined, space.id) !== null; count++)
        free = `${name} (restored${count > 1 ? ` ${count}` : ''})`;
      const back = space.path(`${free}.md`);
      // One with its ID is there again (it came back with the space): this one gets its own.
      const document = parseDocument(text);
      const id = document.frontmatter?.id;
      const doubled = typeof id === 'string' && this.holds(space.id, id);
      if (doubled) {
        const made = new Set<string>();
        const fresh = (): string => {
          const next = generateId((taken) => made.has(taken) || this.isTaken(taken));
          made.add(next);
          return next;
        };
        await this.files.write(back, duplicateDocument(document, fresh(), fresh));
        await this.files.remove(path);
      } else await this.files.rename(path, back);
      const list = {
        space,
        name: free,
        file: await ListFile.open(this.files, back),
        edited: now.getTime(),
      };
      this.lists.push(list);
      space.trashCount--;
      this.lastUndo = async () => {
        if (doubled) {
          await this.files.write(path, text);
          await this.files.remove(list.file.path);
        } else await this.files.rename(list.file.path, path);
        this.lists = this.lists.filter((each) => each !== list);
        space.trashCount++;
      };
      return { label: `Restored ${free}`, listId: this.idOf(list), key: null };
    });
  }

  /** Gone for good (Delete now, Empty Trash); not undoable. */
  deleteForever(files: readonly string[]): Promise<void> {
    return this.run(async () => {
      this.lastUndo = null;
      for (const file of files) await this.files.remove(this.trashed(file).path);
      for (const space of this.all) space.trashCount = (await this.trashFiles(space)).length;
    });
  }

  /** A Trash file, `<space>/<name>` or a name in your own; only a name Flint gives, directly in it. */
  private trashed(file: string): { readonly space: Space; readonly path: string } {
    const [name = '', id = PERSONAL_SPACE, ...more] = file.split('/').reverse();
    if (more.length > 0 || !TRASH_NAME.test(name) || name.includes('\\'))
      throw new Error('not in the Trash');
    const space = this.space(id);
    return { space, path: space.path(`${TRASH}/${name}`) };
  }
}

/** A deleted task's file says when and from where; a list's or note's is the file as it was. */
function deletedTask(
  text: string,
): { readonly task: TaskNode; readonly listId: string; readonly listName: string | null } | null {
  const head = HEADER.exec(text)?.[0] ?? '';
  if (!/^trashed:/m.test(head)) return null;
  const task = parseDocument(text).blocks.find((block): block is TaskNode => block.kind === 'task');
  if (!task) return null;
  let listName: string | null = null;
  try {
    const name: unknown = JSON.parse(/^listName:\s*(.+)$/m.exec(head)?.[1] ?? 'null');
    if (typeof name === 'string') listName = name;
  } catch {
    // Written by hand: the list's ID still says where it goes.
  }
  return { task, listId: /^list:\s*(\S+)\s*$/m.exec(head)?.[1] ?? '', listName };
}
