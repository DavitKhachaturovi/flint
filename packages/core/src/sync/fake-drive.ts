/**
 * An in-memory Google Drive for sync's tests (SYNC-01, D-161, docs/05 §5): unit tests run the
 * engine against it, and test runs of the app use it in place of Google (no network at all).
 * Several PCs can share one, with their own clocks; problems can be injected.
 */
import {
  DriveError,
  type Drive,
  type RemoteFile,
  type RemoteFolder,
  type RemoteVersion,
} from './drive.js';
import { decodeUtf8 } from './utf8.js';

interface Stored {
  file: RemoteFile;
  content: Uint8Array;
  folder: string;
  trashed: boolean;
  /** Contents written, for a revision like OneDrive's. */
  writes: number;
  /** Every content it had, oldest first. */
  versions: (RemoteVersion & { readonly content: Uint8Array })[];
}

function checksum(content: Uint8Array): string {
  // FNV-1a over the bytes: enough to tell contents apart in tests.
  let value = 0x811c9dc5;
  for (const byte of content) {
    value ^= byte;
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, '0');
}

export class FakeDrive {
  /**
   * Whose rules a new one follows. OneDrive's (measured, D-197): a revision is a number per write,
   * not a checksum; a list's file has a version more from the start (its mark); a name is taken once
   * per folder; a file in the trash can't be read, only put back; nothing says which PC wrote.
   */
  static like: 'google' | 'onedrive' | 'organisation' = 'google';
  private readonly one = FakeDrive.like !== 'google';
  /** An organisation's OneDrive: as a personal one, but nothing comes out of its trash (D-222). */
  private readonly keepsTrash = FakeDrive.like === 'organisation';

  /** One with OneDrive's rules, whatever others follow. */
  static oneDrive(): FakeDrive {
    const { like } = FakeDrive;
    FakeDrive.like = 'onedrive';
    try {
      return new FakeDrive();
    } finally {
      FakeDrive.like = like;
    }
  }
  private readonly files = new Map<string, Stored>();
  private readonly folders = new Map<
    string,
    { name: string; trashed: boolean; deleted: boolean }
  >();
  private counter = 0;
  /** Google's clock (ms). */
  clock = Date.UTC(2026, 2, 10, 9, 0);
  /** Bytes left; Infinity by default. */
  quota = Number.POSITIVE_INFINITY;
  offline = false;
  /**
   * Whether a file in the trash still gives its versions. Drive's guides say that such a file can be
   * accessed until it is deleted for good, and nothing of its versions.
   */
  trashedVersions = true;
  /** What it answers when it doesn't. */
  refusal: 403 | 404 = 403;
  /** How many of a file's newest versions Drive's list lacks (it may lag). */
  behind = 0;
  signedOut = false;
  /** Called before every write; a test can change Drive in between (a race with another PC). */
  beforeWrite: ((file: RemoteFile) => void) | null = null;
  /**
   * Called between a write's revision check and its landing (Drive has no conditional write): what
   * another PC writes here is replaced by the write under way (D-190 Q9).
   */
  gap: ((file: RemoteFile, device: string) => Promise<void>) | null = null;
  /** Called once a write landed, before it is answered. */
  landed: ((file: RemoteFile, device: string) => Promise<void>) | null = null;
  /** Requests made, for tests that count them. */
  readonly calls: string[] = [];

  private next(prefix: string): string {
    this.counter++;
    // (No two Drives share an ID.)
    return `${this.one ? 'one-' : ''}${prefix}${this.counter}`;
  }

  private check(call: string): void {
    this.calls.push(call);
    if (this.offline) throw new DriveError('offline');
    if (this.signedOut) throw new DriveError('auth');
  }

  /** Runs a call as a request would: asynchronously, its errors as rejections. */
  private later<T>(call: () => T): Promise<T> {
    return Promise.resolve().then(call);
  }

  /** A view of this Drive as one PC sees it. */
  as(): Drive {
    return {
      folder: (knownId, name) => this.later(() => this.folder(knownId, name)),
      list: (folderId) => this.later(() => this.list(folderId)),
      read: (file) => this.later(() => this.read(file)),
      ...(!this.one && { holds: (file, content) => file.revision === checksum(content) }),
      create: (folderId, kind, name, flintId, content, device) =>
        this.later(() => this.create(folderId, kind, name, flintId, content, device)),
      update: async (file, content, options) => {
        await Promise.resolve();
        this.checkUpdate(file, options.expect);
        if (content) await this.gap?.(file, options.device);
        const written = this.land(file, content, options);
        if (content) await this.landed?.(written, options.device);
        return written;
      },
      versions: (file) => this.later(() => this.versions(file)),
      readVersion: (file, version) => this.later(() => this.readVersion(file, version)),
      trash: (file) => this.later(() => this.trash(file)),
      ...(this.one && { restore: (file) => this.later(() => this.restore(file)) }),
    };
  }

  private placed(name: string): string {
    if (!this.one) return `My Drive › ${name}`;
    return `My files › Apps › Flint${name === 'Flint' ? '' : ` › ${name}`}`;
  }

  folder(knownId: string | null, name: string): RemoteFolder {
    this.check('folder');
    if (knownId !== null) {
      const known = this.folders.get(knownId);
      if (!known || known.trashed || known.deleted) throw new DriveError('folder-gone');
      return { id: knownId, path: this.placed(known.name) };
    }
    // drive.file: only folders this app created are visible; reuse one with this name.
    for (const [id, folder] of this.folders) {
      if (folder.name === name && !folder.trashed && !folder.deleted)
        return { id, path: this.placed(name) };
    }
    const id = this.next('folder-');
    this.folders.set(id, { name, trashed: false, deleted: false });
    return { id, path: this.placed(name) };
  }

  /** A file as Drive answers it: with the version it holds (`headRevisionId`). */
  private answer(stored: Stored): RemoteFile {
    const version = stored.versions.at(-1)?.id;
    return version === undefined ? stored.file : { ...stored.file, version };
  }

  list(folderId: string): RemoteFile[] {
    this.check('list');
    const folder = this.folders.get(folderId);
    if (!folder || folder.trashed || folder.deleted) throw new DriveError('folder-gone');
    return [...this.files.values()]
      .filter((stored) => stored.folder === folderId && !stored.trashed)
      .map((stored) => this.answer(stored));
  }

  read(file: Pick<RemoteFile, 'id'>): Uint8Array {
    this.check('read');
    // One in the trash can be read until it is deleted for good (Drive's guide "Trash or delete").
    const stored = this.files.get(file.id);
    if (!stored || (this.one && stored.trashed))
      throw new DriveError('other', `Drive answered 404: no file ${file.id}`);
    return stored.content.slice();
  }

  private restore(file: Pick<RemoteFile, 'id'>): RemoteFile | null {
    this.check('restore');
    const stored = this.files.get(file.id);
    if (!stored || (this.keepsTrash && stored.trashed)) return null;
    stored.trashed = false;
    return this.answer(stored);
  }

  private tag(id: string, content: Uint8Array, writes: number): string {
    return this.one ? `"c:{${id}},${writes}"` : checksum(content);
  }

  /** OneDrive: a name taken in the folder gets a number; Google takes any. */
  private free(name: string, folder: string, kind: RemoteFile['kind'], self = ''): string {
    const taken = (wanted: string): boolean =>
      [...this.files].some(
        ([id, stored]) =>
          id !== self &&
          !stored.trashed &&
          stored.folder === folder &&
          stored.file.kind === kind &&
          stored.file.name.toLowerCase() === wanted.toLowerCase(),
      );
    if (!this.one || !taken(name)) return name;
    if (kind !== 'list') throw new DriveError('changed', 'one of that name was just made');
    let number = 1;
    while (taken(`${name} ${number}`)) number++;
    return `${name} ${number}`;
  }

  private used(): number {
    let total = 0;
    for (const stored of this.files.values()) if (!stored.trashed) total += stored.content.length;
    return total;
  }

  create(
    folderId: string,
    kind: RemoteFile['kind'],
    name: string,
    flintId: string,
    content: Uint8Array,
    device: string,
  ): RemoteFile {
    this.check('create');
    if (this.used() + content.length > this.quota) throw new DriveError('quota');
    const id = this.next('file-');
    const file: RemoteFile = {
      id,
      name: this.free(name, folderId, kind),
      kind,
      flintId,
      revision: this.tag(id, content, 1),
      size: content.length,
      modifiedTime: this.clock,
      // (Told apart also while the clock stands: one made later is never the older one.)
      ...(!this.one && { created: this.clock + this.counter / 1000 }),
      device: this.one ? null : device,
    };
    this.beforeWrite?.(file);
    this.files.set(file.id, {
      file,
      content: content.slice(),
      folder: folderId,
      trashed: false,
      writes: 1,
      versions: [
        this.version(file, content),
        ...(this.one && kind === 'list' ? [this.version(file, content)] : []),
      ],
    });
    return this.answer(this.files.get(file.id) as Stored);
  }

  private version(file: RemoteFile, content: Uint8Array): Stored['versions'][number] {
    return {
      id: this.next('version-'),
      revision: file.revision,
      modifiedTime: file.modifiedTime,
      content: content.slice(),
    };
  }

  private withVersions(file: RemoteFile): Stored {
    const stored = this.files.get(file.id);
    if (!stored) throw new DriveError('other', `Drive answered 404: no file ${file.id}`);
    if (stored.trashed && (this.one || !this.trashedVersions))
      throw new DriveError(
        'other',
        `Drive answered ${this.one ? 404 : this.refusal}: ${file.id} is in the trash`,
      );
    return stored;
  }

  versions(file: RemoteFile): RemoteVersion[] {
    this.check('versions');
    const stored = this.withVersions(file);
    const listed = stored.versions.slice(0, stored.versions.length - this.behind);
    return listed.map(({ id, revision, modifiedTime }) => ({
      id,
      revision,
      modifiedTime,
    }));
  }

  readVersion(file: RemoteFile, version: string): Uint8Array {
    this.check('readVersion');
    const found = this.withVersions(file).versions.find((each) => each.id === version);
    if (!found) throw new DriveError('other', `Drive answered 404: no version ${version}`);
    return found.content.slice();
  }

  update(
    file: RemoteFile,
    content: Uint8Array | null,
    options: { readonly name?: string; readonly device: string; readonly expect?: string },
  ): RemoteFile {
    this.checkUpdate(file, options.expect);
    return this.land(file, content, options);
  }

  private checkUpdate(file: RemoteFile, expect: string | undefined): void {
    this.check('update');
    const stored = this.files.get(file.id);
    if (!stored || stored.trashed) throw new DriveError('other', `no file ${file.id}`);
    this.beforeWrite?.(stored.file);
    if (expect !== undefined && this.files.get(file.id)?.file.revision !== expect)
      throw new DriveError('changed');
  }

  private land(
    file: RemoteFile,
    content: Uint8Array | null,
    options: { readonly name?: string; readonly device: string },
  ): RemoteFile {
    const current = this.files.get(file.id);
    if (!current || current.trashed) throw new DriveError('other', `no file ${file.id}`);
    const next = content ?? current.content;
    if (content && this.used() - current.content.length + content.length > this.quota) {
      throw new DriveError('quota');
    }
    const writes = current.writes + (content ? 1 : 0);
    const updated: RemoteFile = {
      ...current.file,
      name:
        options.name === undefined
          ? current.file.name
          : this.free(options.name, current.folder, current.file.kind, file.id),
      revision: this.tag(file.id, next, writes),
      size: next.length,
      modifiedTime: content ? this.clock : current.file.modifiedTime,
      device: content && !this.one ? options.device : current.file.device,
    };
    this.files.set(file.id, {
      ...current,
      writes,
      file: updated,
      content: next.slice(),
      versions: content ? [...current.versions, this.version(updated, next)] : current.versions,
    });
    return this.answer(this.files.get(file.id) as Stored);
  }

  trash(file: RemoteFile): void {
    this.check('trash');
    const stored = this.files.get(file.id);
    if (stored) stored.trashed = true;
  }

  // Test helpers: what a person could do in Drive itself.

  /** The files of the (first) folder by name, for assertions. */
  contents(kind: RemoteFile['kind'] = 'list'): Map<string, string> {
    const out = new Map<string, string>();
    for (const stored of this.files.values()) {
      if (stored.trashed || stored.file.kind !== kind) continue;
      out.set(stored.file.name, decodeUtf8(stored.content));
    }
    return out;
  }

  /** Every file's name, in the order made (two files can have one name, as in Drive). */
  names(): string[] {
    return [...this.files.values()]
      .filter((stored) => !stored.trashed)
      .map((stored) => stored.file.name);
  }

  fileNamed(name: string): RemoteFile | undefined {
    for (const stored of this.files.values())
      if (!stored.trashed && stored.file.name === name) return stored.file;
    return undefined;
  }

  isTrashed(id: string): boolean {
    return this.files.get(id)?.trashed === true;
  }

  /** Empty trash, in Drive itself (or 30 days later). */
  emptyTrash(): void {
    for (const [id, stored] of this.files) if (stored.trashed) this.files.delete(id);
  }

  /** Trashes a file as the Drive website would (no record in removed.json). */
  trashInDrive(name: string): void {
    const file = this.fileNamed(name);
    const stored = file && this.files.get(file.id);
    if (stored) stored.trashed = true;
  }

  trashFolder(id: string): void {
    const folder = this.folders.get(id);
    if (folder) folder.trashed = true;
  }

  restoreFolder(id: string): void {
    const folder = this.folders.get(id);
    if (folder) folder.trashed = false;
  }

  renameFolder(id: string, name: string): void {
    const folder = this.folders.get(id);
    if (folder) folder.name = name;
  }
}
