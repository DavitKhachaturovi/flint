/**
 * D-190 Q8, Q11 (docs/04 §9): `.flintfiles`, a space's attachments as one zip, written only when
 * they change. `index.json` lists each attachment by its file name (what lists link) with the
 * SHA-256 of its bytes, its size and who added it: `{ "flint": 1, "files": { "20260310-ab12.png":
 * { "hash": "<sha-256>", "size": 1234, "addedBy": "<member>" } } }`; the bytes are stored once per
 * content, as an entry named by that hash (two names with the same bytes share it: the review of
 * S2's app side). Two members adding pictures at once merge as a union, never a conflict; an
 * attachment no list links any more is dropped at the next write; at most 100 MB in all. It comes
 * from other people's Flint, so it is checked whole before anything is written (Q11): every
 * entry's bytes hash to its name, each listed hash has its entry and each entry is listed, sizes
 * match, names are plain attachment file names (no folders, no `..`, nothing starting with a dot,
 * no reserved names), no two files share a name, and the limits hold. Written attachments get
 * Mark-of-the-Web in the app (`Zone.Identifier`, ZoneId=3).
 */
import { isSafeAttachmentName, isSafeLabel, windowsKeys } from './untrusted-names.js';
import { encodeUtf8 } from '../sync/utf8.js';
import { sha256 } from './sha256.js';
import { readZip, strictUtf8, writeZip, ZipError, type ZipCodec, type ZipProblem } from './zip.js';

/** At most 100 MB of attachments (D-190 Q8) and 10,000 of them. */
export const FILES_LIMITS = { maxEntries: 10_001, maxTotal: 100 * 1024 * 1024 + 4 * 1024 * 1024 };
export const FILES_MAX_BYTES = 100 * 1024 * 1024;

export interface SpaceAttachment {
  /** The SHA-256 of its bytes (the archive entry holding them). */
  readonly hash: string;
  readonly size: number;
  /** The member who added it. */
  readonly addedBy: string;
}

export interface FilesArchive {
  /** By file name in `attachments/` (what lists link). */
  readonly index: ReadonlyMap<string, SpaceAttachment>;
  /** The bytes, once per content, by hash. */
  readonly data: ReadonlyMap<string, Uint8Array>;
}

export type FilesProblem =
  ZipProblem | 'no-index' | 'bad-index' | 'hash-mismatch' | 'missing' | 'name-clash' | 'too-big';

export class FilesArchiveError extends Error {
  readonly problem: FilesProblem;

  constructor(problem: FilesProblem, message: string = problem) {
    super(message);
    this.name = 'FilesArchiveError';
    this.problem = problem;
  }
}

const HASH = /^[0-9a-f]{64}$/;

/** Whether this is a plain attachment file name Flint would write in `attachments/`. */
export function isAttachmentName(name: string): boolean {
  return isSafeAttachmentName(name);
}

/** One key per file Windows would see: its upper-case form (how NTFS compares). */
const fileKey = (name: string): string => windowsKeys(name)[0] ?? name;

function readIndex(text: string): Map<string, SpaceAttachment> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new FilesArchiveError('bad-index');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data))
    throw new FilesArchiveError('bad-index');
  const record = data as Record<string, unknown>;
  const files = record['files'];
  if (record['flint'] !== 1 || typeof files !== 'object' || files === null || Array.isArray(files))
    throw new FilesArchiveError('bad-index');
  const out = new Map<string, SpaceAttachment>();
  const names = new Set<string>();
  if (Object.keys(files).length >= FILES_LIMITS.maxEntries) throw new FilesArchiveError('too-many');
  for (const [name, value] of Object.entries(files as Record<string, unknown>)) {
    if (!isAttachmentName(name)) throw new FilesArchiveError('bad-name', name);
    if (typeof value !== 'object' || value === null) throw new FilesArchiveError('bad-index', name);
    const { hash, size, addedBy } = value as Record<string, unknown>;
    if (typeof hash !== 'string' || !HASH.test(hash))
      throw new FilesArchiveError('bad-index', name);
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0)
      throw new FilesArchiveError('bad-index', name);
    if (typeof addedBy !== 'string' || !isSafeLabel(addedBy))
      throw new FilesArchiveError('bad-index', name);
    if (windowsKeys(name).some((key) => names.has(key)))
      throw new FilesArchiveError('name-clash', name);
    for (const key of windowsKeys(name)) names.add(key);
    out.set(name, { hash, size, addedBy });
  }
  return out;
}

/** The bytes' total: each content once. */
export function filesTotal(archive: FilesArchive): number {
  let total = 0;
  for (const bytes of archive.data.values()) total += bytes.length;
  return total;
}

/** A `.flintfiles`'s content, checked (Q11). Throws `FilesArchiveError`. */
export function readFilesArchive(
  bytes: Uint8Array,
  codec: ZipCodec,
  /** SHA-256 as hex: core's by default; the app passes the platform's (pure JavaScript takes seconds on 100 MB). */
  hash: (data: Uint8Array) => string = sha256,
): FilesArchive {
  let entries;
  try {
    entries = readZip(bytes, codec, FILES_LIMITS);
  } catch (error) {
    if (error instanceof ZipError) throw new FilesArchiveError(error.problem, error.message);
    throw error;
  }
  const indexEntry = entries.find((entry) => entry.name === 'index.json');
  if (!indexEntry) throw new FilesArchiveError('no-index');
  let indexText: string;
  try {
    indexText = strictUtf8(indexEntry.data);
  } catch {
    throw new FilesArchiveError('bad-index');
  }
  const index = readIndex(indexText);
  const listed = new Map<string, number>();
  for (const entry of index.values()) {
    const size = listed.get(entry.hash);
    if (size !== undefined && size !== entry.size)
      throw new FilesArchiveError('bad-index', entry.hash);
    listed.set(entry.hash, entry.size);
  }
  const data = new Map<string, Uint8Array>();
  let total = 0;
  for (const entry of entries) {
    if (entry === indexEntry) continue;
    if (!HASH.test(entry.name)) throw new FilesArchiveError('bad-name', entry.name);
    const size = listed.get(entry.name);
    if (size === undefined) throw new FilesArchiveError('missing', entry.name);
    if (size !== entry.data.length || hash(entry.data) !== entry.name)
      throw new FilesArchiveError('hash-mismatch', entry.name);
    total += entry.data.length;
    data.set(entry.name, entry.data);
  }
  if (total > FILES_MAX_BYTES) throw new FilesArchiveError('too-big');
  for (const each of listed.keys())
    if (!data.has(each)) throw new FilesArchiveError('missing', each);
  return { index, data };
}

/** The `.flintfiles` for these attachments. Throws `too-big` past 100 MB. */
export function writeFilesArchive(
  archive: FilesArchive,
  codec: Pick<ZipCodec, 'deflate'>,
): Uint8Array {
  const names = [...archive.index.keys()].sort();
  const files: Record<string, SpaceAttachment> = Object.create(null) as Record<
    string,
    SpaceAttachment
  >;
  const taken = new Set<string>();
  const used = new Map<string, Uint8Array>();
  for (const name of names) {
    const entry = archive.index.get(name);
    const data = entry ? archive.data.get(entry.hash) : undefined;
    if (!entry || !data) throw new FilesArchiveError('missing', name);
    if (!isAttachmentName(name)) throw new FilesArchiveError('bad-name', name);
    if (windowsKeys(name).some((key) => taken.has(key)))
      throw new FilesArchiveError('name-clash', name);
    for (const key of windowsKeys(name)) taken.add(key);
    used.set(entry.hash, data);
    files[name] = { hash: entry.hash, size: data.length, addedBy: entry.addedBy };
  }
  // Never a file the other members would refuse (the Q11 review's L4).
  if (used.size + 1 > FILES_LIMITS.maxEntries || names.length >= FILES_LIMITS.maxEntries)
    throw new FilesArchiveError('too-many');
  let total = 0;
  for (const data of used.values()) total += data.length;
  if (total > FILES_MAX_BYTES) throw new FilesArchiveError('too-big');
  const hashes = [...used.keys()].sort();
  return writeZip(
    [
      { name: 'index.json', data: encodeUtf8(`${JSON.stringify({ flint: 1, files }, null, 2)}\n`) },
      ...hashes.map((each) => ({ name: each, data: used.get(each) ?? new Uint8Array() })),
    ],
    codec,
  );
}

/** An attachment as an archive entry: its listing (with its bytes' hash). */
export function attachmentEntry(
  data: Uint8Array,
  addedBy: string,
  hash: (data: Uint8Array) => string = sha256,
): SpaceAttachment {
  return { hash: hash(data), size: data.length, addedBy };
}

/** Only the bytes some name still lists. */
function withUsedData(
  index: Map<string, SpaceAttachment>,
  ...sources: ReadonlyMap<string, Uint8Array>[]
): FilesArchive {
  const data = new Map<string, Uint8Array>();
  for (const entry of index.values())
    for (const source of sources) {
      const bytes = source.get(entry.hash);
      if (bytes) {
        data.set(entry.hash, bytes);
        break;
      }
    }
  return { index, data };
}

/**
 * Two members' attachments as one: a union by name. Two different files of one name (which
 * Flint's time-and-random names make all but impossible), or two names Windows sees as one, keep
 * the one whose hash, then name, sorts first: the same on every device.
 */
export function mergeFiles(a: FilesArchive, b: FilesArchive): FilesArchive {
  const candidates = [...a.index, ...b.index].sort(([x, p], [y, q]) =>
    p.hash < q.hash ? -1 : p.hash > q.hash ? 1 : x < y ? -1 : x > y ? 1 : 0,
  );
  const index = new Map<string, SpaceAttachment>();
  const taken = new Set<string>();
  for (const [name, entry] of candidates) {
    const key = fileKey(name);
    if (taken.has(key)) continue;
    if (!a.data.has(entry.hash) && !b.data.has(entry.hash)) continue;
    taken.add(key);
    index.set(name, entry);
  }
  return withUsedData(index, a.data, b.data);
}

/** Without the attachments no list or note links any more (their file names). */
export function pruneFiles(archive: FilesArchive, linked: ReadonlySet<string>): FilesArchive {
  // Linked in any case or Unicode form: Windows opens the same file for either.
  const keys = new Set([...linked].map(fileKey));
  const index = new Map<string, SpaceAttachment>();
  for (const [name, entry] of archive.index) if (keys.has(fileKey(name))) index.set(name, entry);
  return withUsedData(index, archive.data);
}
