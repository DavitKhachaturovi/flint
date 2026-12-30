/**
 * D-190 Q8, Q11 (docs/04 §9): one round of a space's attachments with its `.flintfiles`. Run after
 * the space's text round, on the same lists:
 * - Only attachments the space's lists link take part (`attachments/<name>` links).
 * - The file's revision is asked each round (when anything is linked); when it changed since this
 *   device last synced it, the file is read and its index is what this device knows.
 * - One linked here that the file doesn't hold goes up, merged as a union by name (`writeSafely`,
 *   Q9, with its journal); nothing new here, nothing is written.
 * - An attachment is dropped only by a device that knew it (it was in the file this device last
 *   synced) and whose lists no longer link it: one another member added a moment ago, whose list
 *   hasn't reached this device yet, is never dropped; one dropped and linked again since goes up
 *   again from the device that links it.
 * - At most 100 MB: past that, this device's new attachments stay out, largest first, and stay
 *   only on this PC until there is room (`leftOut`, MEDIA-03's "only on ALEX-PC"); they aren't
 *   offered again until the file changes.
 * - Linked attachments missing here are written from the file, never over an existing file (the
 *   app marks them as from the internet); one that can't be written isn't fetched again until the
 *   file changes.
 * The file comes from other people's Flint and is checked whole before anything is written (Q11).
 */
import { attachmentNames } from '../sync/engine.js';
import {
  FILES_MAX_BYTES,
  FilesArchiveError,
  filesTotal,
  mergeFiles,
  readFilesArchive,
  writeFilesArchive,
  type FilesArchive,
  type SpaceAttachment,
} from './files-archive.js';
import type { LocalSpace } from './space-sync.js';
import type { SpaceStore } from './store.js';
import { windowsKeys } from './untrusted-names.js';
import {
  readPendingWrite,
  writeSafely,
  type PendingWrite,
  type WriteJournal,
} from './write-safely.js';
import { ZipError, type ZipCodec } from './zip.js';

/** The space's `attachments/` folder on this device. */
export interface LocalFiles {
  /** An attachment's size; null when there is none of that name. */
  size(name: string): Promise<number | null>;
  /** An attachment's bytes; null when there is none of that name. */
  read(name: string): Promise<Uint8Array | null>;
  /** Writes an attachment from the space; throws when a file of that name exists. */
  write(name: string, data: Uint8Array): Promise<void>;
}

/** What this device last synced of the `.flintfiles` (local only, app data). */
export interface FilesState {
  readFiles(): Promise<string | null>;
  writeFiles(text: string): Promise<void>;
}

/** A `.flintfiles` of up to 100 MB that can't be read, remembered so that it is loaded only once. */
export interface UnreadableFiles {
  revision: string | null;
  error: unknown;
}

export interface FilesRoundOptions {
  /** Kept by the caller between rounds. */
  readonly unreadable?: UnreadableFiles;
  /** How much of the `.flintfiles` has come, 0 to 1; only while it is loaded. */
  readonly onShare?: (share: number) => void;
  readonly store: SpaceStore;
  /** The space's `.flintfiles` at the provider. */
  readonly fileId: string;
  readonly local: LocalSpace;
  readonly files: LocalFiles;
  readonly state: FilesState;
  readonly codec: ZipCodec;
  /** SHA-256 as hex (the platform's in the app). */
  readonly hash: (data: Uint8Array) => string;
  /** Who adds an attachment, as other members see it (plain text). */
  readonly member: string;
}

export interface FilesRoundReport {
  readonly uploaded: readonly string[];
  readonly downloaded: readonly string[];
  /** New here but past the 100 MB: only on this PC for now. */
  readonly leftOut: readonly string[];
}

interface Synced {
  revision: string | null;
  /** Each attachment's name in the file last synced (by Windows' key) → its name. */
  names: Map<string, string>;
  /** Left out for room, at that revision: not offered again until the file changes. */
  leftOut: Set<string>;
  /** Couldn't be written here, at that revision: not fetched again until the file changes. */
  stuck: Set<string>;
  /** A write whose gap check didn't run (Q9's journal). */
  pending: PendingWrite | null;
}

const keyOf = (name: string): string => windowsKeys(name)[0] ?? name;

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === 'string')
    : [];
}

function readSynced(text: string | null): Synced {
  const synced: Synced = {
    revision: null,
    names: new Map(),
    leftOut: new Set(),
    stuck: new Set(),
    pending: null,
  };
  if (text === null) return synced;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    if (typeof data['revision'] === 'string') synced.revision = data['revision'];
    for (const name of strings(data['names'])) synced.names.set(keyOf(name), name);
    for (const name of strings(data['leftOut'])) synced.leftOut.add(keyOf(name));
    for (const name of strings(data['stuck'])) synced.stuck.add(keyOf(name));
    synced.pending = readPendingWrite(data['pending']);
  } catch {
    // Unreadable: as if never synced (every linked attachment here is offered again).
  }
  return synced;
}

function writeSynced(synced: Synced): string {
  return `${JSON.stringify({
    revision: synced.revision,
    names: [...synced.names.values()].sort(),
    leftOut: [...synced.leftOut].sort(),
    stuck: [...synced.stuck].sort(),
    pending: synced.pending,
  })}\n`;
}

export async function filesRound(options: FilesRoundOptions): Promise<FilesRoundReport> {
  const { store, fileId, local, files, state, codec, hash, member } = options;
  const report = { uploaded: [] as string[], downloaded: [] as string[], leftOut: [] as string[] };
  const lists = await local.lists();
  const linked = new Map<string, string>();
  for (const text of lists.values())
    for (const name of attachmentNames(text)) linked.set(keyOf(name), name);
  const synced = readSynced(await state.readFiles());
  const save = (): Promise<void> => state.writeFiles(writeSynced(synced));
  if (linked.size === 0 && synced.pending === null) return report;

  // Here: which linked attachments this device has (by size: bytes are read only to go up).
  const here = new Map<string, number>();
  for (const [key, name] of linked) {
    const size = await files.size(name);
    if (size !== null) here.set(key, size);
  }

  // What the file holds: as last synced, or read again when it changed since.
  const info = await store.info(fileId);
  const lastSynced = new Map(synced.names);
  let current: FilesArchive | null = null;
  let revision = info.revision;
  if (info.revision !== synced.revision) {
    const { unreadable } = options;
    if (unreadable && unreadable.revision === info.revision) throw unreadable.error;
    const { onShare } = options;
    onShare?.(0);
    const read = await store.read(
      fileId,
      onShare && ((bytes) => onShare(info.size > 0 ? Math.min(1, bytes / info.size) : 1)),
    );
    try {
      current = readFilesArchive(read.content, codec, hash);
    } catch (error) {
      if (unreadable) Object.assign(unreadable, { revision: read.ref.revision, error });
      throw error;
    }
    revision = read.ref.revision;
    synced.leftOut.clear();
    synced.stuck.clear();
  }
  // Something this device knew and no longer links: its next write drops it and makes room.
  if ([...lastSynced.keys()].some((key) => !linked.has(key))) synced.leftOut.clear();
  const currentKeys = current ? new Set([...current.index.keys()].map(keyOf)) : null;
  const holds = (key: string): boolean =>
    currentKeys ? currentKeys.has(key) : lastSynced.has(key);

  // New here: linked, here, not in the file (and not left out for room at this revision).
  const fresh: { name: string; size: number }[] = [];
  for (const [key, size] of here)
    if (!holds(key) && !synced.leftOut.has(key)) fresh.push({ name: linked.get(key) ?? key, size });

  let merged: FilesArchive | null = current;
  if (fresh.length > 0 || synced.pending !== null) {
    // Largest first out until this side's new ones fit on their own (the merge checks the rest).
    fresh.sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : 1));
    const leftOut = new Set<string>();
    let sum = fresh.reduce((total, each) => total + each.size, 0);
    while (sum > FILES_MAX_BYTES) {
      const out = fresh.shift();
      if (!out) break;
      sum -= out.size;
      leftOut.add(out.name);
    }
    const index = new Map<string, SpaceAttachment>();
    const data = new Map<string, Uint8Array>();
    for (const each of fresh) {
      const bytes = await files.read(each.name);
      if (bytes === null) continue;
      const entry: SpaceAttachment = { hash: hash(bytes), size: bytes.length, addedBy: member };
      index.set(each.name, entry);
      data.set(entry.hash, bytes);
    }
    const ours: FilesArchive = { index, data };
    const journal: WriteJournal = {
      read: () => Promise.resolve(synced.pending),
      write: (pending) => {
        synced.pending = pending;
        return save();
      },
    };
    const written = await writeSafely(
      store,
      fileId,
      null,
      writeFilesArchive(ours, codec),
      (_base, mine, theirs) => {
        const a = readFilesArchive(mine, codec, hash);
        const b = readFilesArchive(theirs, codec, hash);
        const union = mergeFiles(a, b);
        const kept = new Map(union.index);
        // Dropped only what this device knew when it last synced and no longer links.
        for (const name of [...kept.keys()]) {
          const key = keyOf(name);
          if (lastSynced.has(key) && !linked.has(key)) kept.delete(name);
        }
        const withData = (): FilesArchive => {
          const used = new Map<string, Uint8Array>();
          for (const entry of kept.values()) {
            const bytes = union.data.get(entry.hash);
            if (bytes) used.set(entry.hash, bytes);
          }
          return { index: kept, data: used };
        };
        // Past 100 MB, this device's new ones wait, largest first.
        const waiting = [...kept]
          .filter(([name]) => ours.index.has(name) && !b.index.has(name))
          .sort(([x, p], [y, q]) => q.size - p.size || (x < y ? -1 : 1));
        let result = withData();
        for (const [name] of waiting) {
          if (filesTotal(result) <= FILES_MAX_BYTES) break;
          kept.delete(name);
          leftOut.add(name);
          result = withData();
        }
        return writeFilesArchive(result, codec);
      },
      {
        journal,
        hash,
        baseless: true,
        unreadable: (error) => error instanceof ZipError || error instanceof FilesArchiveError,
      },
    );
    merged = readFilesArchive(written.content, codec, hash);
    revision = written.ref.revision;
    for (const name of [...leftOut].sort()) {
      if (merged.index.has(name)) continue;
      report.leftOut.push(name);
      synced.leftOut.add(keyOf(name));
    }
    if (written.wrote)
      for (const name of ours.index.keys()) if (merged.index.has(name)) report.uploaded.push(name);
  }

  // Linked attachments missing here that the file holds: fetched (once per revision of the file).
  const missing = [...linked].filter(([key]) => !here.has(key) && !synced.stuck.has(key));
  if (!merged && missing.some(([key]) => lastSynced.has(key))) {
    const read = await store.read(fileId);
    merged = readFilesArchive(read.content, codec, hash);
    revision = read.ref.revision;
  }
  if (merged) {
    const byKey = new Map([...merged.index].map(([name, entry]) => [keyOf(name), entry]));
    for (const [key, name] of missing) {
      const entry = byKey.get(key);
      const bytes = entry ? merged.data.get(entry.hash) : undefined;
      if (!bytes) continue;
      try {
        await files.write(name, bytes);
        report.downloaded.push(name);
      } catch {
        // A file of that name here (in another case or form), or the folder refused it: it stays
        // as it is, and isn't fetched again until the file changes.
        synced.stuck.add(key);
      }
    }
    synced.names = new Map([...merged.index.keys()].map((name) => [keyOf(name), name]));
  }
  synced.revision = revision;
  await save();
  return report;
}
