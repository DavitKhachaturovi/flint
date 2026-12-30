/**
 * The Google Drive sync engine (SYNC-01, D-161, docs/04 §7, docs/05 §5): one run compares this
 * PC's synced lists and notes, their merge bases and the Drive folder, merges what changed on
 * either side, writes the results to both, and carries attachments, groups, task times, linked
 * files and deletions. Local data is never lost: the worst case is both versions kept.
 */
import { atOnce } from './at-once.js';
import { conflictTime } from './conflict.js';
import {
  DriveError,
  metaOf,
  type BaseStore,
  type Drive,
  type LocalGroup,
  type LocalSide,
  type RemoteFile,
  type AgentFlag,
  type LockFlag,
  type TaskTimes,
} from './drive.js';
import { mergeLists, type ListVersions } from './merge.js';
import { madeFrom } from './diff.js';
import { oneCompat } from './one-compat.js';
import { taskIds, withoutTasks } from './tasks-of.js';
import type { Combine } from './text-merge.js';
import { JUST_MOVED, timed } from './state.js';
import { madeAtOnce, mergeJson, writtenOver, type SideBySide, type WriteMark } from './replaced.js';
import type { Landing, LinkedFile, SyncState, SyncedGroup, SyncedItem } from './state.js';
import { documentLines, isNewerFormat, parseDocument, type TaskNode } from '../format/document.js';
import { sha256 } from '../spaces/sha256.js';
import {
  LEFT_AFTER_MS,
  OPEN_AFTER_MS,
  readMoved,
  SYNC_VERSION,
  type CompatFile,
  type Moved,
  type SyncApp,
} from './compat.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

/**
 * `update` (SYNC-02, D-166): Drive's folder was raised to a sync version this code doesn't know;
 * nothing was read, merged or written.
 */
export type SyncStatus =
  | 'synced'
  | 'offline'
  | 'auth'
  | 'quota'
  | 'folder-gone'
  | 'error'
  | 'update'
  /** D-197: your lists are somewhere else now (`SyncReport.moved`): nothing was read or written. */
  | 'moved'
  /** D-197: another device is copying them here right now: nothing was read or written. */
  | 'filling';

/** A device's own entry is rewritten at most this often when nothing else about it changed. */
const SEEN_EVERY_MS = 60 * 60 * 1000;

/** A device that syncs with this Drive folder (Settings → Sync's devices, SYNC-02). */
export interface SyncDevice extends SyncApp {
  readonly device: string;
  /** The highest sync version it handles. */
  readonly sync: number;
  /** When it last synced, as recorded (at most an hour old for a device that syncs). */
  readonly seen: number;
}

/** Who raised Drive's folder to its sync version, when known. */
export interface SyncRaise extends SyncApp {
  readonly device: string;
}

export interface RemoteName {
  readonly listId: string;
  readonly name: string;
}

export interface RemoteOnlyItem {
  readonly listId: string;
  readonly name: string;
  /** The synced group it is in, if any. */
  readonly group: string | null;
}

export interface SyncReport {
  readonly status: SyncStatus;
  /** Lists and notes written here, and to Drive. */
  readonly downloaded: readonly string[];
  readonly uploaded: readonly string[];
  /** Conflict callouts added this run, per list. */
  readonly conflicts: ReadonlyMap<string, number>;
  /** Attachments that didn't fit in Drive (name and size). */
  readonly didNotFit: readonly { readonly name: string; readonly size: number }[];
  /** Attachments held back, as `EngineOptions.attachments` said no: to come here and to go up. */
  readonly heldBack?: readonly { readonly name: string; readonly size: number }[];
  /** Lists and notes whose text waits until Drive has room again (D-199). */
  readonly waiting: readonly RemoteName[];
  /** What Drive has that this PC doesn't sync (for Choose…). */
  readonly remoteOnly: readonly RemoteOnlyItem[];
  readonly remoteGroups: readonly SyncedGroup[];
  /** Something changed in Drive while this run wrote: run again soon. */
  readonly again: boolean;
  /** D-181: why it runs again (a note being typed in, a file Drive changed meanwhile), for the log. */
  readonly againWhy: readonly string[];
  /** SYNC-02: the devices recorded in Drive's folder, this one included. */
  readonly devices: readonly SyncDevice[];
  /** SYNC-02, status `update`: Drive's sync version and who raised it, when known. */
  readonly driveSync?: number;
  readonly raisedBy?: SyncRaise | null;
  /** Status `moved` (D-197): where your lists are now. Status `filling`: the device copying them. */
  readonly moved?: Moved;
  readonly filling?: string;
  /**
   * SYNC-02: synced lists and notes written by a newer Flint (04 §3) that changed on both sides:
   * never merged; left as they are on both sides until this PC's Flint is updated.
   */
  readonly newer: readonly string[];
  readonly message?: string;
}

interface GroupsFile {
  flint: 1;
  groups: SyncedGroup[];
}
interface ItemsFile {
  flint: 1;
  items: Record<string, { tasks?: Record<string, TaskTimes>; linked?: Record<string, LinkedFile> }>;
  /** AGENT-06 (D-185): Hidden from agents for synced lists, notes and groups; the later change wins. */
  agents?: Record<string, AgentFlag>;
  /** NOTE-11 (D-216): the locked notes, by ID; the later change wins. */
  locks?: Record<string, LockFlag>;
  /**
   * AGENT-06 (D-204): lists on their way into a hidden group, until `groups.json` names them: the
   * group's ID and the device they come from, by list ID.
   */
  hiddenWith?: Record<
    string,
    { readonly group: string; readonly device: string; readonly moved?: true }
  >;
}
interface RemovedFile {
  flint: 1;
  /** `file`: the deleted file's ID in Drive, whose last text can still be read (from its trash). */
  removed: Record<
    string,
    {
      how: 'deleted' | 'unsynced';
      at: number;
      device: string;
      file?: string;
      /**
       * D-224 Q5, with `unsynced`: it went into this space, and `was` is SHA-256 of its last text here.
       * An older Flint reads only `unsynced`, and keeps its copy.
       */
      to?: string;
      was?: string;
      /** Its ID there, when that is another. */
      as?: string;
    }
  >;
}
/** Task-time fields this code knows; any other a newer Flint added is carried along (SYNC-02). */
const TASK_TIME_KEYS = new Set(['c', 't', 'cb', 'tb']);

function unknownFields(value: object | undefined, known: ReadonlySet<string>): object {
  if (!value) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key)));
}

function compatDevices(compat: CompatFile): SyncDevice[] {
  const out: SyncDevice[] = [];
  for (const [device, entry] of Object.entries(compat.devices)) {
    if (!entry || typeof entry !== 'object') continue;
    const seen = Date.parse(String(entry.seen));
    out.push({
      device,
      name: typeof entry.app === 'string' ? entry.app : 'Flint',
      version: typeof entry.version === 'string' ? entry.version : '',
      sync: typeof entry.sync === 'number' && Number.isFinite(entry.sync) ? entry.sync : 1,
      seen: Number.isNaN(seen) ? 0 : seen,
    });
  }
  return out;
}

/** Runs right after one another to merge back what a write replaced (each takes one version). */
const REPAIR_RUNS = 4;

/** How often a write is looked for among the versions, and a waiting version asked for. */
const LOOK_TRIES = 5;

/** Runs a deleted list waits for Drive's version list to say what this PC's last write replaced. */
const HOLD_RUNS = 20;

/** What a look counts while Drive's list is behind the file (it lacks the version it holds). */
const BEHIND_TRY = 0.05;

/** Unchecked writes kept per file. */
const WRITES_MAX = 8;

/** Drive has no such file or version (any more); any other refusal may pass. */
const isGone = (error: DriveError): boolean =>
  error.problem === 'other' && /\b404\b/.test(error.message);

/** D-199: files read, and new ones made, side by side. */
const READS_AT_ONCE = 8;
const WRITES_AT_ONCE = 4;
/** An attachment above this goes up or comes down alone (it is in memory as a whole). */
const LARGE_FILE = 5 * 1024 * 1024;

const isFull = (error: unknown): boolean =>
  error instanceof DriveError && error.problem === 'quota';

/** How long a file may be missing with nothing saying why before its list stops syncing. */
const MISSING_FOR_MS = 60_000;

const KEEP_REMOVED_MS = 90 * 24 * 60 * 60 * 1000;
const encoder = { encode: encodeUtf8 };
const decoder = { decode: decodeUtf8 };

/** This PC's own write among a file's versions. */
interface OwnVersion {
  readonly revision: string;
  readonly modifiedTime: number;
  /** Null when it needn't be read (the plain case). */
  readonly content: Uint8Array | null;
  /** The run that wrote it stopped before it was looked for: this is the first look. */
  readonly first: boolean;
}

export interface EngineOptions {
  readonly drive: Drive;
  readonly local: LocalSide;
  readonly bases: BaseStore;
  readonly state: SyncState;
  /** The Drive folder's name for a new folder: `Flint`, or `Flint (development)`. */
  readonly folderName: string;
  /** SYNC-02: this app, for the device list (`Flint 1.9.0`). */
  readonly app?: SyncApp;
  /**
   * Whether pictures and files may go now (D-224 Q3: a phone on mobile data waits for Wi-Fi). What is
   * held back is looked at again on every later run. Always, unless said.
   */
  readonly attachments?: () => boolean;
  /** How much of the attachments that come here has come, 0 to 1; null: none are being loaded. */
  readonly onShare?: (share: number | null) => void;
  /** Saves the state now (before a write, so a PC that stops finishes its check next time). */
  readonly save?: () => Promise<void>;
  readonly random?: () => number;
}

// The end of the link is optional here and asked for in `linkTargets`: where one start finds no end,
// no later start in the same run of characters can, so the run is read once (not once per start).
const ATTACHMENT_LINK = /\]\(<?(?:\.\/)?attachments\/([^)\s>]+)(>?\))?/g;
const LINKED_FILE = /\]\(<?(file:\/\/\/[^)\s>]+)(>?\))?/g;

function linkTargets(text: string, link: RegExp): string[] {
  return [...text.matchAll(link)]
    .filter((match) => match[2] !== undefined)
    .map((match) => match[1] ?? '');
}

/** Attachment names a text links to (relative `attachments/…` links). */
export function attachmentNames(text: string): string[] {
  const names = new Set<string>();
  for (const target of linkTargets(text, ATTACHMENT_LINK)) {
    try {
      names.add(decodeURIComponent(target));
    } catch {
      names.add(target);
    }
  }
  return [...names].filter((name) => name !== '' && !name.includes('/') && !name.includes('\\'));
}

/** `file:///` targets a text links to (linked large files, MEDIA-03). */
export function linkedTargets(text: string): string[] {
  return [...new Set(linkTargets(text, LINKED_FILE))];
}

/** A list's file in Drive's trash, as this PC last knew it. */
const inTrash = (listId: string, { fileId, revision, name }: SyncedItem): RemoteFile => ({
  id: fileId,
  name,
  kind: 'list',
  flintId: listId,
  revision,
  size: 0,
  modifiedTime: 0,
  device: null,
});

function json<T>(bytes: Uint8Array | null, fallback: T): T {
  if (bytes === null) return fallback;
  try {
    return JSON.parse(decoder.decode(bytes)) as T;
  } catch {
    return fallback;
  }
}

function blockText(node: TaskNode): string {
  return documentLines({
    bom: false,
    finalNewline: true,
    eol: '\n',
    indentUnit: '    ',
    frontmatter: null,
    blocks: [node],
  })
    .map((line) => line.text)
    .join('\n');
}

/** The ID a list's or note's text says it has; null when it says none. */
export function listIdOf(content: Uint8Array): string | null {
  return parseDocument(decoder.decode(content)).frontmatter?.id ?? null;
}

/** A merge base as noted: told apart, not kept twice. */
const baseMark = (base: string | null): string | null =>
  base === null ? null : sha256(encodeUtf8(base));

export function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

/** The same, in whatever order: that of a group's lists is each PC's own (D-161 Q3, D-202). */
function sameLists(a: readonly string[], b: readonly string[]): boolean {
  const all = new Set(a);
  // (One there twice isn't the same as once.)
  return (
    a.length === b.length && all.size === new Set(b).size && b.every((entry) => all.has(entry))
  );
}

/**
 * Whether a list's file is the one this PC last synced, as it was then. Another file may have a
 * version of the same name, as Google names it by its content (D-202).
 */
const sameVersion = (
  item: Pick<SyncedItem, 'fileId' | 'revision'>,
  file: Pick<RemoteFile, 'id' | 'revision'>,
): boolean => item.fileId === file.id && item.revision === file.revision;

/** A list to be written here, when it is no longer known whether it was. */
function unknown(each: Landing): Landing {
  const out: { written?: boolean } & Landing = { ...each };
  delete out.written;
  return out;
}

/** Three-way merge of group membership: what either side added, minus what either removed. */
export function mergeMembers(
  base: readonly string[],
  mine: readonly string[],
  theirs: readonly string[],
): string[] {
  const inBase = new Set(base);
  const inMine = new Set(mine);
  const inTheirs = new Set(theirs);
  const result: string[] = [];
  for (const id of [...mine, ...theirs]) {
    if (result.includes(id)) continue;
    const keep = inBase.has(id) ? inMine.has(id) && inTheirs.has(id) : true;
    if (keep) result.push(id);
  }
  return result;
}

export class SyncEngine {
  private readonly drive: Drive;
  private readonly local: LocalSide;
  private readonly bases: BaseStore;
  readonly state: SyncState;
  private readonly folderName: string;
  private readonly app: SyncApp;
  private readonly random: (() => number) | undefined;
  private readonly save: () => Promise<void>;
  /** The bookkeeping files as last read or written, by revision: an idle run reads none. */
  private readonly metaCache = new Map<string, { id: string; revision: string; text: string }>();

  private readonly attachmentsNow: () => boolean;
  private readonly onShare: ((share: number | null) => void) | undefined;

  constructor(options: EngineOptions) {
    this.drive = timed(options.drive, options.state, () => options.local.now());
    this.local = options.local;
    this.bases = options.bases;
    this.state = options.state;
    this.folderName = options.folderName;
    this.app = options.app ?? { name: 'Flint', version: '' };
    this.random = options.random;
    this.save = options.save ?? (() => Promise.resolve());
    this.attachmentsNow = options.attachments ?? (() => true);
    this.onShare = options.onShare;
  }

  /**
   * D-199: whether a file the change feed names holds just what this PC last synced: its own write,
   * told back to it. `folder`: where it is, when known (a list taken out of the folder isn't).
   */
  knows(id: string, name: string, revision: string, folder: string | null): boolean {
    const { state } = this;
    if (revision === '') return false;
    const list = Object.values(state.items).find((item) => item.fileId === id);
    if (list)
      return (
        list.revision === revision &&
        `${list.name}.md` === name &&
        (folder === null || folder === state.folderId)
      );
    const attachment = state.attachments[name];
    if (attachment?.fileId === id) return attachment.revision === revision;
    const meta = this.metaCache.get(name);
    return meta?.id === id && meta.revision === revision;
  }

  /** Waiting versions this PC can't merge now (refused by Drive, or a newer Flint's): how often. */
  private readonly refused = new Map<string, number>();

  /** Lists whose file is gone with no record of a delete, and since when (this PC's clock). */
  private readonly missing = new Map<string, number>();

  /** Lists this run can't tell whether an earlier write of this PC is in Drive's file. */
  private readonly unsure = new Set<string>();

  /** Deleted lists whose versions Drive refuses to give: nothing says others are at them now. */
  private readonly withheld = new Set<string>();

  /**
   * D-197: opens a place whose filling was left half-way, when nothing else will. Before its mark
   * (or by this device itself, that no longer moves anything): what was copied is of no use, and
   * goes. Long after it: the copies are your lists, and stay.
   */
  private async opened(
    compatFile: RemoteFile | undefined,
    { id, at, device, marked, was, rescue = [] }: NonNullable<CompatFile['filling']>,
    now: number,
  ): Promise<boolean> {
    if (!compatFile) return false;
    const { state } = this;
    const mine = device === this.local.device && state.moving === null;
    // By this device's clock alone: how long it has seen the claim as it is. Another's may be wrong.
    const claim = `${id} ${at}`;
    if (state.waiting?.claim !== claim || state.waiting.since > now)
      state.waiting = { claim, since: now };
    const age = now - state.waiting.since;
    if (marked ? age <= OPEN_AFTER_MS : !mine && age <= LEFT_AFTER_MS) return false;
    let file = compatFile;
    const write = async (value: CompatFile): Promise<void> => {
      file = await this.drive.update(file, encoder.encode(JSON.stringify(value, null, 2)), {
        device: this.local.device,
        expect: file.revision,
      });
    };
    if (!marked) {
      // Claimed by this device first: the one that was copying may wake up in the middle of this.
      const own = {
        id: `cleared-${id}`,
        device: this.local.device,
        at: now - state.ahead,
        was: was ?? null,
        rescue,
        marked: false,
      };
      await write({ flint: 1, sync: SYNC_VERSION, devices: {}, filling: own });
      const files = await this.drive.list(state.folderId ?? '');
      const there = files.find((each) => each.id === file.id);
      const holds = json<Partial<CompatFile> | null>(
        there ? await this.drive.read(there) : null,
        null,
      );
      if (!there || holds?.filling?.id !== own.id) return false;
      file = there;
      for (const each of files)
        if (each.id !== file.id && !rescue.includes(each.id)) await this.drive.trash(each);
    }
    // A place your lists had left before: they still are where they went, and it says so again.
    const open: CompatFile =
      !marked && was
        ? { flint: 1, sync: SYNC_VERSION, devices: {}, moved: was }
        : { flint: 1, sync: 1, devices: {} };
    await write(open);
    state.waiting = null;
    return true;
  }

  /**
   * D-197, before this device follows a move: what its last writes at the old place replaced is
   * brought into its lists here, reading only. False: a list couldn't be written now, or Drive
   * refused; asked again later.
   */
  async gather(): Promise<boolean> {
    const { drive, local, state } = this;
    if (!(await this.land([], () => undefined, 'callout'))) return false;
    const keys = new Set([...Object.keys(state.writes), ...Object.keys(state.replaced)]);
    if (state.folderId === null || keys.size === 0) return true;
    let files: RemoteFile[];
    try {
      files = await drive.list(state.folderId);
    } catch (error) {
      // Deleted since: nothing tells any more what was replaced there.
      if (error instanceof DriveError && error.problem === 'folder-gone') return true;
      throw error;
    }
    for (const id of keys) {
      const file = files.find((each) => each.kind === 'list' && each.flintId === id);
      if (!file || !state.items[id]) continue;
      if (local.busy?.(id)) return false;
      const own = await this.settle(id, file);
      // As a run does: what is here was made from that write, though Flint closed before it said so.
      const item = state.items[id];
      if (own?.content && own.first && item.fileId === file.id) {
        await this.bases.set(id, decoder.decode(own.content));
        state.items[id] = { ...item, revision: own.revision };
        await this.save();
      }
      // Not known yet what it replaced (the version list lags): looked for again, a few times.
      if (state.writes[id]) {
        await this.save();
        return false;
      }
      const mine = await local.read(id);
      if (!state.replaced[id] || mine === null) continue;
      const text = await this.withWaiting(id, file, local.now(), mine);
      if (text !== mine) await local.write(id, text, state.items[id].localName);
      delete state.replaced[id];
      delete state.writes[id];
      await this.save();
    }
    return true;
  }

  /** How many runs a deleted list has waited. */
  private readonly held = new Map<string, number>();

  /** Whether it isn't known yet what this PC's last write to a deleted list replaced; not for good. */
  private holds(listId: string): boolean {
    if (!this.state.writes[listId] || !this.unsure.has(listId)) {
      this.held.delete(listId);
      return false;
    }
    const runs = (this.held.get(listId) ?? 0) + 1;
    this.held.set(listId, runs);
    return runs < HOLD_RUNS;
  }

  /** A file's content at the revision it was listed with; `changed` when it was written meanwhile. */
  private async readListed(file: RemoteFile): Promise<Uint8Array> {
    const content = await this.drive.read(file);
    if (this.drive.holds?.(file, content) === false)
      throw new DriveError('changed', `${file.flintId} was written while it was read`);
    return content;
  }

  /** Whether a waiting version is worth asking for in this session. */
  private readonly askable = (version: SideBySide): boolean =>
    (this.refused.get(version.id) ?? 0) < LOOK_TRIES;

  /** D-190 Q9: how many replaced versions wait to be merged back. */
  private waiting(): number {
    return Object.values(this.state.replaced).reduce(
      (sum, each) => sum + each.versions.filter(this.askable).length,
      0,
    );
  }

  /**
   * Writes a file over the revision this run knows, then checks that no other PC's write landed in
   * between and was replaced (D-190 Q9): such a version waits in the state to be merged back.
   */
  private async write(key: string, file: RemoteFile, content: Uint8Array): Promise<RemoteFile> {
    const mark: WriteMark = {
      fileId: file.id,
      from: file.revision,
      ...(file.version !== undefined && { over: file.version }),
      fromTime: file.modifiedTime,
      hash: sha256(content),
    };
    const before = (this.state.writes[key] ?? []).filter((each) => each.fileId === file.id);
    this.state.writes[key] = [...before, mark].slice(-WRITES_MAX);
    // Not saved (a full disk): only a stop right now would leave this write unchecked.
    await this.save().catch(() => undefined);
    let written: RemoteFile;
    try {
      written = await this.drive.update(file, content, {
        device: this.local.device,
        expect: file.revision,
      });
    } catch (error) {
      if (error instanceof DriveError && error.problem === 'changed') this.settled(key, mark);
      throw error;
    }
    const own = await this.settle(key, file, written);
    // Not listed yet: the answer may name another PC's version, so the next run reads the file again.
    return own
      ? { ...written, revision: own.revision, modifiedTime: own.modifiedTime }
      : { ...written, revision: '' };
  }

  /** A write needs no check any more. */
  private settled(key: string, mark: WriteMark): void {
    const left = (this.state.writes[key] ?? []).filter((each) => each !== mark);
    if (left.length > 0) this.state.writes[key] = left;
    else delete this.state.writes[key];
  }

  /**
   * The check after a write: finds this PC's own versions by their content and notes what they
   * replaced. Answers the newest one found; null when none is among the versions. One not found
   * stays to be looked for by the next runs (Drive's list may lag), `LOOK_TRIES` times.
   */
  private async settle(
    key: string,
    file: RemoteFile,
    written?: RemoteFile,
  ): Promise<OwnVersion | null> {
    const marks = (this.state.writes[key] ?? []).filter((each) => each.fileId === file.id);
    if (marks.length === 0) {
      delete this.state.writes[key];
      return null;
    }
    /** Drive's refusals (never the network's or the sign-in's) don't stop the run. */
    const ask = async <T>(call: () => Promise<T>): Promise<T | null> => {
      try {
        return await call();
      } catch (error) {
        if (error instanceof DriveError && error.problem === 'other') return null;
        throw error;
      }
    };
    const trashed = !written && file.version === undefined;
    const listed = await ask(async () => {
      try {
        return await this.drive.versions(file);
      } catch (error) {
        // Of a file in its trash Drive may give no versions at all (it doesn't say).
        if (trashed && error instanceof DriveError && error.problem === 'other') {
          if (isGone(error)) return 'none';
          this.withheld.add(key);
        }
        throw error;
      }
    });
    if (listed === 'none') {
      delete this.state.writes[key];
      return null;
    }
    const versions = listed ?? [];
    const last = versions.length - 1;
    const holds = (written ?? file).version;
    let behind =
      holds !== undefined && versions.length > 0 && !versions.some((each) => each.id === holds);
    if (trashed && last >= 0) {
      // A file in the trash: whether the list has what it holds is told by its content.
      const [now, newest] = [
        await ask(() => this.drive.read(file)),
        await ask(() => this.drive.readVersion(file, versions[last]?.id ?? '')),
      ];
      if (!now || !newest) this.unsure.add(key);
      else behind = sha256(now) !== sha256(newest);
    }
    if (!written && (!listed || behind)) this.unsure.add(key);
    const left: WriteMark[] = [];
    const replaced: SideBySide[] = [];
    let newest: OwnVersion | null = null;
    // The newest first: an older write landed, if at all, at or before the version the newer one
    // was made over. Looked for anywhere, a text typed again later would pass for it.
    let until = last;
    /** Where this PC's own writes found so far are. */
    const found = new Set<number>();
    for (const mark of [...marks].reverse()) {
      let own = -1;
      let content: Uint8Array | null = null;
      const over = writtenOver(versions, mark);
      if (!written && over < 0) this.unsure.add(key);
      // The last version, the one Drive named, right after the one written over: nothing between.
      const plain =
        written !== undefined &&
        !behind &&
        mark === marks.at(-1) &&
        versions[last]?.revision === written.revision &&
        versions[last - 1]?.revision === mark.from;
      if (plain) own = last;
      else {
        // While the list is behind, nothing is decided: another PC's version with the very same
        // content would pass for this one (looked for anyway once it stays behind for long).
        const wait = behind && (mark.tries ?? 0) < LOOK_TRIES - 1;
        for (let at = wait ? -1 : until; over >= 0 && at > over; at--) {
          const id = versions[at]?.id ?? '';
          content = await ask(() => this.drive.readVersion(file, id));
          if (!written && !content) this.unsure.add(key);
          if (!content || sha256(content) !== mark.hash) continue;
          own = at;
          break;
        }
      }
      const version = versions[own];
      if (!version) {
        // A later write of ours is listed and this one isn't: it never landed (a list that is behind
        // says nothing of that).
        // The first look after a run that stopped: the file itself may show that it landed, whatever
        // the list says. What it replaced is still looked for.
        if (!newest && !written && mark.tries === undefined) {
          const now = await ask(() => this.drive.read(file));
          if (now && sha256(now) === mark.hash)
            newest = {
              revision: file.revision,
              modifiedTime: file.modifiedTime,
              content: now,
              first: true,
            };
          if (newest) {
            left.unshift({ ...mark, tries: behind ? BEHIND_TRY : 1 });
            continue;
          }
        }
        const tries = (mark.tries ?? 0) + (behind ? BEHIND_TRY : 1);
        if ((!newest || behind) && tries < LOOK_TRIES) left.unshift({ ...mark, tries });
        continue;
      }
      replaced.unshift(
        ...madeAtOnce(versions, plain ? own - 1 : over, own, {
          late: mark.tries !== undefined,
          ours: found,
        }),
      );
      found.add(own);
      newest ??= {
        revision: version.revision,
        modifiedTime: version.modifiedTime,
        content,
        first: mark.tries === undefined,
      };
      until = plain ? own - 1 : over;
    }
    if (replaced.length > 0) {
      const before = this.state.replaced[key];
      const known = before?.fileId === file.id ? before.versions : [];
      this.state.replaced[key] = {
        fileId: file.id,
        versions: [
          ...known,
          ...replaced.filter((each) => !known.some((other) => other.id === each.id)),
        ],
      };
    }
    if (left.length > 0) this.state.writes[key] = left;
    else delete this.state.writes[key];
    return newest;
  }

  /**
   * The texts of a version made at the same moment: `gone` when Drive no longer has them, `later`
   * when it refuses them now.
   */
  private async textsOf(
    file: RemoteFile,
    version: SideBySide,
  ): Promise<{ had: string; start: string; theirs: string } | 'gone' | 'later'> {
    const read = async (id: string): Promise<string> =>
      decoder.decode(await this.drive.readVersion(file, id));
    try {
      const had = await read(version.had);
      const theirs = await read(version.id);
      // Without the older one, what it had is the best start there is.
      const start =
        version.start === version.had
          ? had
          : await read(version.start).catch((error: unknown) => {
              if (error instanceof DriveError && isGone(error)) return had;
              throw error;
            });
      this.refused.delete(version.id);
      return { had, start, theirs };
    } catch (error) {
      if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
      if (isGone(error)) return 'gone';
      this.refused.set(version.id, (this.refused.get(version.id) ?? 0) + 1);
      return 'later';
    }
  }

  /**
   * A list's text in Drive with every waiting version merged in, for a list this PC no longer has
   * or syncs, or that Drive has in its trash: what its write replaced isn't left out (D-190 Q9).
   */
  private async withWaiting(
    listId: string,
    file: RemoteFile,
    now: number,
    last?: string,
  ): Promise<string> {
    const drives = last ?? decoder.decode(await this.drive.read(file));
    let text = drives;
    // The one that landed on this PC's write first: it is what the file holds, the others go in it.
    const waiting = [...(this.state.replaced[listId]?.versions ?? [])];
    for (const version of waiting.sort((a, b) => Number(!a.landed) - Number(!b.landed))) {
      const read = await this.textsOf(file, version);
      if (typeof read === 'string') continue;
      const theirs = this.caughtUp(listId, read, now);
      if (version.landed) {
        if (read.theirs === drives) text = theirs;
        continue;
      }
      if ([text, theirs].some((each) => isNewerFormat(parseDocument(each)))) continue;
      // (Neither copy was made from the other: a task both got in that moment stays as both have it.)
      text = this.mergeOne({ listId, base: read.had, mine: text, theirs }, now) ?? text;
    }
    return text;
  }

  private mergeOne(version: ListVersions, now: number): string | undefined {
    return this.mergeAlone([version], now, 'agreed').get(version.listId);
  }

  /** A merge of copies that aren't what Drive's files hold now. */
  private mergeAlone(
    versions: readonly ListVersions[],
    now: number,
    combine: Combine,
  ): ReadonlyMap<string, string> {
    return mergeLists(versions, {
      mineDevice: this.local.device,
      theirsDevice: () => 'another PC',
      when: () => conflictTime(new Date(now)),
      touched: () => null,
      isTaken: () => false,
      combine,
      ...(this.random ? { random: this.random } : {}),
    }).texts;
  }

  /**
   * A version written without knowing what this PC had, as it would be had its writer seen it: what
   * it lacks then isn't taken for deleted (D-190 Q9). A text of a newer Flint stays as it is.
   */
  private caughtUp(
    listId: string,
    { had, start, theirs }: { had: string; start: string; theirs: string },
    now: number,
  ): string {
    if (had === start || had === theirs) return theirs;
    if ([had, start, theirs].some((text) => isNewerFormat(parseDocument(text)))) return theirs;
    return this.mergeOne({ listId, base: start, mine: had, theirs, known: had }, now) ?? theirs;
  }

  /**
   * After a stop: which of the lists noted in `state.landing` were written, by their exact texts.
   * Kept, so that it is still known when one of them is changed before all of it is finished. Every
   * run begins with it, as the first one does when Flint starts, before anything can be typed.
   * `late`: once aborted, what it finds counts for nothing (a list took too long to read).
   */
  async look(late?: { readonly aborted: boolean }): Promise<void> {
    const { local, state } = this;
    let more = false;
    const looked: Landing[] = [];
    for (const each of state.landing) {
      const now = !each.written && !each.back ? await local.read(each.listId) : null;
      const known = now !== null && each.before !== each.text;
      const written = known
        ? now === each.text
          ? true
          : now === each.before
            ? false
            : null
        : null;
      if (written !== null && written !== each.written) more = true;
      looked.push(written === null ? each : { ...each, written });
    }
    if (!more || late?.aborted) return;
    state.landing = looked;
    await this.save().catch(() => undefined);
  }

  /**
   * Writes the merged lists of `state.landing` here, all of them, and only then makes the copies of
   * Drive they were merged from their bases: a task moved between two lists is in both of them or in
   * neither. Nothing goes up before that. Whatever stops it, the next run starts here and finishes
   * it, by the exact texts noted, never by what a text looks like. False: not now (the run ends).
   * `combine`: how a list changed here meanwhile takes what was to be written: `arrival` in the run
   * that merged it (nothing of it is there yet), `callout` after a stop (some may be).
   */
  private async land(
    downloaded: string[],
    wait: (why: string) => void,
    combine: 'arrival' | 'callout',
  ): Promise<boolean> {
    const { local, bases, state } = this;
    if (state.landing.length === 0) return true;
    await this.look();
    const names = new Map((await local.items()).map((item) => [item.listId, item.name]));
    const texts = new Map<string, string | null>();
    const starts = new Map<string, string | null>();
    /** A base moved already: every list was written by then. */
    let moved = false;
    for (const { listId, name, theirs, base } of state.landing) {
      const was = await bases.get(listId);
      const same = baseMark(was) === base;
      if (!same) moved = true;
      if (state.folderId === null || (!same && was !== theirs)) {
        // Synced since (by an older Flint that didn't know of this), or another Drive folder.
        state.landing = [];
        return true;
      }
      const now = await local.read(listId);
      if (now === null && names.has(listId)) throw new Error(`${name} can't be read`);
      texts.set(listId, now);
      starts.set(listId, was);
    }
    if (state.landing.some(({ back }) => back)) {
      if (!moved) return this.goBack(wait);
      state.landing = [];
      return true;
    }
    /** What a list here was made from, if not from what was to be written. */
    const startOf = ({ listId, before }: Landing): string | null =>
      before ?? starts.get(listId) ?? null;
    const written = (each: Landing): boolean => {
      const now = texts.get(each.listId) ?? null;
      if (moved || each.written || now === each.text) return true;
      if (each.written === false) return false;
      // Nothing was here, and something is: written, or an old copy brought back.
      return now !== null && madeFrom(now, each.text, startOf(each) ?? '');
    };
    /** Neither what was here nor what was to be: changed here before it was written. */
    const changed = (each: Landing): boolean =>
      !written(each) && ![each.before, null].includes(texts.get(each.listId) ?? null);
    if (state.landing.some(changed)) {
      const newer = ({ listId, before, text }: Omit<Landing, 'base'>): boolean =>
        [before, text, texts.get(listId) ?? null].some(
          (each) => each !== null && isNewerFormat(parseDocument(each)),
        );
      const left = state.landing.find((each) => changed(each) && newer(each));
      if (left) {
        // SYNC-02: never merged here. No base moves, so nothing of it counts as known here.
        state.landing = [];
        wait(`${left.listId}: changed here meanwhile`);
        return false;
      }
      // What was to be written is merged into them as any change, all lists at once.
      const versions = state.landing
        .filter((each) => !newer(each))
        .map((each): ListVersions => {
          const { listId, before, text } = each;
          const now = texts.get(listId) ?? null;
          const mine = now === text || now === null ? before : now;
          const start = written(each) && now !== text ? text : startOf(each);
          return {
            listId,
            base: mine === null ? null : start,
            mine,
            theirs: text,
            // Nothing here comes from what was to be written in the run that merged it, nor surely
            // without anything it was made from (an old copy may be back): then both stay.
            known: combine === 'arrival' || startOf(each) === null ? null : text,
            synced: starts.get(listId) ?? null,
          };
        });
      // With them the others changed here: a task may have been moved to one of those since.
      const others: Landing[] = [];
      for (const [listId, name] of names) {
        if (texts.has(listId)) continue;
        const [now, was] = [await local.read(listId), await bases.get(listId)];
        if (now === null || now === was) continue;
        const other = { listId, name, before: now, text: now, theirs: null, item: null };
        if (newer(other)) continue;
        others.push({ ...other, base: baseMark(was) });
        versions.push({ listId, base: was, mine: now, theirs: was });
      }
      const merged = this.mergeAlone(versions, local.now(), combine);
      // One written already goes back to what it was before that, not to what is there now.
      const undone = this.undone(state.landing.filter(written), texts);
      state.landing = [
        ...state.landing.map((each): Landing => {
          const before = texts.get(each.listId) ?? null;
          // (One that left: still what it had, as a task may have come from there.)
          const undo = undone.get(each.listId) ?? before ?? each.undo ?? each.before;
          return {
            ...unknown(each),
            before,
            undo,
            had: [...new Set([...(each.had ?? []), ...taskIds(each.before)])],
            text: merged.get(each.listId) ?? each.text,
          };
        }),
        ...others
          .map((each) => ({ ...each, text: merged.get(each.listId) ?? each.text }))
          .filter(({ before, text }) => before !== text),
      ];
    }
    // From here on a stop can come right after a list was written: what was known of them is over.
    state.landing = state.landing.map((each) => (each.written === false ? unknown(each) : each));
    const over = state.landing.some(({ before, text }) => before !== null && before !== text);
    // Not saved (a full disk): only a stop while the lists are written would be guesswork.
    if (over) await this.save().catch(() => undefined);
    const toWrite = state.landing.filter((each) => each.before !== each.text && !written(each));
    // Gone from here since, and not to come back.
    const left = toWrite.some(
      ({ listId }) =>
        !names.has(listId) && (local.elsewhere?.(listId) || state.stopped.includes(listId)),
    );
    const lists = toWrite.map(({ listId, name, text }) => {
      return { listId, name, now: texts.get(listId) ?? null, wanted: text };
    });
    const done = (listId: string, name: string): void => {
      downloaded.push(listId);
      state.landing = state.landing.map((each) =>
        each.listId === listId ? { ...each, name, written: true } : each,
      );
    };
    if (!left && !(await this.writeInOrder(lists, wait, done))) return false;
    if (left) {
      // It may be back: no base moves, and the others are again as they were, as a task on its way
      // from one of them to that list is nowhere else. Noted first, and finished by the next run.
      for (const { listId } of state.landing) texts.set(listId, await local.read(listId));
      const undone = this.undone(state.landing, texts);
      state.landing = state.landing.flatMap((each): Landing[] => {
        const before = texts.get(each.listId) ?? null;
        // One that left is noted as well, written or not (a close hides which): what it had can’t go
        // back to it.
        const text =
          undone.get(each.listId) ?? (before === null ? (each.undo ?? each.before) : null);
        return text === null ? [] : [{ ...each, before, text, written: false, back: true }];
      });
      await this.save().catch(() => undefined);
      if (!(await this.goBack(wait))) return false;
      wait('a list left while it was to be written');
      return false;
    }
    for (const { listId, name, theirs, item } of state.landing)
      if (theirs !== null && item !== null) {
        await bases.set(listId, theirs);
        state.items[listId] = { ...item, localName: name };
      }
    state.landing = [];
    if (over) await this.save().catch(() => undefined);
    return true;
  }

  /**
   * Lists written for a merge as they would be without it, what was typed in them since kept: all at
   * once, as a task must not leave one list and miss the other.
   */
  private undone(
    lists: readonly Landing[],
    texts: ReadonlyMap<string, string | null>,
  ): ReadonlyMap<string, string> {
    const versions = lists.flatMap(({ listId, before, text, undo = before }): ListVersions[] => {
      const mine = texts.get(listId) ?? null;
      if (undo === null || mine === null || isNewerFormat(parseDocument(mine))) return [];
      return [{ listId, base: text, mine, theirs: undo }];
    });
    return this.mergeAlone(versions, this.local.now(), 'callout');
  }

  /** Writes what `state.landing` notes as the way back, and ends it. False: not now. */
  private async goBack(wait: (why: string) => void): Promise<boolean> {
    const { local, state } = this;
    const texts = new Map<string, string | null>();
    for (const { listId } of state.landing) texts.set(listId, await local.read(listId));
    const here = state.landing.flatMap((each) => {
      const now = texts.get(each.listId) ?? null;
      return now === null ? [] : [{ ...each, now }];
    });
    // Tasks whose own list left too, or that were here before and have no list to go back to: they
    // would be nowhere, and stay where they are now.
    const staying = new Set<string>();
    const had = new Set(state.landing.flatMap((each) => each.had ?? []));
    for (const { now, text } of here)
      for (const task of taskIds(now)) {
        const homes = state.landing.filter((each) => taskIds(each.text).has(task));
        if (taskIds(text).has(task) || (homes.length === 0 && !had.has(task))) continue;
        if (homes.every(({ listId }) => (texts.get(listId) ?? null) === null)) staying.add(task);
      }
    // They, and what was typed since it was noted, are kept.
    const kept = here.filter(
      ({ now, before, text }) =>
        now !== text && (now !== before || [...taskIds(now)].some((task) => staying.has(task))),
    );
    const merged = this.undone(
      kept.map((each) => ({
        ...each,
        text: withoutTasks(each.before ?? '', staying),
        undo: each.text,
      })),
      texts,
    );
    const going = here.map(({ listId, name, now, before, text }) => ({
      listId,
      name,
      now,
      wanted: merged.get(listId) ?? (now === before ? text : now),
    }));
    if (!(await this.writeInOrder(going, wait))) return false;
    state.landing = [];
    return true;
  }

  /**
   * Writes lists so that wherever it stops, a task that moves between them is in a list here, maybe
   * in two, never nowhere: one that gets a task before the one that loses it. That one waits when
   * the first can't be written; the others are written all the same. False: one is being typed in.
   */
  private async writeInOrder(
    lists: readonly { listId: string; name: string; now: string | null; wanted: string }[],
    wait: (why: string) => void,
    done: (listId: string, name: string) => void = () => undefined,
  ): Promise<boolean> {
    const { local } = this;
    const waiting = new Map(
      lists
        .filter(({ now, wanted }) => now !== wanted)
        .map((each) => [
          each.listId,
          { ...each, has: taskIds(each.now), gets: taskIds(each.wanted) },
        ]),
    );
    const failed = new Map<string, unknown>();
    /** Tasks this list loses to one that hasn't got them yet. */
    const early = (listId: string): Set<string> => {
      const list = waiting.get(listId);
      const others = [...waiting.values()];
      const awaited = (task: string): boolean =>
        others.some(({ has, gets }) => gets.has(task) && !has.has(task));
      return new Set(
        [...(list?.has ?? [])].filter((task) => !list?.gets.has(task) && awaited(task)),
      );
    };
    for (;;) {
      const free = [...waiting.values()].filter(({ listId }) => !failed.has(listId));
      const lacking = free.find(({ has, gets }) => [...gets].some((task) => !has.has(task)));
      const next =
        free.find(({ listId }) => early(listId).size === 0) ??
        (failed.size === 0 ? (lacking ?? free[0]) : undefined);
      if (!next) break;
      const { listId, name, now, wanted } = next;
      // Lists that swap tasks: the first has both for a moment.
      const both = early(listId);
      const swap =
        both.size > 0 && now !== null
          ? this.mergeAlone(
              [{ listId, base: withoutTasks(now, both), mine: now, theirs: wanted }],
              local.now(),
              'callout',
            ).get(listId)
          : undefined;
      const has = taskIds(swap ?? null);
      const text =
        swap !== undefined && swap !== now && [...next.gets, ...both].every((task) => has.has(task))
          ? swap
          : wanted;
      if (local.busy?.(listId) || (await local.read(listId)) !== now) {
        wait(`${listId}: being typed in`);
        return false;
      }
      try {
        const used = await local.write(listId, text, name);
        if (text === wanted) {
          waiting.delete(listId);
          done(listId, used);
        } else waiting.set(listId, { ...next, name: used, now: text, has });
      } catch (error) {
        // Held by another program.
        failed.set(listId, error);
      }
    }
    for (const error of failed.values()) throw error;
    return true;
  }

  /**
   * What a list deleted in Drive last said there, from the first of these files still in its trash;
   * null when they are gone for good, refused again and again, or not for this Flint. `later`: Drive
   * refused this time, and this list waits.
   */
  private async lastText(listId: string, files: readonly unknown[]): Promise<string | null> {
    for (const id of new Set(files)) {
      if (typeof id !== 'string') continue;
      try {
        const text = decoder.decode(await this.drive.read({ id }));
        this.refused.delete(id);
        const document = parseDocument(text);
        // Another list's file (a broken record) says nothing about this one.
        if ((document.frontmatter?.id ?? listId) !== listId) continue;
        return isNewerFormat(document) ? null : text;
      } catch (error) {
        if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
        if (isGone(error)) continue;
        const times = (this.refused.get(id) ?? 0) + 1;
        this.refused.set(id, times);
        if (times < LOOK_TRIES) return 'later';
      }
    }
    return null;
  }

  /**
   * Takes the first of these files out of the trash again; null when none is there any more, or it
   * is refused again and again. `later`: refused this time, and this list waits.
   */
  private async putBack(
    listId: string,
    files: readonly unknown[],
  ): Promise<RemoteFile | 'later' | null> {
    for (const id of new Set(files)) {
      if (typeof id !== 'string') continue;
      try {
        const file = await this.drive.restore?.({ id, kind: 'list', flintId: listId });
        this.refused.delete(id);
        if (!file) continue;
        // Another list's file (a broken record) says nothing about this one.
        if ((listIdOf(await this.drive.read(file)) ?? listId) === listId) return file;
        await this.drive.trash(file);
      } catch (error) {
        if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
        if (isGone(error)) continue;
        const times = (this.refused.get(id) ?? 0) + 1;
        this.refused.set(id, times);
        if (times < LOOK_TRIES) return 'later';
      }
    }
    return null;
  }

  /** These versions are in Drive's file now; one Drive refused this time waits on. */
  private returned(key: string, versions: readonly SideBySide[]): void {
    for (const version of versions)
      if (!this.refused.has(version.id) || !this.askable(version)) this.taken(key, version.id);
  }

  /** Takes a waiting version off (merged back, or gone from Drive). */
  private taken(key: string, version: string): void {
    const entry = this.state.replaced[key];
    if (!entry) return;
    const versions = entry.versions.filter((each) => each.id !== version);
    if (versions.length === 0) delete this.state.replaced[key];
    else this.state.replaced[key] = { ...entry, versions };
  }

  /** Stops syncing lists or groups on this PC; `everywhere`: also removes them from Drive (Q6). */
  stop(
    ids: readonly string[],
    everywhere: boolean,
    groupLists: (id: string) => readonly string[],
  ): void {
    const all = new Set<string>();
    for (const id of ids) {
      all.add(id);
      for (const list of groupLists(id)) all.add(list);
    }
    for (const id of all) {
      // (Stopped by the user while it waits for its space: that copy stays.)
      delete this.state.movedAway[id];
      if (!this.state.stopped.includes(id)) this.state.stopped.push(id);
      this.state.chosen = this.state.chosen.filter((entry) => entry !== id);
      this.state.notices = this.state.notices.filter((entry) => entry !== id);
      if (everywhere && !this.state.removals.includes(id)) this.state.removals.push(id);
    }
    // Deleted here from now on, one isn't deleted for the others, even when it is synced again before
    // the next run (D-202).
    if (!everywhere)
      this.state.groups = this.state.groups.map((group) =>
        all.has(group.id) ? { ...group, stopped: true } : group,
      );
  }

  /**
   * D-224 Q5: a list that syncs is about to move into a space (before `stop`). Once it did (`left`),
   * the space has it at its provider and `due` has passed, it leaves Drive too, and the other
   * devices' copies go to their Trash when the space has brought it there. Not one another device
   * changed since: that one stays everywhere. Back here before or after, it syncs again (`start`).
   */
  async leaves(id: string, to: string): Promise<void> {
    if (!this.state.items[id]) return;
    const base = await this.bases.get(id);
    if (base !== null) this.state.movedOut[id] = { to, was: sha256(encodeUtf8(base)) };
  }

  /** Its file has moved; `as`: the ID it has there. */
  left(id: string, as: string, due: number): void {
    const move = this.state.movedOut[id];
    if (move) this.state.movedOut[id] = { ...move, due, ...(as !== id && { as }) };
  }

  /**
   * Whether a run would do something about lists that moved between devices and spaces: one that
   * waited has come, or one that left has reached its space.
   */
  async moversWait(): Promise<boolean> {
    const { movedAway, movedOut } = this.state;
    for (const [id, { to, as = id }] of Object.entries(movedAway))
      if (this.local.arrived?.(to, as) === true) return true;
    for (const [id, { to, as = id, due }] of Object.entries(movedOut))
      if (
        due !== undefined &&
        due <= this.local.now() &&
        (await this.local.delivered?.(to, as, due))
      )
        return true;
    return false;
  }

  /** Starts syncing lists or groups on this PC (right-click, Choose…, a move into a synced group). */
  start(ids: readonly string[]): void {
    for (const id of ids) {
      this.state.stopped = this.state.stopped.filter((entry) => entry !== id);
      this.state.notices = this.state.notices.filter((entry) => entry !== id);
      delete this.state.movedOut[id];
      delete this.state.movedAway[id];
      if (this.state.mode === 'chosen' && !this.state.chosen.includes(id))
        this.state.chosen.push(id);
    }
  }

  /** Whether a list (or group) syncs on this PC under the current choice. */
  wanted(id: string, groupOf: (listId: string) => readonly string[]): boolean {
    if (this.state.mode === null || this.state.stopped.includes(id)) return false;
    // SPACE-07: a list in another space never syncs here (only forgotten, never trashed).
    if (this.local.elsewhere?.(id)) return false;
    if (this.state.mode === 'everything') return true;
    if (this.state.chosen.includes(id)) return true;
    return groupOf(id).some(
      (group) => this.state.chosen.includes(group) && !this.state.stopped.includes(group),
    );
  }

  async run(): Promise<SyncReport> {
    const downloaded: string[] = [];
    const uploaded: string[] = [];
    const conflicts = new Map<string, number>();
    const didNotFit: { name: string; size: number }[] = [];
    const heldBack: { name: string; size: number }[] = [];
    let again = false;
    const againWhy: string[] = [];
    const report = (status: SyncReport['status'], extra: Partial<SyncReport> = {}): SyncReport => ({
      status,
      downloaded,
      uploaded,
      conflicts,
      didNotFit,
      heldBack,
      waiting: [],
      remoteOnly: [],
      remoteGroups: [],
      again,
      againWhy,
      devices: [],
      newer: [],
      ...extra,
    });
    if (this.state.mode === null) return report('synced');
    try {
      const once = (): Promise<SyncReport> =>
        this.runOnce(
          { downloaded, uploaded, conflicts, didNotFit, heldBack },
          (why) => {
            again = true;
            againWhy.push(why);
          },
          report,
        );
      let result = await once();
      // Another PC's write was replaced by one of this run's (D-190 Q9): merged back at once, before
      // that PC reads the file and takes its own change for deleted.
      for (let run = 0; run < REPAIR_RUNS && ['synced', 'quota'].includes(result.status); run++) {
        const waiting = this.waiting();
        if (waiting === 0) break;
        result = await once();
        if (this.waiting() >= waiting) break;
      }
      return result;
    } catch (error) {
      // The folder your lists left was deleted: where they went is still known.
      const { moved } = this.state;
      if (error instanceof DriveError && error.problem === 'folder-gone' && moved)
        return report('moved', { moved });
      if (error instanceof DriveError) {
        const status: SyncStatus =
          error.problem === 'offline' ||
          error.problem === 'auth' ||
          error.problem === 'quota' ||
          error.problem === 'folder-gone'
            ? error.problem
            : error.problem === 'changed'
              ? 'synced'
              : 'error';
        if (error.problem === 'changed') {
          again = true;
          againWhy.push(`Drive changed during the run: ${error.message}`);
        }
        return report(status, { message: error.message });
      }
      return report('error', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private async runOnce(
    out: {
      downloaded: string[];
      uploaded: string[];
      conflicts: Map<string, number>;
      didNotFit: { name: string; size: number }[];
      heldBack: { name: string; size: number }[];
    },
    setAgain: (why: string) => void,
    report: (status: SyncStatus, extra?: Partial<SyncReport>) => SyncReport,
  ): Promise<SyncReport> {
    const { drive, local, bases, state } = this;
    // What a run that stopped was writing here, before Drive is asked (it may be offline).
    if (!(await this.land(out.downloaded, setAgain, 'callout'))) return report('synced');
    const device = local.device;
    const now = local.now();
    // (A folder known already is listed while it is looked at; what the look says comes first.)
    const known = state.folderId;
    const [looked, found] = await Promise.allSettled([
      drive.folder(known, this.folderName),
      ...(known === null ? [] : [drive.list(known)]),
    ]);
    if (looked.status === 'rejected') throw looked.reason;
    const folder = looked.value;
    if (state.folderId !== folder.id) {
      // A new folder: nothing in it was synced from here.
      state.items = {};
      state.attachments = {};
      state.groups = [];
      state.writes = {};
      state.replaced = {};
      state.full = false;
    }
    state.folderId = folder.id;
    state.folderPath = folder.path;
    if (found?.status === 'rejected') throw found.reason;
    const listedNow = found && folder.id === known ? found.value : await drive.list(folder.id);
    const files = await oneCompat(drive, listedNow, device);
    const meta = (name: string): RemoteFile | undefined => metaOf(files, name);
    const groupsFileRemote = meta('groups.json');
    const itemsFileRemote = meta('items.json');
    const removedFileRemote = meta('removed.json');
    const compatFileRemote = meta('compat.json');
    const readMeta = async (file: RemoteFile | undefined): Promise<Uint8Array | null> => {
      if (!file) return null;
      const cached = this.metaCache.get(file.flintId);
      if (cached && cached.revision === file.revision) return encoder.encode(cached.text);
      const content = await drive.read(file);
      // (Written meanwhile: read again next time, or it would stay for that revision.)
      if (drive.holds?.(file, content) === false) this.metaCache.delete(file.flintId);
      else
        this.metaCache.set(file.flintId, {
          id: file.id,
          revision: file.revision,
          text: decoder.decode(content),
        });
      return content;
    };

    // SYNC-02 (D-166): what Drive's folder needs comes first. A newer sync version stops the run
    // here: nothing is read, merged or written, on either side.
    const compatRead = json<Partial<CompatFile> | null>(await readMeta(compatFileRemote), null);
    const compat: CompatFile = {
      ...(compatRead && typeof compatRead === 'object' ? compatRead : {}),
      flint: 1,
      sync: 1,
      devices: {},
    };
    const driveSync = Number(compatRead?.sync);
    compat.sync = Number.isFinite(driveSync) && driveSync >= 1 ? driveSync : 1;
    compat.devices =
      compatRead?.devices && typeof compatRead.devices === 'object' ? compatRead.devices : {};
    const raisedBy: SyncRaise | null =
      compatRead?.raisedBy && typeof compatRead.raisedBy === 'object'
        ? {
            device: String(compatRead.raisedBy.device ?? ''),
            name: String(compatRead.raisedBy.app ?? 'Flint'),
            version: String(compatRead.raisedBy.version ?? ''),
          }
        : null;
    if (compat.sync > SYNC_VERSION) {
      return report('update', {
        devices: compatDevices(compat),
        driveSync: compat.sync,
        raisedBy,
        message: `Drive's folder is at sync version ${compat.sync}; this Flint handles ${SYNC_VERSION}`,
      });
    }
    // D-197: your lists moved from here, or are being copied here: this device waits.
    const moved = readMoved(compatRead);
    state.moved = moved;
    if (moved) return report('moved', { moved, devices: compatDevices(compat) });
    if (compatRead?.filling) {
      if (await this.opened(compatFileRemote, compatRead.filling, now))
        setAgain('a move that was left half-way is cleared away');
      return report('filling', { filling: compatRead.filling.device });
    }
    // A list's file is missing: it was deleted, or the files were listed while a move had emptied the
    // place, and `compat.json` was read when it had ended (D-197). Looked at once more to tell.
    state.waiting = null;
    const listed = new Set(files.map((file) => file.id));
    if (Object.values(state.items).some((item) => !listed.has(item.fileId))) {
      const which = (all: readonly RemoteFile[]): string =>
        all
          .filter((file) => file.kind === 'list' || file.flintId === 'compat.json')
          .map((file) => `${file.id} ${file.kind === 'list' ? '' : file.revision}`)
          .sort()
          .join('\n');
      if (which(await drive.list(folder.id)) !== which(files)) {
        setAgain('the files changed while they were listed');
        return report('synced');
      }
    }
    const compatBefore = compatFileRemote ? JSON.stringify(compatRead) : '';
    const mineEntry = compat.devices[device];
    const seenAt = Date.parse(String(mineEntry?.seen ?? ''));
    if (
      !mineEntry ||
      mineEntry.app !== this.app.name ||
      mineEntry.version !== this.app.version ||
      mineEntry.sync !== SYNC_VERSION ||
      Number.isNaN(seenAt) ||
      now - seenAt >= SEEN_EVERY_MS ||
      seenAt > now
    ) {
      compat.devices[device] = {
        ...mineEntry,
        app: this.app.name,
        version: this.app.version,
        sync: SYNC_VERSION,
        seen: new Date(now).toISOString(),
      };
    }
    await atOnce([groupsFileRemote, itemsFileRemote, removedFileRemote], 3, async (file) => {
      await readMeta(file);
    });
    const groupsFile = json<GroupsFile>(await readMeta(groupsFileRemote), { flint: 1, groups: [] });
    const itemsFile = json<ItemsFile>(await readMeta(itemsFileRemote), { flint: 1, items: {} });
    const removedFile = json<RemovedFile>(await readMeta(removedFileRemote), {
      flint: 1,
      removed: {},
    });
    groupsFile.groups = Array.isArray(groupsFile.groups) ? groupsFile.groups : [];
    itemsFile.items = itemsFile.items && typeof itemsFile.items === 'object' ? itemsFile.items : {};
    removedFile.removed =
      removedFile.removed && typeof removedFile.removed === 'object' ? removedFile.removed : {};
    const groupsBefore = JSON.stringify(groupsFile);
    // Two of them (made by two PCs at once; an older Flint used whichever Drive listed first): the
    // other one's groups come along once, a group in both as last written, and then that file goes.
    const moreGroups = files.filter(
      ({ id, kind, flintId }) =>
        kind === 'meta' && flintId === 'groups.json' && id !== groupsFileRemote?.id,
    );
    if (groupsFileRemote && moreGroups.length > 0) {
      const all = new Map<string, SyncedGroup>();
      const written = [groupsFileRemote, ...moreGroups];
      for (const file of written.sort((one, other) => one.modifiedTime - other.modifiedTime)) {
        const { groups } =
          file === groupsFileRemote
            ? groupsFile
            : json<Partial<GroupsFile>>(await this.readListed(file), {});
        for (const group of Array.isArray(groups) ? groups : [])
          if (typeof group.id === 'string' && Array.isArray(group.lists)) all.set(group.id, group);
      }
      groupsFile.groups = [...all.values()];
    }
    let itemsBefore = JSON.stringify(itemsFile);
    const removedBefore = JSON.stringify(removedFile);
    const removedAtFirst = { ...removedFile.removed };
    /** D-199: Drive is full: what can't be written waits, everything else goes on. */
    let full = false;
    this.unsure.clear();
    this.withheld.clear();
    // D-197: where a file in the trash can't be read, a list deleted elsewhere and edited here is
    // taken out of it first; from here on it is a list changed on both sides, like any other.
    const putBack = new Map<string, { file: RemoteFile; record: RemovedFile['removed'][string] }>();
    /** Not given back this time: these lists wait. */
    const held = new Set<string>();
    if (drive.restore) {
      const here = new Set((await local.items()).map((item) => item.listId));
      for (const [id, item] of Object.entries(state.items)) {
        const record = removedFile.removed[id];
        if (record?.how !== 'deleted' || !here.has(id) || local.busy?.(id)) continue;
        if (files.some((file) => file.kind === 'list' && file.flintId === id)) continue;
        const base = await bases.get(id);
        if (base === null || (await local.read(id)) === base) continue;
        const back = await this.putBack(id, [record.file, item.fileId]);
        if (back === 'later') held.add(id);
        if (!back || back === 'later') continue;
        files.push(back);
        delete removedFile.removed[id];
        putBack.set(id, { file: back, record });
      }
    }
    // D-190 Q9: writes of a run that stopped before its check, then what replaced versions held.
    for (const key of Object.keys(state.writes)) {
      const isIt = (id: string | undefined): boolean =>
        state.writes[key]?.some((mark) => mark.fileId === id) === true;
      const gone = state.items[key];
      const file = key.startsWith('meta:')
        ? meta(key.slice(5))
        : (files.find((each) => each.kind === 'list' && isIt(each.id)) ??
          // Deleted since on another PC: Drive's trash may still tell what the write replaced.
          (gone && isIt(gone.fileId) && removedFile.removed[key]?.how === 'deleted'
            ? inTrash(key, gone)
            : undefined));
      if (!file) {
        delete state.writes[key];
        continue;
      }
      const own = await this.settle(key, file);
      if (own && !own.first) this.unsure.add(key);
      const item = state.items[key];
      // What is here was made from that write. Found later than at the first look, the list has
      // moved on since: its base then says what is known, and the file is read as any other.
      if (own?.content && own.first && item?.fileId === file.id) {
        await bases.set(key, decoder.decode(own.content));
        state.items[key] = { ...item, revision: own.revision };
      }
    }
    // What was edited here had been written after all, and seen by the PC that deleted the list.
    for (const [id, { file, record }] of putBack) {
      const item = state.items[id];
      if (state.replaced[id] || this.unsure.has(id) || item?.revision !== file.revision) continue;
      if ((await local.read(id)) !== (await bases.get(id))) continue;
      await drive.trash(file);
      files.splice(files.indexOf(file), 1);
      removedFile.removed[id] = record;
      putBack.delete(id);
    }
    /** Bookkeeping versions Drive refused this time: they wait on. */
    const unread = new Set<string>();
    const mergeBack = async (name: string, value: object): Promise<void> => {
      const file = meta(name);
      const entry = state.replaced[`meta:${name}`];
      if (!file || !entry || entry.fileId !== file.id) return;
      for (const version of entry.versions) {
        if (!this.askable(version)) {
          unread.add(version.id);
          continue;
        }
        const read = await this.textsOf(file, version);
        if (read === 'later') unread.add(version.id);
        if (typeof read === 'string') continue;
        const parse = (text: string): unknown => json<unknown>(encoder.encode(text), null);
        const [had, start, theirs] = [parse(read.had), parse(read.start), parse(read.theirs)];
        if (had === null || theirs === null) continue;
        const caughtUp = mergeJson(start, had, theirs);
        if (!version.landed) Object.assign(value, mergeJson(had, value, caughtUp));
        else if (version.revision === file.revision) Object.assign(value, caughtUp);
      }
    };
    await mergeBack('groups.json', groupsFile);
    await mergeBack('items.json', itemsFile);
    await mergeBack('removed.json', removedFile);

    // The newest file per list ID (two would only come from a race between PCs).
    const remote = new Map<string, RemoteFile>();
    for (const file of files) {
      if (file.kind !== 'list') continue;
      const known = remote.get(file.flintId);
      if (!known || file.modifiedTime > known.modifiedTime) remote.set(file.flintId, file);
    }

    const items = await local.items();
    const localById = new Map(items.map((item) => [item.listId, item]));
    const localGroups = await local.groups();
    // Which of them sync here, as it is now: what is chosen while this run goes on counts from the next
    // one, or a group would be known here without its lists, and they would read as taken out of it.
    const ownGroups = new Set(
      [...groupsFile.groups, ...localGroups]
        .map(({ id }) => id)
        .filter((id) => this.wanted(id, () => [])),
    );
    const syncedHere = (id: string): boolean => ownGroups.has(id);
    const groupOf = (listId: string): string[] => [
      ...localGroups.filter((group) => group.lists.includes(listId)).map((group) => group.id),
      ...groupsFile.groups.filter((group) => group.lists.includes(listId)).map((group) => group.id),
    ];
    const memberLists = (groupId: string): string[] => [
      ...(localGroups.find((group) => group.id === groupId)?.lists ?? []),
      ...(groupsFile.groups.find((group) => group.id === groupId)?.lists ?? []),
    ];

    // "Also remove from Drive": those lists leave Drive, recorded as unsynced (each PC keeps its copy).
    // Kept in the state until the bookkeeping says so in Drive (Flint may close before).
    const removing = [...state.removals];
    for (const id of removing) {
      for (const listId of [id, ...memberLists(id)]) {
        const file = remote.get(listId);
        if (file) {
          await drive.trash(file);
          remote.delete(listId);
        }
        removedFile.removed[listId] = { how: 'unsynced', at: now, device };
        delete state.items[listId];
        await bases.delete(listId);
      }
      groupsFile.groups = groupsFile.groups.filter((group) => group.id !== id);
      state.groups = state.groups.filter((group) => group.id !== id);
    }

    const wanted = (listId: string): boolean => this.wanted(listId, groupOf);

    // D-224 Q5: moved into a space on another device, and the space has it here now: the copy goes to
    // the Trash, unless it was changed here since. Its record is in your own Drive: nobody else in the
    // space can send a list of yours to the Trash.
    for (const [id, { to, was, as = id }] of Object.entries(state.movedAway)) {
      // (It is back in Drive: undone, or moved back. Only this had stopped it here.)
      if (remote.has(id)) this.start([id]);
      if (!localById.has(id) || remote.has(id)) {
        delete state.movedAway[id];
        continue;
      }
      if (local.busy?.(id) || local.arrived?.(to, as) !== true) continue;
      const mine = await local.read(id);
      if (mine === null) continue;
      if (sha256(encodeUtf8(mine)) === was) {
        await local.trashList(id);
        const others = (entry: string): boolean => entry !== id;
        state.stopped = state.stopped.filter(others);
        state.notices = state.notices.filter(others);
        state.chosen = state.chosen.filter(others);
      }
      delete state.movedAway[id];
    }

    // One that left for a space from here and is here again (Undo, also long after; or it never went,
    // as Flint was closed): it syncs as before. Asked anew: it may have left since this run began.
    const mayBeBack = [
      ...Object.entries(state.movedOut).flatMap(([id, { due }]) => (due === undefined ? [] : [id])),
      ...Object.entries(removedFile.removed).flatMap(([id, record]) =>
        record.to !== undefined && record.device === device && state.stopped.includes(id)
          ? [id]
          : [],
      ),
    ].filter((id) => localById.has(id));
    if (mayBeBack.length > 0) {
      const here = new Set((await local.items()).map((item) => item.listId));
      for (const id of mayBeBack)
        if (here.has(id)) {
          this.start([id]);
          // (Whether or not its file went: stopped later by the user, it must stay stopped.)
          if (removedFile.removed[id]?.to !== undefined) delete removedFile.removed[id];
        }
    }

    // D-190 Q9: a list this PC no longer syncs, whose write had replaced another PC's: Drive still
    // gets that edit, and nothing waits for a list that is gone.
    for (const id of new Set([...Object.keys(state.replaced), ...Object.keys(state.writes)])) {
      if (id.startsWith('meta:') || (state.items[id] && wanted(id))) continue;
      const file = remote.get(id);
      const entry = state.replaced[id];
      if (file && entry?.fileId === file.id) {
        const holds = decoder.decode(await this.readListed(file));
        const text = await this.withWaiting(id, file, now, holds);
        try {
          if (text !== holds) remote.set(id, await this.write(id, file, encoder.encode(text)));
        } catch (error) {
          if (!isFull(error)) throw error;
          full = true;
          continue;
        }
        // Only now that Drive has it (a stop before keeps it waiting).
        this.returned(id, entry.versions);
      } else delete state.replaced[id];
      // One Drive didn't let be checked is looked for again, a few times (`settle`).
      if (!file) delete state.writes[id];
    }

    // Decide per list what this run does.
    const versions: ListVersions[] = [];
    const texts = new Map<
      string,
      { mine: string | null; theirs: string | null; file: RemoteFile | null }
    >();
    /** Lists whose `theirs` this run is a version waiting to be merged back, by its ID. */
    const mergingBack = new Map<string, string>();
    /** Lists deleted here that come back with the versions waiting for them. */
    const returning = new Map<string, readonly SideBySide[]>();
    /** Lists deleted in Drive and edited here, and where Drive's last copy is (in its trash). */
    const revived = new Map<string, Landing['item']>();
    /** Lists deleted here, to go from Drive once the others are up. */
    const deleting = new Map<string, RemoteFile>();
    const ids = new Set<string>([
      ...items.filter((item) => wanted(item.listId) && !item.skip).map((item) => item.listId),
      ...[...remote.keys()].filter(wanted),
      ...Object.keys(state.items),
    ]);
    // D-199: what the decisions below will read is read before them, side by side.
    const ahead = new Map<string, Uint8Array>();
    /** Lists written by another PC between the listing and the reading: they wait for the next run. */
    const overtaken = new Set<string>();
    const toRead = [...ids].flatMap((id) => {
      const file = remote.get(id);
      if (!file || !wanted(id) || local.busy?.(id) || held.has(id)) return [];
      const previous = state.items[id];
      if (previous ? sameVersion(previous, file) : localById.get(id)?.skip) return [];
      return [file];
    });
    await atOnce(toRead, READS_AT_ONCE, async (file) => {
      try {
        const content = await drive.read(file);
        if (drive.holds?.(file, content) === false) overtaken.add(file.flintId);
        else ahead.set(file.id, content);
      } catch (error) {
        // Refused: asked again where it is needed, which says what that means.
        if (!(error instanceof DriveError) || error.problem !== 'other') throw error;
      }
    });
    const contentOf = async (file: RemoteFile): Promise<Uint8Array> =>
      ahead.get(file.id) ?? (await this.readListed(file));
    for (const id of ids) {
      if (local.busy?.(id)) {
        setAgain(`${id}: being typed in`);
        continue;
      }
      if (held.has(id)) continue;
      if (overtaken.has(id)) {
        setAgain(`${id}: written in Drive while it was read`);
        continue;
      }
      let previous = state.items[id];
      const mineItem = localById.get(id);
      const file = remote.get(id) ?? null;
      if (previous && !wanted(id)) {
        // Unchosen or stopped here: this PC keeps its copy and stops syncing it.
        delete state.items[id];
        await bases.delete(id);
        continue;
      }
      if (previous?.leaving) {
        // Stopped while another device's delete was taken over: done, or not begun.
        const { fileId, revision, name, localName } = previous;
        if (mineItem) state.items[id] = previous = { fileId, revision, name, localName };
        else {
          previous = undefined;
          delete state.items[id];
          await bases.delete(id);
        }
      }
      if (previous?.trashing) {
        // A run stopped while it deleted this list.
        const { fileId, revision, name, localName } = previous;
        const rest: SyncedItem = { fileId, revision, name, localName };
        if (file?.id === previous.fileId) {
          // It is there still: as if nothing had begun.
          previous = rest;
          state.items[id] = rest;
        } else if (mineItem) {
          // Undone here since: it goes up again as a new list. Another PC may have put its own copy
          // there meanwhile, that knows nothing of what this one last said: nothing is left out.
          previous = undefined;
          delete state.items[id];
          await bases.delete(id);
        } else if (!file) {
          removedFile.removed[id] ??= { how: 'deleted', at: now, device, file: previous.fileId };
          delete state.items[id];
          await bases.delete(id);
          delete itemsFile.items[id];
          continue;
        }
      }
      if (
        previous &&
        file &&
        file.id !== previous.fileId &&
        files.some((each) => each.id === previous?.fileId)
      ) {
        // Two files for one list: PCs that synced it for the first time at once made one each, and the
        // newer one counts. What this PC synced is the other one's text: no base for this one, or the
        // lines it lacks would read as deleted.
        previous = undefined;
        delete state.items[id];
        await bases.delete(id);
      }
      if (previous) {
        const base = await bases.get(id);
        // This PC's last write wasn't among Drive's versions yet (`write`). The file still holds it:
        // nothing changed there, and a list deleted or a task moved here counts as ever.
        const unknown = previous.revision === '' || previous.revision === JUST_MOVED;
        if (file && unknown && decoder.decode(await contentOf(file)) === base) {
          previous = { ...previous, revision: file.revision };
          state.items[id] = previous;
        }
        if (!file) {
          const record = removedFile.removed[id];
          if (!mineItem) {
            delete state.items[id];
            await bases.delete(id);
            continue;
          }
          const mine = await local.read(id);
          if (record?.how === 'deleted') {
            if (mine === base) {
              state.items[id] = { ...previous, leaving: true };
              await this.save();
              await local.trashList(id);
              delete state.items[id];
              await bases.delete(id);
              continue;
            }
            // Edited here after it was deleted elsewhere: it stays, and goes back up, with what it
            // last said there, as this PC may not have seen that.
            // (The file deleted last may be another one: put back meanwhile, and deleted again.)
            const last =
              base === null ? null : await this.lastText(id, [record.file, previous.fileId]);
            // (Not again at once: Drive's trouble may take minutes.)
            if (last === 'later') continue;
            const waits = state.replaced[id]?.fileId === previous.fileId;
            const theirs =
              last !== null && waits
                ? await this.withWaiting(id, inTrash(id, previous), now, last)
                : last;
            // What this PC's last write replaced isn't found yet, or refused this time: likewise.
            // (Kept until the list has its new file: a stop before that merges the same again.)
            const later = (state.replaced[id]?.versions ?? []).some(
              (each) => this.refused.has(each.id) && this.askable(each),
            );
            if (last !== null && (this.holds(id) || (waits && later))) continue;
            delete removedFile.removed[id];
            if (last === null) delete state.items[id];
            else
              revived.set(id, {
                fileId: previous.fileId,
                revision: previous.revision,
                name: previous.name,
              });
            versions.push({ listId: id, base: last === null ? null : base, mine, theirs });
            texts.set(id, { mine, theirs: null, file: null });
            continue;
          }
          // An older Flint puts a deleted list into the trash first and records it after its uploads:
          // looked at again for a minute before it counts as taken out (D-199).
          const since = this.missing.get(id);
          if (!record && (since === undefined || now < since || now - since < MISSING_FOR_MS)) {
            if (since === undefined || now < since) this.missing.set(id, now);
            setAgain(`${id}: its file is gone, and nothing says why`);
            continue;
          }
          this.missing.delete(id);
          // Removed from Drive (on another PC, or in Drive itself): keep it here, stop, say so.
          if (!state.stopped.includes(id)) state.stopped.push(id);
          if (!state.notices.includes(id)) state.notices.push(id);
          // (Into a space: this copy goes once the space has it here, unless it was changed here.)
          if (record?.to !== undefined && mine !== null && mine === base)
            state.movedAway[id] = {
              to: record.to,
              // (This copy as it is, perhaps older than what moved: that had all that was in Drive.)
              was: sha256(encodeUtf8(mine)),
              ...(record.as !== undefined && { as: record.as }),
            };
          delete state.items[id];
          await bases.delete(id);
          continue;
        }
        if (!mineItem) {
          if (state.replaced[id]?.fileId === file.id) {
            // Another PC's edit, replaced by this PC's write, still waits: the edit wins, as below.
            const holds = decoder.decode(await contentOf(file));
            const theirs = await this.withWaiting(id, file, now, holds);
            versions.push({ listId: id, base: null, mine: null, theirs });
            texts.set(id, { mine: null, theirs: holds, file });
            returning.set(id, state.replaced[id]?.versions ?? []);
            delete state.items[id];
            continue;
          }
          // What this PC's last write replaced isn't known yet (Drive's version list may lag): the
          // delete waits, as another PC's edit wins over it.
          if (file.revision === previous.revision && this.holds(id)) continue;
          // (Another file: the list was deleted and is back, or your lists were elsewhere for a while.
          // With the very text this PC last synced, the delete here counts all the same.)
          const same =
            file.id === previous.fileId
              ? file.revision === previous.revision
              : base !== null && decoder.decode(await contentOf(file)) === base;
          if (same) {
            // Once the lists are up (below).
            deleting.set(id, file);
            continue;
          }
          // Deleted here, edited elsewhere: the edit wins, it comes back. (Another PC's record stays:
          // it may be about to delete the file.)
          if (removedFile.removed[id]?.device === device) delete removedFile.removed[id];
          const theirs = decoder.decode(await contentOf(file));
          versions.push({ listId: id, base: null, mine: null, theirs });
          texts.set(id, { mine: null, theirs, file });
          delete state.items[id];
          continue;
        }
        this.missing.delete(id);
        // Recorded as deleted by this PC, which stopped there, and it is here again.
        const record = removedFile.removed[id];
        if (record?.how === 'deleted' && record.device === device) delete removedFile.removed[id];
        const mine = await local.read(id);
        const localChanged = mine !== base;
        const remoteChanged = !sameVersion(previous, file);
        const renamedHere = mineItem.name !== previous.localName;
        const renamedThere = file.name !== previous.name;
        if (renamedThere && !renamedHere) {
          const name = await local.rename(id, file.name);
          state.items[id] = { ...previous, name: file.name, localName: name };
        } else if (renamedHere) {
          const updated = await drive.update(file, null, { name: mineItem.name, device });
          remote.set(id, updated);
          state.items[id] = {
            ...previous,
            revision: remoteChanged ? previous.revision : updated.revision,
            name: mineItem.name,
            localName: mineItem.name,
          };
        }
        const waiting = state.replaced[id];
        if (waiting && waiting.fileId !== file.id) delete state.replaced[id];
        // D-190 Q9: Drive holds what this PC wrote: what that replaced is merged in now. Or it holds
        // one that landed on this PC's write and may not have seen it: merged as such.
        const next = (waiting?.versions ?? [])
          .filter(this.askable)
          .find((each) => !(each.landed || remoteChanged) || each.revision === file.revision);
        // One that landed on this PC's write, the file holding a later one by now: read as any other.
        for (const each of waiting?.versions ?? [])
          if (each.landed && each.revision !== file.revision) this.taken(id, each.id);
        if (next && waiting?.fileId === file.id && base !== null) {
          const read = await this.textsOf(file, next);
          // (An entry of the first 1.9.1 preview doesn't say `landed`.)
          const moved =
            typeof read !== 'string' && (next.landed || remoteChanged) && read.had !== base;
          if (read === 'gone' || moved) this.taken(id, next.id);
          else if (read !== 'later') {
            const theirs = this.caughtUp(id, read, now);
            const newerFormat = [mine, theirs, read.had].some(
              (text) => text !== null && isNewerFormat(parseDocument(text)),
            );
            // SYNC-02: a newer Flint's version is never merged here: it waits for the update.
            if (newerFormat) this.refused.set(next.id, LOOK_TRIES);
            else {
              versions.push({ listId: id, base: read.had, mine, theirs, known: theirs });
              texts.set(id, {
                mine,
                theirs: remoteChanged ? read.theirs : base,
                file: remote.get(id) ?? file,
              });
              mergingBack.set(id, next.id);
              continue;
            }
          }
        }
        if (!localChanged && !remoteChanged) continue;
        const theirs = remoteChanged ? decoder.decode(await contentOf(file)) : base;
        versions.push({ listId: id, base, mine, theirs });
        texts.set(id, { mine, theirs, file: remote.get(id) ?? file });
        continue;
      }
      if (!wanted(id)) continue;
      if (mineItem?.skip) continue;
      const mine = mineItem ? await local.read(id) : null;
      const theirs = file ? decoder.decode(await contentOf(file)) : null;
      versions.push({ listId: id, base: null, mine, theirs });
      texts.set(id, { mine, theirs, file });
    }

    // A task this PC moved to another list since: that list takes part too, as it was before the
    // move, or the replaced version's edit would bring the task back where it was.
    for (const id of mergingBack.keys()) {
      const version = versions.find((each) => each.listId === id);
      if (!version) continue;
      const here = taskIds(version.mine);
      const left = new Set([...taskIds(version.base)].filter((task) => !here.has(task)));
      if (left.size === 0) continue;
      for (const other of Object.keys(state.items)) {
        if (versions.some((each) => each.listId === other)) continue;
        const file = remote.get(other);
        const text = localById.has(other) ? await local.read(other) : null;
        if (!file || text === null || ![...taskIds(text)].some((task) => left.has(task))) continue;
        if (local.busy?.(other)) {
          // Never written under typing: the version waits for the next run.
          setAgain(`${other}: being typed in`);
          versions.splice(versions.indexOf(version), 1);
          mergingBack.delete(id);
          break;
        }
        const before = withoutTasks(text, left);
        versions.push({ listId: other, base: before, mine: text, theirs: before });
        texts.set(other, { mine: text, theirs: await bases.get(other), file });
      }
    }

    // A task in another list of Drive's was moved there before its list was deleted: what that list
    // last said doesn't have it any more.
    const lastOf = new Map<string, string>();
    const comesBack = (id: string): boolean => revived.has(id) || putBack.has(id);
    if (revived.size + putBack.size > 0) {
      const elsewhere = new Set<string>();
      for (const id of ids) {
        if (comesBack(id) || deleting.has(id)) continue;
        const version = versions.find((each) => each.listId === id);
        const text = version ? version.theirs : await bases.get(id);
        for (const task of taskIds(text)) elsewhere.add(task);
      }
      for (const [index, version] of versions.entries()) {
        if (!comesBack(version.listId) || version.theirs === null) continue;
        const has = [...taskIds(version.theirs)].some((task) => elsewhere.has(task));
        const theirs = has ? withoutTasks(version.theirs, elsewhere) : version.theirs;
        versions[index] = { ...version, theirs };
        lastOf.set(version.listId, theirs);
      }
    }

    // SYNC-02 (D-166): a list or note written by a newer Flint is never merged. When only one side
    // changed it is copied to the other byte for byte; when both did, it waits for an update.
    const copies = new Map<string, string>();
    const copied: ListVersions[] = [];
    const newer: string[] = [];
    for (const version of [...versions]) {
      const { base, mine, theirs } = version;
      const tooNew = [base, mine, theirs].some(
        (text) => text !== null && isNewerFormat(parseDocument(text)),
      );
      if (!tooNew) continue;
      versions.splice(versions.indexOf(version), 1);
      if (mine !== null && mine === theirs) {
        copies.set(version.listId, mine);
      } else if (theirs !== null && (mine === null || mine === base)) {
        copies.set(version.listId, theirs);
      } else if (mine !== null && (theirs === null || theirs === base)) {
        copies.set(version.listId, mine);
      } else {
        newer.push(version.listId);
        continue;
      }
      copied.push(version);
    }

    // Merge everything that changed together (tasks can move between lists).
    const remoteTimes = (listId: string): Record<string, TaskTimes> =>
      itemsFile.items[listId]?.tasks ?? {};
    const localTimes = new Map<string, ReadonlyMap<string, TaskTimes>>();
    for (const version of versions) {
      if (version.mine !== null)
        localTimes.set(version.listId, await local.taskTimes(version.listId));
    }
    const touched = (side: 'mine' | 'theirs', key: string): number | null => {
      for (const version of versions) {
        if (side === 'mine') {
          const value = localTimes.get(version.listId)?.get(key)?.t;
          if (value !== undefined) return Math.min(value, now);
        } else {
          const value = remoteTimes(version.listId)[key]?.t;
          const file = texts.get(version.listId)?.file;
          if (value !== undefined) return Math.min(value, file ? file.modifiedTime : now);
        }
      }
      return null;
    };
    const taken = new Set<string>();
    for (const version of versions) {
      for (const text of [version.mine, version.theirs, version.base]) {
        if (text === null) continue;
        const words = text.match(/\[id::\s*([A-Za-z0-9_-]+)\]/g) ?? [];
        for (const word of words) taken.add(word.replace(/^\[id::\s*|\]$/g, ''));
      }
    }
    // D-190 Q9: while writes made side by side are merged back, other PCs may be doing the same
    // with the same copies: all have to build the same then. So too when it isn't known whether
    // this PC's last write is in Drive's copy.
    const sideBySide = versions.some(
      ({ listId }) =>
        mergingBack.has(listId) ||
        returning.has(listId) ||
        state.replaced[listId] ||
        (this.unsure.has(listId) && !(revived.has(listId) && this.withheld.has(listId))),
    );
    // OneDrive doesn't say which PC wrote a file: with two of them, it was the other one.
    const others = Object.keys(compat.devices).filter((each) => each !== device);
    const theOther = others.length === 1 ? (others[0] ?? null) : null;
    const merged = mergeLists(versions, {
      combine: sideBySide ? 'agreed' : 'arrival',
      mineDevice: device,
      theirsDevice: (listId) =>
        (mergingBack.has(listId) ? null : (texts.get(listId)?.file?.device ?? theOther)) ??
        'another PC',
      when: (listId) => {
        const file = texts.get(listId)?.file;
        return conflictTime(new Date(file ? file.modifiedTime : now));
      },
      touched,
      isTaken: (id) => taken.has(id),
      ...(this.random ? { random: this.random } : {}),
    });
    /** The marks in Drive (Hidden from agents). D-185 security review L3: only well-formed ones. */
    const marksThere = (): Record<string, AgentFlag> => {
      const out: Record<string, AgentFlag> = {};
      if (!itemsFile.agents || typeof itemsFile.agents !== 'object') return out;
      for (const [id, flag] of Object.entries(itemsFile.agents as Record<string, unknown>)) {
        const { hidden, at } = (flag ?? {}) as Record<string, unknown>;
        if (typeof hidden === 'boolean' && typeof at === 'string' && !Number.isNaN(Date.parse(at)))
          out[id] = { hidden, at };
      }
      return out;
    };
    // What is hidden from agents is so before it is here, not only at the end of the run (D-202): a
    // list by its own mark, or by that of its group, which comes later (D-204).
    let marksHere = local.agentFlags ? await local.agentFlags() : {};
    /** The later of this PC's mark and Drive's. */
    const markOf = (id: string): AgentFlag | undefined => {
      const [here, there] = [marksHere?.[id], marksThere()[id]];
      return here && there ? (there.at > here.at ? there : here) : (here ?? there);
    };
    /** Whether a list is in a hidden group in Drive, and not in a group here. */
    const hiddenThere = (listId: string, groupsHere: readonly LocalGroup[]): boolean => {
      if (groupsHere.some(({ lists }) => lists.includes(listId))) return false;
      const groups = groupsFile.groups.filter(({ lists }) => lists.includes(listId));
      return [...groups.map(({ id }) => id), itemsFile.hiddenWith?.[listId]?.group ?? ''].some(
        (id) => markOf(id)?.hidden === true,
      );
    };
    /** NOTE-11 (D-216): the locks in Drive, only well-formed ones. */
    const locksThere = (): Record<string, LockFlag> => {
      const out: Record<string, LockFlag> = {};
      if (!itemsFile.locks || typeof itemsFile.locks !== 'object') return out;
      for (const [id, flag] of Object.entries(itemsFile.locks as Record<string, unknown>)) {
        const { locked, at } = (flag ?? {}) as Record<string, unknown>;
        if (typeof locked === 'boolean' && typeof at === 'string' && !Number.isNaN(Date.parse(at)))
          out[id] = { locked, at };
      }
      return out;
    };
    let locksHere = local.lockFlags ? await local.lockFlags() : {};
    /** The later of this device's lock and Drive's. */
    const lockOf = (id: string): LockFlag | undefined => {
      const [here, there] = [locksHere?.[id], locksThere()[id]];
      return here && there ? (there.at > here.at ? there : here) : (here ?? there);
    };
    // A locked note is so before its text is here, as what is hidden from agents.
    if (local.applyLockFlags) {
      const arriving = [...versions, ...copied].map(({ listId }) => listId);
      const locked: Record<string, LockFlag> = {};
      for (const id of arriving) {
        const [here, there] = [locksHere?.[id], locksThere()[id]];
        if (there?.locked && (!here || there.at > here.at)) locked[id] = there;
      }
      const kept = (await local.applyLockFlags(locked)) !== false;
      if (!kept && arriving.some((id) => !localById.has(id) && lockOf(id)?.locked)) {
        setAgain('which notes are locked can’t be written here');
        return report('synced');
      }
    }
    if (marksHere && local.applyAgentFlags) {
      const there = marksThere();
      const arriving = [...versions, ...copied].map(({ listId }) => listId);
      const hidden: Record<string, AgentFlag> = {};
      for (const id of [...arriving, ...ownGroups]) {
        const [here, mark] = [marksHere[id], there[id]];
        if (mark?.hidden && (!here || mark.at > here.at)) hidden[id] = mark;
      }
      // (Asked with none as well: one that came before may still not be kept.)
      const marksKept = (await local.applyAgentFlags(hidden)) !== false;
      const withGroup = arriving.filter((id) => hiddenThere(id, localGroups));
      const kept = (await local.hideWithGroup?.(withGroup, arriving)) !== false && marksKept;
      // Nothing hidden comes while its mark can't be kept: after a restart it would be open.
      if (
        !kept &&
        arriving.some((id) => !localById.has(id) && (markOf(id)?.hidden || withGroup.includes(id)))
      ) {
        setAgain('what is hidden from agents can’t be written here');
        return report('synced');
      }
    }
    if (merged.reIded.size > 0) await local.renamedTasks(merged.reIded);
    for (const entry of merged.trashed) await local.trashTask(entry.listId, blockText(entry.node));

    // Text first (D-161 Q8): every list here, then to Drive.
    const landing: Landing[] = [];
    for (const { listId } of [...versions, ...copied]) {
      const text = copies.get(listId) ?? merged.texts.get(listId);
      if (text === undefined) continue;
      const { mine = null, theirs = null, file = null } = texts.get(listId) ?? {};
      landing.push({
        listId,
        name: state.items[listId]?.localName ?? localById.get(listId)?.name ?? file?.name ?? listId,
        before: mine,
        text,
        theirs: revived.has(listId) ? (lastOf.get(listId) ?? null) : theirs,
        item: file
          ? { fileId: file.id, revision: file.revision, name: file.name }
          : (revived.get(listId) ?? null),
        base: baseMark(await bases.get(listId)),
      });
    }
    state.landing = landing;
    if (!(await this.land(out.downloaded, setAgain, 'arrival'))) return report('synced');
    /** Lists that wait for room in Drive, with their text here. */
    const waiting = new Map<string, string>();
    /** Those of them that have no file there yet. */
    const notThere = new Set<string>();
    const wait = (id: string, text: string): void => {
      full = true;
      waiting.set(id, text);
    };
    const wasFull = state.full;
    /** A list was held back for one being typed in. */
    let heldBack = false;
    /** Tasks in a list here that Drive hasn't got them in (yet), `but` for these lists. */
    const onlyHere = async (but: ReadonlySet<string>): Promise<ReadonlySet<string>> => {
      const only = new Set<string>();
      for (const { listId, skip } of items) {
        if (skip || but.has(listId) || !wanted(listId)) continue;
        const up = taskIds(await bases.get(listId));
        for (const task of taskIds(await local.read(listId))) if (!up.has(task)) only.add(task);
      }
      return only;
    };
    const upload = async (id: string, text: string): Promise<void> => {
      const known = texts.get(id);
      const file = known?.file ?? null;
      const localName = state.items[id]?.localName ?? localById.get(id)?.name ?? id;
      let written = file;
      if (!file) {
        try {
          written = await drive.create(
            folder.id,
            'list',
            localName,
            id,
            encoder.encode(text),
            device,
          );
        } catch (error) {
          if (!isFull(error)) throw error;
          wait(id, text);
          notThere.add(id);
          // Not back there after all: the record of its delete stays.
          const record = removedAtFirst[id];
          if (record) removedFile.removed[id] = record;
          return;
        }
        out.uploaded.push(id);
        // It is there again: a record of its delete from before says nothing any more.
        delete removedFile.removed[id];
      } else if (known?.theirs !== text) {
        // A task on its way to a list that waits stays in the one it comes from: it would be in
        // neither for the other PCs.
        const stays = taskIds(text);
        const left = [...taskIds(known?.theirs ?? null)].filter((task) => !stays.has(task));
        if (left.some((task) => [...waiting.values()].some((each) => taskIds(each).has(task))))
          return wait(id, text);
        // (Nor while the drive was full and that list, being typed in, isn't sent this time.)
        if (wasFull && left.length > 0) {
          const only = await onlyHere(new Set(going.map((each) => each.id)));
          if (left.some((task) => only.has(task))) {
            heldBack = true;
            return;
          }
        }
        try {
          written = await this.write(id, file, encoder.encode(text));
          out.uploaded.push(id);
        } catch (error) {
          if (error instanceof DriveError && error.problem === 'changed') {
            // Another PC wrote it meanwhile: this PC keeps its merged text; the next run merges again.
            setAgain(`${id}: changed in Drive (${error.message})`);
            return;
          }
          if (!isFull(error)) throw error;
          return wait(id, text);
        }
      }
      if (!written) return;
      const back = mergingBack.get(id);
      if (back !== undefined) this.taken(id, back);
      this.returned(id, returning.get(id) ?? []);
      await bases.set(id, text);
      state.items[id] = {
        fileId: written.id,
        revision: written.revision,
        name: written.name,
        localName,
      };
    };
    const going = [...versions, ...copied].flatMap(({ listId: id }) => {
      const text = copies.get(id) ?? merged.texts.get(id);
      if (text === undefined) return [];
      out.conflicts.set(id, merged.conflicts.get(id) ?? 0);
      return [{ id, text }];
    });
    const theirsOf = (id: string): Set<string> => taskIds(texts.get(id)?.theirs ?? null);
    const isNew = (id: string): boolean => (texts.get(id)?.file ?? null) === null;
    /** The bookkeeping files as this run wrote them. */
    const metaWritten = new Map<string, RemoteFile>();
    const writeMeta = async (
      name: string,
      before: string,
      value: unknown,
      file: RemoteFile | undefined,
    ): Promise<boolean> => {
      const text = JSON.stringify(value);
      const key = `meta:${name}`;
      /** What was merged back is in the file now; what this very write replaced waits on. */
      const waiting = (state.replaced[key]?.versions ?? []).filter((each) => !unread.has(each.id));
      const mergedBack = (): void => {
        for (const version of waiting) this.taken(key, version.id);
      };
      if (text === before && file) {
        mergedBack();
        return true;
      }
      const pretty = JSON.stringify(value, null, 2);
      const content = encoder.encode(pretty);
      if (file) {
        try {
          const written =
            name === 'compat.json'
              ? await drive.update(file, content, { device, expect: file.revision })
              : await this.write(key, file, content);
          this.metaCache.set(name, { id: written.id, revision: written.revision, text: pretty });
          metaWritten.set(name, written);
          mergedBack();
        } catch (error) {
          if (error instanceof DriveError && error.problem === 'changed') {
            setAgain(`${name}: changed in Drive (${error.message})`);
            return false;
          }
          if (!isFull(error)) throw error;
          full = true;
          return false;
        }
      } else {
        try {
          const written = await drive.create(folder.id, 'meta', name, name, content, device);
          this.metaCache.set(name, { id: written.id, revision: written.revision, text: pretty });
          metaWritten.set(name, written);
        } catch (error) {
          if (!isFull(error)) throw error;
          full = true;
          return false;
        }
      }
      return true;
    };
    // Hidden from agents (AGENT-06, D-204): the marks of what is new there go up first, or a device
    // that syncs in between would have it without. Of a list in a hidden group the group comes later.
    // (As they are now: hidden since the run began counts as well.)
    marksHere = local.agentFlags ? await local.agentFlags() : {};
    const groupsNow = await local.groups();
    /** The hidden group a list is in here, if that syncs. */
    const hiddenGroupOf = (listId: string): string | undefined =>
      groupsNow.find(
        ({ id, lists }) => lists.includes(listId) && ownGroups.has(id) && markOf(id)?.hidden,
      )?.id;
    const hiding = going.filter(
      ({ id }) => isNew(id) && (!marksHere || markOf(id)?.hidden || hiddenGroupOf(id)),
    );
    const knownGroups = new Set(groupsFile.groups.map(({ id }) => id));
    const newGroups = groupsNow.filter(
      ({ id }) => ownGroups.has(id) && !knownGroups.has(id) && markOf(id)?.hidden,
    );
    // The locks of new notes (NOTE-11) go up before them, the same way.
    locksHere = local.lockFlags ? await local.lockFlags() : {};
    const locking = local.lockFlags
      ? going.filter(({ id }) => isNew(id) && (!locksHere || lockOf(id)?.locked))
      : [];
    // (Marks that can't be read: whether what is new is hidden isn't known, and it waits.)
    let marked = marksHere !== null && locksHere !== null;
    const agentsFirst = local.agentFlags !== undefined && hiding.length + newGroups.length > 0;
    if (marked && (agentsFirst || locking.length > 0)) {
      if (locking.length > 0) {
        const locks = locksThere();
        for (const { id } of locking) {
          const flag = lockOf(id);
          if (flag) locks[id] = flag;
        }
        itemsFile.locks = locks;
      }
      const marks: Record<string, AgentFlag> = { ...marksThere() };
      const mark = (id: string): void => {
        const flag = markOf(id);
        if (flag) marks[id] = flag;
      };
      const hiddenWith = { ...itemsFile.hiddenWith };
      for (const { id } of agentsFirst ? newGroups : []) mark(id);
      for (const { id } of agentsFirst ? hiding : []) {
        mark(id);
        const group = hiddenGroupOf(id);
        if (group === undefined) continue;
        mark(group);
        hiddenWith[id] = { group, device };
      }
      if (agentsFirst) itemsFile.agents = marks;
      if (Object.keys(hiddenWith).length > 0) itemsFile.hiddenWith = hiddenWith;
      marked = await writeMeta('items.json', itemsBefore, itemsFile, itemsFileRemote);
      // Made by two at once: the older one counts, and it hasn't got them.
      const own = metaWritten.get('items.json');
      if (marked && !itemsFileRemote && own) {
        const first = metaOf(await drive.list(folder.id), 'items.json');
        if (first && first.id !== own.id) {
          await drive.trash(own);
          this.metaCache.delete('items.json');
          marked = false;
          setAgain('items.json: another device made one at the same moment');
        }
      }
      if (marked) itemsBefore = JSON.stringify(itemsFile);
    }
    if (!marked) {
      // They wait for it (another PC wrote the file meanwhile, or Drive is full), and with them a list
      // that gives one of them a task: the others would have it nowhere.
      const held = [...new Set([...hiding, ...locking])];
      for (const one of held) {
        going.splice(going.indexOf(one), 1);
        const gets = taskIds(one.text);
        for (const other of full ? [] : [...going]) {
          const stays = taskIds(other.text);
          if ([...theirsOf(other.id)].some((task) => gets.has(task) && !stays.has(task)))
            if (!held.includes(other)) held.push(other);
        }
        // Not back there after all: the record of its delete stays.
        const record = removedAtFirst[one.id];
        if (record && isNew(one.id)) removedFile.removed[one.id] = record;
        if (!full || !isNew(one.id)) continue;
        wait(one.id, one.text);
        notThere.add(one.id);
      }
    }
    // D-199: new files go first, side by side, as nothing there depends on them: not one that gets a
    // task from a list there. The others go one after the other, each checked in its versions before
    // the next (D-190 Q9).
    const there = new Set(going.flatMap(({ id }) => (isNew(id) ? [] : [...theirsOf(id)])));
    const alone = going.filter(
      ({ id, text }) => isNew(id) && ![...taskIds(text)].some((task) => there.has(task)),
    );
    // Their attachments and linked files are looked at until all of it is up (a stop before that).
    state.pending = [...new Set([...state.pending, ...going.map(({ id }) => id)])];
    await atOnce(alone, WRITES_AT_ONCE, ({ id, text }) => upload(id, text));
    const rest = going.filter((each) => !alone.includes(each));
    /** Whether a task leaves the one for the other. */
    const goesTo = (one: { id: string; text: string }, other: { id: string; text: string }) => {
      const [stays, had, gets] = [taskIds(one.text), theirsOf(other.id), taskIds(other.text)];
      return [...theirsOf(one.id)].some(
        (task) => !stays.has(task) && gets.has(task) && !had.has(task),
      );
    };
    while (rest.length > 0) {
      // While Drive is full, one that gets a task before the one it comes from (see `upload`).
      const free = wasFull
        ? rest.findIndex((one) => !rest.some((other) => other !== one && goesTo(one, other)))
        : 0;
      for (const { id, text } of rest.splice(Math.max(free, 0), 1)) await upload(id, text);
    }

    // The bookkeeping files, only when they changed.
    for (const [key, entry] of Object.entries(removedFile.removed)) {
      if (now - entry.at > KEEP_REMOVED_MS) delete removedFile.removed[key];
    }
    // D-224 Q5: lists moved into a space here. As those deleted here, recorded first; only with the
    // text this device last synced: what another one changed isn't in the space.
    const movedOut = new Map<string, RemoteFile>();
    for (const [id, { to, due, was, as }] of Object.entries(state.movedOut)) {
      if (due === undefined || due > now || localById.has(id)) continue;
      if (held.has(id) || state.writes[id] || state.replaced[id]) continue;
      const file = remote.get(id);
      if (!file) {
        delete state.movedOut[id];
        continue;
      }
      // Never before the space's provider has it: until then this is the only copy off this device.
      if ((await local.delivered?.(to, as ?? id, due)) !== true) continue;
      if (sha256(await this.readListed(file)) !== was) {
        delete state.movedOut[id];
        continue;
      }
      removedFile.removed[id] = {
        how: 'unsynced',
        at: now,
        device,
        to,
        was,
        ...(as !== undefined && { as }),
      };
      movedOut.set(id, file);
    }
    // D-199: lists deleted here. First what they had is in Drive elsewhere: one that has a task on its
    // way to a list Drive hasn't got it in yet waits. Then it is recorded, and only then the file
    // goes: a missing file with no record reads as taken out of sync on another PC. It may have
    // been edited there meanwhile, or be back here: looked at once more.
    if (deleting.size > 0) {
      const only = await onlyHere(new Set());
      for (const [id, file] of deleting) {
        if ([...taskIds(await bases.get(id))].some((task) => only.has(task))) deleting.delete(id);
        else removedFile.removed[id] = { how: 'deleted', at: now, device, file: file.id };
      }
    }
    const recorded = await writeMeta('removed.json', removedBefore, removedFile, removedFileRemote);
    if (recorded) state.removals = state.removals.filter((id) => !removing.includes(id));
    if (recorded && movedOut.size > 0) {
      const listedNow = new Map((await drive.list(folder.id)).map((file) => [file.id, file]));
      for (const [id, file] of movedOut) {
        const there = listedNow.get(file.id);
        if (there?.revision === file.revision) await drive.trash(there);
        delete state.movedOut[id];
      }
    }
    if (recorded && deleting.size > 0) {
      const listedNow = new Map((await drive.list(folder.id)).map((file) => [file.id, file]));
      for (const [id, file] of deleting) {
        const there = listedNow.get(file.id);
        const item = state.items[id];
        if (!item || (await local.read(id)) !== null) continue;
        if (there && there.revision !== file.revision) {
          setAgain(`${id}: changed in Drive while it was to be deleted`);
          continue;
        }
        state.items[id] = { ...item, trashing: true };
        await this.save();
        if (there) await drive.trash(there);
        delete state.items[id];
        await bases.delete(id);
        delete itemsFile.items[id];
        remote.delete(id);
      }
    }

    // Task times (Q3, Q4): the newer of both sides, clamped; carried into items.json and back here.
    for (const version of versions) {
      const id = version.listId;
      if (notThere.has(id)) continue;
      const mineTimes = localTimes.get(id) ?? new Map<string, TaskTimes>();
      const theirTimes = remoteTimes(id);
      const file = texts.get(id)?.file;
      const limit = file ? file.modifiedTime : now;
      const combined: Record<string, TaskTimes> = {};
      for (const key of new Set([...mineTimes.keys(), ...Object.keys(theirTimes)])) {
        const a = mineTimes.get(key);
        const b = theirTimes[key];
        const ta = Math.min(a?.t ?? 0, now);
        const tt = Math.min(b?.t ?? 0, limit);
        const t = Math.max(ta, tt);
        const cs = [a?.c, b?.c].filter((value): value is number => typeof value === 'number');
        // AGENT-01 (D-185 Q4): who made it comes from the side that saw it first; who changed it
        // last from the side with the later change (none there: the user changed it, so none).
        const first = (a?.c ?? Infinity) <= (b?.c ?? Infinity) ? a : b;
        const cb = first?.cb ?? a?.cb ?? b?.cb;
        const tb = (ta >= tt ? a : b)?.tb;
        combined[key] = {
          // SYNC-02: fields a newer Flint added are carried (Drive's over this PC's).
          ...unknownFields(a, TASK_TIME_KEYS),
          ...unknownFields(b, TASK_TIME_KEYS),
          ...(cs.length > 0 ? { c: Math.min(...cs) } : {}),
          ...(t > 0 ? { t } : {}),
          ...(cb !== undefined ? { cb } : {}),
          ...(tb !== undefined ? { tb } : {}),
        };
      }
      const entry = (itemsFile.items[id] ??= {});
      entry.tasks = combined;
      await local.applyTaskTimes(id, new Map(Object.entries(combined)));
    }

    // Linked files (MEDIA-03): which PC has each, and its size; never in the markdown.
    // Lists to look at for attachments and linked files: what changed, what waits, and every synced
    // list when Drive has attachments this PC hasn't seen (another PC's, uploaded later).
    const unseen = files.some(
      (file) => file.kind === 'attachment' && !state.attachments[file.flintId],
    );
    const touchedLists = new Set([
      ...[...versions, ...copied].map((version) => version.listId),
      ...state.pending,
      ...(unseen ? Object.keys(state.items) : []),
    ]);
    for (const id of touchedLists) {
      if (!state.items[id]) continue;
      const text = merged.texts.get(id) ?? (await local.read(id));
      if (text === null) continue;
      const entry = (itemsFile.items[id] ??= {});
      const before = entry.linked ?? {};
      const linked: Record<string, LinkedFile> = {};
      for (const target of linkedTargets(text)) {
        const size = await local.linkedFileSize(target);
        const known = before[target];
        if (size !== null && (!known || known.device === device)) linked[target] = { device, size };
        else if (known) linked[target] = known;
      }
      if (Object.keys(linked).length > 0) entry.linked = linked;
      else delete entry.linked;
      state.linked[id] = linked;
    }
    // The others, whose text is as it was: a PC sends a list before its details, so those may have
    // come since, or this PC's own have been written over by one that had only seen the list.
    for (const id of Object.keys(state.items)) {
      if (touchedLists.has(id) || deleting.has(id)) continue;
      const own = Object.entries(state.linked[id] ?? {}).filter(
        ([, file]) => file.device === device,
      );
      const linked = { ...Object.fromEntries(own), ...itemsFile.items[id]?.linked };
      if (Object.keys(linked).length > 0) (itemsFile.items[id] ??= {}).linked = linked;
      state.linked[id] = linked;
    }
    for (const id of Object.keys(state.linked)) if (!state.items[id]) delete state.linked[id];

    // Groups (Q3): name and members, three-way against the last synced groups.json.
    const baseGroups = new Map(state.groups.map((group) => [group.id, group]));
    const theirGroups = new Map(groupsFile.groups.map((group) => [group.id, group]));
    const hereGroups = new Map(localGroups.map((group) => [group.id, group]));
    // (With those that arrived in this run: left out, they would read as taken out here by the next.)
    const listsHere = new Set([...localById.keys(), ...out.downloaded]);
    const toWrite: SyncedGroup[] = [];
    const toApply: LocalGroup[] = [];
    const toRemove: string[] = [];
    /** A group as Drive gets it: another PC would take a list that isn't there for taken out. */
    const named = (id: string, lists: readonly string[]): string[] =>
      lists.filter(
        (list) =>
          state.items[list] !== undefined ||
          remote.has(list) ||
          theirGroups.get(id)?.lists.includes(list) === true,
      );
    const changed = (group: LocalGroup | SyncedGroup, base: SyncedGroup): boolean =>
      group.name !== base.name ||
      !(
        sameLists(group.lists, base.lists) ||
        sameLists(named(group.id, group.lists), named(group.id, base.lists))
      );
    // In Drive's order: a PC that shows them in another one never rewrites the file for it.
    for (const id of new Set([...theirGroups.keys(), ...hereGroups.keys()])) {
      const b = baseGroups.get(id);
      const here = hereGroups.get(id);
      const m = here && syncedHere(id) ? here : undefined;
      const t = theirGroups.get(id);
      if (t && !m) {
        if (here) {
          // Stopped or not chosen here: Drive keeps it as it is.
          toWrite.push(t);
        } else if (b && !b.stopped && syncedHere(id) && !changed(t, b)) {
          // Deleted here: deleted in Drive too (its lists stay where they are). Never one that this PC
          // doesn't sync: it isn't missing here (D-202).
        } else {
          toWrite.push(t);
          if (syncedHere(id)) toApply.push(t);
        }
        continue;
      }
      if (m && !t) {
        if (b && !changed(m, b)) toRemove.push(id);
        else toWrite.push({ id, name: m.name, lists: [...m.lists] });
        continue;
      }
      if (!m || !t) continue;
      const name = b && m.name === b.name ? t.name : m.name;
      // One that is in Drive but wasn't on this PC when this run began (stopped, not to be read here,
      // or only arriving now) wasn't taken out of the group here: it couldn't be in it.
      const absent = t.lists.filter(
        (list) =>
          !localById.has(list) &&
          !deleting.has(list) &&
          remote.has(list) &&
          local.elsewhere?.(list) !== true,
      );
      const members = new Set(mergeMembers(b?.lists ?? [], [...m.lists, ...absent], t.lists));
      // Those there first, as each side has them: Drive's order is never written over, nor this PC's.
      const led = (first: readonly string[], second: readonly string[]): string[] =>
        [...new Set([...first, ...second])].filter((list) => members.has(list));
      const merged: SyncedGroup = {
        id,
        name,
        lists: led(t.lists, m.lists),
      };
      // SYNC-02: fields a newer Flint added to Drive's group stay in Drive.
      toWrite.push({ ...t, ...merged });
      // D-183: applied here only when it differs from the group here (its members as this PC has
      // them; lists it doesn't have can't be in its group). Applying an unchanged group on every
      // run told the workspace something changed, which asked for the next run 5 s later, for ever.
      const mergedHere = merged.lists.filter(
        (list) => m.lists.includes(list) || listsHere.has(list),
      );
      if (merged.name !== m.name || !sameLists(mergedHere, m.lists))
        toApply.push({ ...merged, lists: led(m.lists, t.lists) });
    }
    if (toApply.length > 0 || toRemove.length > 0) await local.applyGroups(toApply, toRemove);
    groupsFile.groups = toWrite.map((group) => ({ ...group, lists: named(group.id, group.lists) }));
    if (local.hideWithGroup) {
      const groupsAfter = await local.groups();
      const all = Object.keys(state.items);
      await local.hideWithGroup(
        all.filter((id) => hiddenThere(id, groupsAfter)),
        all,
      );
    }

    // Attachments inside the Flint folder (Q3): text first, then the smallest first; never deleted.
    const attachmentFiles = new Map(
      files.filter((file) => file.kind === 'attachment').map((file) => [file.flintId, file]),
    );
    const needed = new Map<string, string>();
    for (const id of touchedLists) {
      if (!state.items[id]) continue;
      const text = merged.texts.get(id) ?? (await local.read(id));
      if (text !== null) for (const name of attachmentNames(text)) needed.set(name, id);
    }
    const uploads: { name: string; size: number }[] = [];
    const missing: RemoteFile[] = [];
    for (const [name] of needed) {
      const there = attachmentFiles.get(name);
      const size = await local.attachmentSize(name);
      if (there && size === null) {
        missing.push(there);
      } else if (!there && size !== null) {
        uploads.push({ name, size });
      } else if (there) {
        state.attachments[name] = { fileId: there.id, revision: there.revision };
      }
    }
    /** Small ones side by side, then each large one alone. */
    const each = async <T extends { readonly size: number }>(
      all: readonly T[],
      limit: number,
      work: (one: T) => Promise<void>,
    ): Promise<void> => {
      const small = all.filter(({ size }) => size <= LARGE_FILE);
      await atOnce(small, limit, work);
      await atOnce(
        all.filter((one) => !small.includes(one)),
        1,
        work,
      );
    };
    const left = new Set<string>();
    if (!this.attachmentsNow()) {
      const waiting = [
        ...missing.map(({ flintId, size }) => ({ name: flintId, size })),
        ...uploads,
      ];
      for (const { name } of waiting) left.add(name);
      out.heldBack.splice(0, Infinity, ...waiting);
      missing.length = uploads.length = 0;
    }
    const total = missing.reduce((sum, { size }) => sum + size, 0);
    const arrived = new Map<string, number>();
    const came = (name: string, bytes: number): void => {
      arrived.set(name, bytes);
      const sum = [...arrived.values()].reduce((all, each) => all + each, 0);
      this.onShare?.(total > 0 ? sum / total : 1);
    };
    if (missing.length > 0) this.onShare?.(0);
    await each(missing, READS_AT_ONCE, async (there) => {
      const name = there.flintId;
      // (Wi-Fi may be gone since the run began.)
      if (!this.attachmentsNow()) return void left.add(name);
      const content = await drive.read(
        there,
        this.onShare && ((bytes) => came(name, Math.min(bytes, there.size))),
      );
      came(name, there.size);
      await local.writeAttachment(name, content);
      state.attachments[name] = { fileId: there.id, revision: there.revision };
    });
    if (total > 0) this.onShare?.(null);
    uploads.sort((a, b) => a.size - b.size);
    /** They go up only once every text has room. */
    let room = !full;
    await each(uploads, WRITES_AT_ONCE, async ({ name }) => {
      if (!room || !this.attachmentsNow()) return void left.add(name);
      const content = await local.readAttachment(name);
      if (content === null) return;
      try {
        const file = await drive.create(folder.id, 'attachment', name, name, content, device);
        state.attachments[name] = { fileId: file.id, revision: file.revision };
      } catch (error) {
        if (!isFull(error)) throw error;
        room = false;
        left.add(name);
      }
    });
    // Those are tried again on the next runs, once there is room.
    if (!room) out.didNotFit.push(...uploads.filter(({ name }) => left.has(name)));
    state.pending = [...new Set([...left].flatMap((name) => needed.get(name) ?? []))];

    // AGENT-06 (D-185 Q15): Hidden from agents travels with synced lists, notes and groups; per
    // item, the later change wins, on every PC.
    const marksNow = local.agentFlags ? await local.agentFlags() : null;
    if (marksNow && local.applyAgentFlags) {
      const synced = new Set([
        ...Object.keys(state.items),
        ...groupsFile.groups.map((group) => group.id),
      ]);
      const mine = marksNow;
      const theirs = marksThere();
      const adopt: Record<string, AgentFlag> = {};
      for (const id of synced) {
        const here = mine[id];
        const there = theirs[id];
        if (here && (!there || here.at > there.at)) theirs[id] = here;
        else if (there && (!here || there.at > here.at)) adopt[id] = there;
      }
      // One goes with its list or group, by the PC that deleted that. Any other stays: its list may not
      // sync here, or not be there yet (D-204).
      for (const id of Object.keys(theirs)) {
        if (synced.has(id) || remote.has(id) || localById.has(id)) continue;
        if (removedFile.removed[id]?.device === device || baseGroups.has(id)) delete theirs[id];
      }
      if (Object.keys(theirs).length > 0 || itemsFile.agents) itemsFile.agents = theirs;
      if (Object.keys(adopt).length > 0) await local.applyAgentFlags(adopt);
    }
    // NOTE-11 (D-216): which notes are locked travels with them; per note, the later change wins.
    const locksNow = local.lockFlags ? await local.lockFlags() : null;
    if (locksNow && local.applyLockFlags) {
      const theirs = locksThere();
      const adopt: Record<string, LockFlag> = {};
      for (const id of Object.keys(state.items)) {
        const [here, there] = [locksNow[id], theirs[id]];
        if (here && (!there || here.at > there.at)) theirs[id] = here;
        else if (there && (!here || there.at > here.at)) adopt[id] = there;
      }
      for (const id of Object.keys(theirs))
        if (
          !state.items[id] &&
          !remote.has(id) &&
          !localById.has(id) &&
          removedFile.removed[id]?.device === device
        )
          delete theirs[id];
      if (Object.keys(theirs).length > 0 || itemsFile.locks) itemsFile.locks = theirs;
      if (Object.keys(adopt).length > 0) await local.applyLockFlags(adopt);
    }
    // The base of the next group merge only once Drive has it: a group made here whose write was
    // refused would read as deleted there.
    // (Not a hidden group whose mark isn't there: with the next run.)
    const groupsWritten =
      (marked || newGroups.length === 0) &&
      (await writeMeta('groups.json', groupsBefore, groupsFile, groupsFileRemote));
    if (groupsWritten) {
      // Only those of this PC: any other, chosen here later, would read as deleted here (D-202).
      state.groups = groupsFile.groups
        .filter(({ id }) => syncedHere(id))
        .map((group) => ({ ...group, lists: [...group.lists] }));
      for (const file of moreGroups) await drive.trash(file);
    }
    // Lists on their way into a hidden group: until it names them; the device they come from knows
    // when they left it again, or were deleted.
    type Waiting = NonNullable<ItemsFile['hiddenWith']>[string];
    const stillWaits = (list: string, entry: Waiting): boolean => {
      if (entry.device !== device) return true;
      if (!localById.has(list)) return removedFile.removed[list]?.device !== device;
      // (Of a move: this device may never have had the group.)
      if (entry.moved && !groupsNow.some(({ id }) => id === entry.group)) return true;
      return groupsNow.some(({ id, lists }) => lists.includes(list) && markOf(id)?.hidden);
    };
    if (itemsFile.hiddenWith && marksNow) {
      const waits = Object.entries(itemsFile.hiddenWith).filter(
        ([list, entry]) =>
          typeof entry?.group === 'string' &&
          stillWaits(list, entry) &&
          !(groupsWritten && groupsFile.groups.some(({ lists }) => lists.includes(list))),
      );
      if (waits.length > 0) itemsFile.hiddenWith = Object.fromEntries(waits);
      else delete itemsFile.hiddenWith;
    }
    if (marked)
      await writeMeta(
        'items.json',
        itemsBefore,
        itemsFile,
        metaWritten.get('items.json') ?? itemsFileRemote,
      );
    await writeMeta('compat.json', compatBefore, compat, compatFileRemote);

    state.lastSync = now;
    const remoteOnly: RemoteOnlyItem[] = [];
    for (const [id, file] of remote) {
      if (localById.has(id) || state.items[id]) continue;
      remoteOnly.push({
        listId: id,
        name: file.name,
        group: groupsFile.groups.find((group) => group.lists.includes(id))?.id ?? null,
      });
    }
    state.full = full || (wasFull && heldBack);
    return report(full || out.didNotFit.length > 0 ? 'quota' : 'synced', {
      waiting: [...waiting.keys()].map((listId) => ({
        listId,
        name: localById.get(listId)?.name ?? listId,
      })),
      remoteOnly,
      remoteGroups: groupsFile.groups,
      devices: compatDevices(compat),
      driveSync: compat.sync,
      newer,
    });
  }
}

/** For tests and the UI: the conflict callouts a text has (re-exported for convenience). */
export { countConflicts } from './conflict.js';

/** Whether a list text is a task list (used by the service to pick what to show). */
export function isTaskList(text: string): boolean {
  return parseDocument(text).frontmatter?.mode === 'tasks';
}
