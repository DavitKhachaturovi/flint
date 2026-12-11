/**
 * D-190 Q8, Q11 (docs/04 §9): one round of a space's attachments with its `.flintfiles`. Run after
 * the space's text round, on the same lists:
 * - Only attachments the space's lists link take part (`attachments/<name>` links).
 * - One linked here that the file didn't have when this device last synced it (by name: Flint
 *   never rewrites an attachment) goes up, merged as a union by hash (`writeSafely`, Q9). Nothing
 *   new here: nothing is written, and the provider is asked only when a linked attachment is
 *   missing here and the file changed since this device last read it.
 * - An attachment is dropped only by a device that knew it (it was in the file it last synced)
 *   and whose lists no longer link it: one another member added a moment ago, whose list hasn't
 *   reached this device yet, is never dropped.
 * - At most 100 MB: past that, this device's new attachments stay out, largest first, and stay
 *   only on this PC until there is room (`leftOut`, MEDIA-03's "only on ALEX-PC").
 * - Linked attachments missing here are written from the file, never over an existing file (the
 *   app marks them as from the internet).
 * The file comes from other people's Flint and is checked whole before anything is written (Q11).
 */
import { attachmentNames } from '../sync/engine.js';
import {
  FILES_MAX_BYTES,
  mergeFiles,
  readFilesArchive,
  writeFilesArchive,
  type FilesArchive,
  type SpaceAttachment,
} from './files-archive.js';
import type { LocalSpace } from './space-sync.js';
import type { SpaceStore } from './store.js';
import { windowsKeys } from './untrusted-names.js';
import { writeSafely } from './write-safely.js';
import type { ZipCodec } from './zip.js';

/** The space's `attachments/` folder on this device. */
export interface LocalFiles {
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

export interface FilesRoundOptions {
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
  /** Hash → name of each attachment in the file last synced. */
  index: Map<string, string>;
}

const keyOf = (name: string): string => windowsKeys(name)[0] ?? name;

function readSynced(text: string | null): Synced {
  const synced: Synced = { revision: null, index: new Map() };
  if (text === null) return synced;
  try {
    const data = JSON.parse(text) as { revision?: unknown; index?: unknown };
    if (typeof data.revision === 'string') synced.revision = data.revision;
    if (typeof data.index === 'object' && data.index !== null)
      for (const [hash, name] of Object.entries(data.index as Record<string, unknown>))
        if (typeof name === 'string') synced.index.set(hash, name);
  } catch {
    // Unreadable: as if never synced (every linked attachment here is offered again).
  }
  return synced;
}

function writeSynced(revision: string, archive: FilesArchive): string {
  const index: Record<string, string> = {};
  for (const [hash, entry] of [...archive.index].sort(([a], [b]) => (a < b ? -1 : 1)))
    index[hash] = entry.name;
  return `${JSON.stringify({ revision, index })}\n`;
}

const total = (archive: FilesArchive): number =>
  [...archive.index.values()].reduce((sum, entry) => sum + entry.size, 0);

export async function filesRound(options: FilesRoundOptions): Promise<FilesRoundReport> {
  const { store, fileId, local, files, state, codec, hash, member } = options;
  const lists = await local.lists();
  const linked = new Map<string, string>();
  for (const text of lists.values())
    for (const name of attachmentNames(text)) linked.set(keyOf(name), name);
  const synced = readSynced(await state.readFiles());
  const knownNames = new Set([...synced.index.values()].map(keyOf));

  // This side: linked attachments here; the new ones (not in the file last synced) go up.
  const fresh: { hash: string; entry: SpaceAttachment; data: Uint8Array }[] = [];
  const missing: string[] = [];
  for (const [key, name] of linked) {
    const data = await files.read(name);
    if (data === null) missing.push(name);
    else if (!knownNames.has(key))
      fresh.push({ hash: hash(data), entry: { name, size: data.length, addedBy: member }, data });
  }

  const report = { uploaded: [] as string[], downloaded: [] as string[], leftOut: [] as string[] };
  let merged: FilesArchive;
  let revision: string;
  if (fresh.length > 0) {
    const ours: FilesArchive = {
      index: new Map(fresh.map((each) => [each.hash, each.entry])),
      data: new Map(fresh.map((each) => [each.hash, each.data])),
    };
    const oursOnly = new Set(ours.index.keys());
    const leftOut = new Set<string>();
    const written = await writeSafely(
      store,
      fileId,
      null,
      writeFilesArchive(ours, codec),
      (_base, mine, theirs) => {
        const a = readFilesArchive(mine, codec, hash);
        const b = readFilesArchive(theirs, codec, hash);
        const union = mergeFiles(a, b);
        const index = new Map(union.index);
        const data = new Map(union.data);
        // Dropped only what this device knew and no longer links.
        for (const [each, name] of synced.index)
          if (!linked.has(keyOf(name))) {
            index.delete(each);
            data.delete(each);
          }
        // Past 100 MB, this device's new ones wait, largest first.
        const kept: FilesArchive = { index, data };
        const waiting = [...index]
          .filter(([each]) => oursOnly.has(each) && !b.index.has(each))
          .sort(([, x], [, y]) => y.size - x.size || (x.name < y.name ? -1 : 1));
        for (const [each, entry] of waiting) {
          if (total(kept) <= FILES_MAX_BYTES) break;
          index.delete(each);
          data.delete(each);
          leftOut.add(entry.name);
        }
        return writeFilesArchive(kept, codec);
      },
    );
    merged = readFilesArchive(written.content, codec, hash);
    revision = written.ref.revision;
    report.leftOut.push(...[...leftOut].sort());
    for (const each of fresh)
      if (merged.index.has(each.hash) && written.wrote) report.uploaded.push(each.entry.name);
  } else {
    if (missing.length === 0) return { ...report };
    // Something linked is missing here: read the file only if it changed since last read.
    // Unchanged since last read and none of them in it then: nothing to fetch. One that was in it
    // (linked here only since) is fetched whether the file changed or not.
    const known = missing.some((name) => knownNames.has(keyOf(name)));
    const info = await store.info(fileId);
    if (!known && info.revision === synced.revision) return { ...report };
    const read = await store.read(fileId);
    merged = readFilesArchive(read.content, codec, hash);
    revision = read.ref.revision;
  }

  // Linked attachments missing here, from the file (never over an existing file).
  const byName = new Map<string, string>();
  for (const [each, entry] of merged.index) byName.set(keyOf(entry.name), each);
  for (const name of missing) {
    const each = byName.get(keyOf(name));
    const data = each === undefined ? undefined : merged.data.get(each);
    if (data === undefined) continue;
    try {
      await files.write(name, data);
      report.downloaded.push(name);
    } catch {
      // A file of that name appeared meanwhile: it stays; the next round sees it.
    }
  }
  await state.writeFiles(writeSynced(revision, merged));
  return report;
}
