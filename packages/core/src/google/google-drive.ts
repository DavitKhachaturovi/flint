/**
 * Google Drive through its REST API (SYNC-01, D-161, docs/05 §5): the `Drive` the sync engine
 * works against. Lists live in the Flint folder itself, attachments in `attachments/`, sync's
 * bookkeeping in `.flint-sync/`; every file Flint makes carries `appProperties` (kind, Flint ID,
 * the PC that wrote it), so nothing is matched by name alone. Requests go through sync's own
 * session (`fetch`), with the access token from `token()`.
 */
import { FILES_MIME_TYPE, MINE_MIME_TYPE, SPACE_MIME_TYPE } from '../spaces/index.js';
import {
  DriveError,
  metaOf,
  readMoved,
  type CompatFile,
  type Drive,
  type RemoteFile,
  type RemoteFolder,
  type RemoteVersion,
} from '../sync/index.js';
import { decodeUtf8, encodeUtf8 } from '../sync/utf8.js';
import {
  bytesOf,
  type HttpFetch,
  type HttpRequest,
  type HttpResponse,
  type OnBytes,
} from './http.js';
import { RequestPace, retryAfter } from './request-pace.js';

/** What every platform Flint runs on has beside the language (core has no DOM and no Node types). */
declare class URLSearchParams {
  constructor(values: Record<string, string>);
  toString(): string;
}
declare const setTimeout: (run: () => void, ms: number) => unknown;

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const FILE_FIELDS =
  'id,name,mimeType,trashed,parents,appProperties,md5Checksum,headRevisionId,size,modifiedTime,createdTime';
const SIMPLE_LIMIT = 5 * 1024 * 1024;
const SUBFOLDERS = { attachment: 'attachments', meta: '.flint-sync' } as const;

interface ApiFile {
  id: string;
  name: string;
  mimeType?: string;
  trashed?: boolean;
  parents?: string[];
  appProperties?: Record<string, string>;
  md5Checksum?: string;
  headRevisionId?: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
}

/** Requests tried again while Drive is busy, and how long each wait may be. */
const TRIES = 4;
const LONGEST_WAIT_MS = 30_000;
/** After that many the cheap question is given up for the account (until Flint starts again). */
const MISLED = 5;
/** After a folder is made: how often it is looked for, for how long at least, and at most. */
const LOOK_EVERY_MS = 1_500;
const LOOK_FOR_MS = 3_000;
const LOOK_AT_MOST_MS = 12_000;
/** How long the names of the folders above are taken for the same (they are only shown). */
const PATH_FOR_MS = 10 * 60_000;

/** What tells Flint's folders from others of their name. */
type FolderMark = 'flintFolder' | 'flintSpaces';

/** By Drive's own clock, the ID deciding between two of the same moment: alike on every PC. */
const olderFirst = (one: ApiFile, other: ApiFile): number =>
  (Date.parse(one.createdTime ?? '') || 0) - (Date.parse(other.createdTime ?? '') || 0) ||
  (one.id < other.id ? -1 : one.id > other.id ? 1 : 0);

export interface GoogleDriveOptions {
  readonly fetch: HttpFetch;
  /**
   * A content's MD5, as lower-case hex: each app its fastest, as `holds` asks for whole attachments
   * and answers at once (D-199).
   */
  readonly md5: (content: Uint8Array) => string;
  /** A valid access token (refreshed when needed); `fresh`: the last one was refused. */
  readonly token: (fresh: boolean) => Promise<string>;
  readonly pace?: RequestPace;
  readonly wait?: (ms: number) => Promise<void>;
}

export class GoogleDrive implements Drive {
  private readonly fetch: HttpFetch;
  private readonly md5: (content: Uint8Array) => string;
  private readonly token: (fresh: boolean) => Promise<string>;
  /** Subfolder IDs per sync folder and kind. */
  private readonly subfolders = new Map<string, string>();
  /** Subfolders being looked for or made, so that files made side by side share one. */
  private readonly making = new Map<string, Promise<string>>();
  private readonly pace: RequestPace;
  private readonly wait: (ms: number) => Promise<void>;
  /** The sync folder this PC made, until it is known to have files in it (`folder`). */
  private made: { readonly id: string; readonly name: string } | null = null;
  /** The names above a folder, by its parent's ID. */
  private above: { readonly parent: string; readonly names: string[]; readonly at: number } | null =
    null;
  /** Times in a row `changes/startPageToken` named a change the list knew nothing of. */
  private misled = 0;

  constructor(options: GoogleDriveOptions) {
    this.fetch = options.fetch;
    this.md5 = options.md5;
    this.token = options.token;
    this.pace = options.pace ?? new RequestPace();
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** One request, with the token, retried on 401 (once, a fresh token) and on 429/5xx (backing off). */
  private async request(
    url: string,
    init: HttpRequest = {},
    notFound?: () => never,
  ): Promise<HttpResponse> {
    let fresh = false;
    const write = init.method !== undefined && init.method !== 'GET';
    for (let attempt = 1; ; attempt++) {
      await this.pace.ready(write);
      const token = await this.token(fresh);
      let response: HttpResponse;
      try {
        response = await this.fetch(url, {
          ...init,
          headers: {
            ...init.headers,
            Authorization: `Bearer ${token}`,
          },
        });
      } catch (error) {
        throw new DriveError('offline', error instanceof Error ? error.message : String(error));
      }
      if (response.ok) return response;
      if (response.status === 401 && !fresh) {
        fresh = true;
        continue;
      }
      if (response.status === 401) throw new DriveError('auth');
      if (response.status === 404 && notFound) notFound();
      const text = await response.text().catch(() => '');
      if (
        response.status === 403 &&
        /storageQuotaExceeded|The user's Drive storage quota/i.test(text)
      ) {
        throw new DriveError('quota');
      }
      // Too many requests (a 403 too): it passes, and is no fault of this file.
      const busy =
        response.status === 429 ||
        response.status >= 500 ||
        // (Too many invites, `sharingRateLimitExceeded`, is another matter: that takes a day.)
        (response.status === 403 &&
          /"(?:userR|r)ateLimitExceeded"|User rate limit exceeded/.test(text));
      if (busy && attempt < TRIES) {
        const backOff = 1000 * 2 ** attempt * (1 + Math.random() / 4);
        // Every other request of this account waits too.
        this.pace.hold(Math.min(retryAfter(response) ?? backOff, LONGEST_WAIT_MS));
        continue;
      }
      if (busy) throw new DriveError('offline', `Drive answered ${response.status}`);
      throw new DriveError('other', `Drive answered ${response.status}: ${text.slice(0, 200)}`);
    }
  }

  private async json<T>(url: string, init?: HttpRequest, notFound?: () => never): Promise<T> {
    return (await (await this.request(url, init, notFound)).json()) as T;
  }

  private remote(file: ApiFile, kind: RemoteFile['kind']): RemoteFile {
    const properties = file.appProperties ?? {};
    const name = kind === 'list' ? file.name.replace(/\.md$/i, '') : file.name;
    return {
      id: file.id,
      name,
      kind,
      flintId: properties['flintId'] ?? file.name,
      revision: file.md5Checksum ?? file.headRevisionId ?? file.modifiedTime ?? '',
      size: Number(file.size ?? 0),
      modifiedTime: file.modifiedTime ? Date.parse(file.modifiedTime) : 0,
      ...(file.createdTime !== undefined && { created: Date.parse(file.createdTime) }),
      device: properties['device'] ?? null,
      ...(file.headRevisionId !== undefined && { version: file.headRevisionId }),
    };
  }

  private async children(folderId: string): Promise<ApiFile[]> {
    const files: ApiFile[] = [];
    let page: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed = false`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: '1000',
        spaces: 'drive',
        ...(page ? { pageToken: page } : {}),
      });
      const body = await this.json<{ files?: ApiFile[]; nextPageToken?: string }>(
        `${DRIVE_API}/files?${params.toString()}`,
      );
      files.push(...(body.files ?? []));
      page = body.nextPageToken;
    } while (page);
    return files;
  }

  /**
   * Drive's change feed (the spaces preview, 11 Dec 2026): where to start from now. With
   * `drive.file` it holds only files Flint made or was given, so any change in it is Flint's.
   */
  async changesStart(): Promise<string> {
    const body = await this.json<{ startPageToken?: string }>(
      `${DRIVE_API}/changes/startPageToken?fields=startPageToken`,
    );
    if (!body.startPageToken) throw new DriveError('other', 'Drive gave no change token');
    return body.startPageToken;
  }

  /**
   * How often to ask, given Flint's pace: as often as it likes while the cheap question tells
   * (D-199), else as before.
   */
  every(pace: number): number {
    return this.misled < MISLED ? pace : Math.max(pace, pace <= 1000 ? 3_000 : 30_000);
  }

  /**
   * The files changed since `token` and the token to ask next. Whether anything changed at all is
   * asked first, as that costs a twentieth of the list (5 quota units, not 100; D-199): the token to
   * start from now is still the one known. An account where the two never agree is asked for the
   * list each time.
   */
  async changes(token: string): Promise<{
    fileIds: string[];
    token: string;
    spaces: boolean;
    contents: ReadonlyMap<string, ChangedFile>;
  }> {
    const fileIds: string[] = [];
    const contents = new Map<string, ChangedFile>();
    let spaces = false;
    const latest = this.misled < MISLED ? await this.changesStart() : null;
    if (latest === token) return { fileIds, token, spaces, contents };
    let page = token;
    for (;;) {
      const params = new URLSearchParams({
        pageToken: page,
        pageSize: '1000',
        spaces: 'drive',
        includeRemoved: 'true',
        fields:
          'nextPageToken,newStartPageToken,changes(fileId,removed,file(name,mimeType,md5Checksum,trashed,parents))',
      });
      const body = await this.json<{
        changes?: { fileId?: string; removed?: boolean; file?: Partial<ApiFile> }[];
        nextPageToken?: string;
        newStartPageToken?: string;
      }>(`${DRIVE_API}/changes?${params.toString()}`);
      for (const { fileId, removed, file } of body.changes ?? []) {
        spaces ||= file?.mimeType === MINE_MIME_TYPE;
        if (!fileId) continue;
        fileIds.push(fileId);
        const { name, md5Checksum, trashed, parents } = file ?? {};
        // (The last word about a file counts.)
        contents.delete(fileId);
        if (removed !== true && trashed !== true && name !== undefined && md5Checksum !== undefined)
          contents.set(fileId, { name, revision: md5Checksum, folder: parents?.[0] ?? null });
      }
      const next = body.newStartPageToken;
      if (next) {
        // Nothing changed, and still not the token just said. (Once may be a list that lags.)
        if (latest !== null)
          this.misled = fileIds.length === 0 && next === token ? this.misled + 1 : 0;
        return { fileIds, token: next, spaces, contents };
      }
      if (!body.nextPageToken) return { fileIds, token: page, spaces, contents };
      page = body.nextPageToken;
    }
  }

  async folder(knownId: string | null, name: string): Promise<RemoteFolder> {
    const gone = (): never => {
      throw new DriveError('folder-gone');
    };
    if (knownId !== null) {
      const file = await this.json<ApiFile>(
        `${DRIVE_API}/files/${encodeURIComponent(knownId)}?fields=${FILE_FIELDS}`,
        {},
        gone,
      );
      if (file.trashed) gone();
      // Made here a moment ago and nothing in it yet (the first sync was cut off): looked once more
      // for another, that the search didn't know then. From its first file on it stays.
      if (this.made?.id === file.id) {
        const { name: called } = this.made;
        if ((await this.children(file.id)).length > 0) this.made = null;
        else {
          const other = await this.chosen(await this.folders('flintFolder', called));
          if (other && other.id !== file.id) {
            this.made = null;
            return { id: other.id, path: await this.path(other) };
          }
        }
      }
      return { id: file.id, path: await this.path(file) };
    }
    // drive.file sees only what Flint made: a folder another of this user's PCs made is reused.
    const existing = await this.chosen(await this.folders('flintFolder', name));
    if (existing) return { id: existing.id, path: await this.path(existing) };
    const made = await this.makeFolder('flintFolder', name);
    this.made = { id: made.id, name };
    // Drive takes a second folder of the same name (D-199): another PC may be making one right now, and
    // neither would ever see the other's lists. The search lags behind what was just made: looked for
    // until it knows this one, and a moment longer. Then every PC takes the same (`chosen`). The other
    // one stays, empty: whether another PC has just put something in it can't be told for sure.
    for (let looked = LOOK_EVERY_MS; ; looked += LOOK_EVERY_MS) {
      await this.wait(LOOK_EVERY_MS);
      const all = await this.folders('flintFolder', name);
      const known = all.some((file) => file.id === made.id);
      if ((!known || looked < LOOK_FOR_MS) && looked < LOOK_AT_MOST_MS) continue;
      const one = (await this.chosen(known ? all : [...all, made])) ?? made;
      if (one.id === made.id) return { id: made.id, path: `My Drive › ${made.name}` };
      this.made = null;
      return { id: one.id, path: await this.path(one) };
    }
  }

  /**
   * The one of several sync folders that every PC takes (D-199): where something happened last (a
   * device synced, or your lists moved away: a new PC has to hear that), one in use before one they
   * left, one with lists before an empty one, the oldest. There are two when PCs made one each in the
   * same moment (both empty: the oldest), or when a folder that was replaced by a new one came back
   * from Drive's trash (the one in use, not the old lines).
   */
  private async chosen(all: readonly ApiFile[]): Promise<ApiFile | undefined> {
    if (all.length < 2) return all[0];
    const known = await Promise.all(
      all.map(async (folder) => {
        const files = await this.list(folder.id);
        const file = metaOf(files, 'compat.json');
        let last = 0;
        let left = false;
        if (file)
          try {
            const text = decodeUtf8(await this.read(file));
            const compat = JSON.parse(text) as Partial<CompatFile> | null;
            const moved = readMoved(compat);
            const seen = Object.values(compat?.devices ?? {}).map(
              (device) => Date.parse(String(device?.seen)) || 0,
            );
            last = Math.max(0, moved?.at ?? 0, ...seen);
            left = moved !== null;
          } catch (error) {
            const refused = error instanceof DriveError && error.problem === 'other';
            if (!refused && !(error instanceof SyntaxError)) throw error;
            // It says nothing, but when it was written: each device writes in it at least hourly.
            last = file.modifiedTime;
          }
        const lists = files.some((each) => each.kind === 'list');
        return { folder, order: [-last, left ? 1 : 0, lists ? 0 : 1] };
      }),
    );
    known.sort((one, other) => {
      const at = one.order.findIndex((value, index) => value !== other.order[index]);
      return at < 0
        ? olderFirst(one.folder, other.folder)
        : (one.order[at] ?? 0) - (other.order[at] ?? 0);
    });
    return known[0]?.folder;
  }

  /** Flint's folders of that name in this account, told by their mark, the oldest first. */
  private async folders(mark: FolderMark, name: string): Promise<ApiFile[]> {
    const params = new URLSearchParams({
      q: `mimeType = '${FOLDER_TYPE}' and trashed = false and appProperties has { key='${mark}' and value='1' } and name = '${name.replace(/[\\']/g, '\\$&')}'`,
      fields: `files(${FILE_FIELDS})`,
      spaces: 'drive',
    });
    const { files = [] } = await this.json<{ files?: ApiFile[] }>(
      `${DRIVE_API}/files?${params.toString()}`,
    );
    // (One in no folder is only taken when there is no other.)
    const placed = files.filter((file) => file.parents?.length);
    return (placed.length > 0 ? placed : files).sort(olderFirst);
  }

  private makeFolder(mark: FolderMark, name: string): Promise<ApiFile> {
    return this.json<ApiFile>(`${DRIVE_API}/files?fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_TYPE,
        parents: ['root'],
        appProperties: { [mark]: '1' },
      }),
    });
  }

  /** "My Drive › Flint", or with "…" where a parent isn't Flint's to see (drive.file). */
  private async path(file: ApiFile): Promise<string> {
    const names = [file.name];
    let parent = file.parents?.[0];
    const first = parent;
    const known = this.above;
    if (known && known.parent === first && Date.now() - known.at < PATH_FOR_MS)
      return ['My Drive', ...known.names, file.name].join(' › ');
    for (let depth = 0; parent && depth < 8; depth++) {
      try {
        const up = await this.json<ApiFile>(
          `${DRIVE_API}/files/${encodeURIComponent(parent)}?fields=id,name,parents`,
        );
        if (!up.parents?.length) break;
        names.unshift(up.name);
        parent = up.parents[0];
      } catch {
        names.unshift('…');
        break;
      }
    }
    if (first !== undefined)
      this.above = { parent: first, names: names.slice(0, -1), at: Date.now() };
    return ['My Drive', ...names].join(' › ');
  }

  private async subfolder(folderId: string, kind: 'attachment' | 'meta'): Promise<string> {
    const key = `${folderId}/${kind}`;
    const known = this.subfolders.get(key);
    if (known) return known;
    const making =
      this.making.get(key) ??
      this.makeSubfolder(folderId, kind).finally(() => this.making.delete(key));
    this.making.set(key, making);
    return making;
  }

  private async makeSubfolder(folderId: string, kind: 'attachment' | 'meta'): Promise<string> {
    const key = `${folderId}/${kind}`;
    const name = SUBFOLDERS[kind];
    const found = (await this.children(folderId)).find(
      (file) => file.mimeType === FOLDER_TYPE && file.name === name,
    );
    if (found) {
      this.subfolders.set(key, found.id);
      return found.id;
    }
    const made = await this.json<ApiFile>(`${DRIVE_API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_TYPE, parents: [folderId] }),
    });
    this.subfolders.set(key, made.id);
    return made.id;
  }

  async list(folderId: string): Promise<RemoteFile[]> {
    const gone = (): never => {
      throw new DriveError('folder-gone');
    };
    // Attachments, their subfolder known from before, are listed at the same time (D-199); what is in
    // the folder now says whether it is still the one. Never the bookkeeping: it is listed after the
    // lists, or `compat.json` could be from before a move that emptied the place in between (D-197).
    const inside = new Map<string, Promise<ApiFile[] | null>>();
    const early = this.subfolders.get(`${folderId}/attachment`);
    // (One that is gone, or refused: asked again below if it is there after all.)
    if (early)
      inside.set(
        early,
        this.children(early).catch(() => null),
      );
    const top = await this.children(folderId).catch((error: unknown) => {
      if (error instanceof DriveError && error.problem === 'other' && /404/.test(error.message))
        gone();
      throw error;
    });
    for (const kind of ['attachment', 'meta'] as const) {
      const key = `${folderId}/${kind}`;
      const known = this.subfolders.get(key);
      if (known && !top.some((file) => file.id === known)) this.subfolders.delete(key);
    }
    const out: RemoteFile[] = [];
    for (const file of top) {
      if (file.mimeType === FOLDER_TYPE) {
        const kind =
          file.name === SUBFOLDERS.attachment
            ? 'attachment'
            : file.name === SUBFOLDERS.meta
              ? 'meta'
              : null;
        if (!kind) continue;
        this.subfolders.set(`${folderId}/${kind}`, file.id);
        for (const inner of (await inside.get(file.id)) ?? (await this.children(file.id))) {
          if (inner.mimeType !== FOLDER_TYPE) out.push(this.remote(inner, kind));
        }
      } else if (file.appProperties?.['flintKind'] === 'list') {
        out.push(this.remote(file, 'list'));
      }
    }
    return out;
  }

  async read(file: Pick<RemoteFile, 'id'>, onBytes?: OnBytes): Promise<Uint8Array> {
    const response = await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media`,
    );
    return bytesOf(response, onBytes);
  }

  /** A list's revision is its content's MD5 (`remote`). */
  holds(file: RemoteFile, content: Uint8Array): boolean {
    if (!/^[0-9a-f]{32}$/.test(file.revision)) return true;
    return this.md5(content) === file.revision;
  }

  private async upload(
    method: 'POST' | 'PATCH',
    path: string,
    metadata: Record<string, unknown>,
    content: Uint8Array,
  ): Promise<ApiFile> {
    const type = 'application/octet-stream';
    if (content.length <= SIMPLE_LIMIT) {
      const boundary = `flint-${Math.random().toString(36).slice(2)}`;
      const head = encodeUtf8(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`,
      );
      const tail = encodeUtf8(`\r\n--${boundary}--\r\n`);
      const body = new Uint8Array(head.length + content.length + tail.length);
      body.set(head);
      body.set(content, head.length);
      body.set(tail, head.length + content.length);
      return this.json<ApiFile>(
        `${DRIVE_UPLOAD}/files${path}?uploadType=multipart&fields=${FILE_FIELDS}`,
        {
          method,
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body,
        },
      );
    }
    // Large attachments: a resumable session, the bytes in one PUT (Drive resumes on its side).
    const start = await this.request(
      `${DRIVE_UPLOAD}/files${path}?uploadType=resumable&fields=${FILE_FIELDS}`,
      {
        method,
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': type,
          'X-Upload-Content-Length': String(content.length),
        },
        body: JSON.stringify(metadata),
      },
    );
    const location = start.headers.get('location');
    if (!location) throw new DriveError('other', 'Drive gave no upload address');
    return this.json<ApiFile>(location, {
      method: 'PUT',
      headers: { 'Content-Type': type },
      body: new Uint8Array(content),
    });
  }

  async create(
    folderId: string,
    kind: RemoteFile['kind'],
    name: string,
    flintId: string,
    content: Uint8Array,
    device: string,
  ): Promise<RemoteFile> {
    const parent = kind === 'list' ? folderId : await this.subfolder(folderId, kind);
    const file = await this.upload(
      'POST',
      '',
      {
        name: kind === 'list' ? `${name}.md` : name,
        parents: [parent],
        mimeType:
          kind === 'list' ? 'text/markdown' : kind === 'meta' ? 'application/json' : undefined,
        appProperties: { flintKind: kind, flintId, device },
      },
      content,
    );
    return this.remote(file, kind);
  }

  async update(
    file: RemoteFile,
    content: Uint8Array | null,
    options: { readonly name?: string; readonly device: string; readonly expect?: string },
  ): Promise<RemoteFile> {
    if (options.expect !== undefined) {
      // Drive has no conditional write: the revision is checked right before writing.
      const now = await this.json<ApiFile>(
        `${DRIVE_API}/files/${encodeURIComponent(file.id)}?fields=${FILE_FIELDS}`,
      );
      const current = this.remote(now, file.kind);
      if (current.revision !== options.expect) {
        // D-181: for the log: what this run expected, what Drive has, and who wrote it when.
        const short = (revision: string): string => revision.slice(0, 8) || 'none';
        throw new DriveError(
          'changed',
          `expected ${short(options.expect)}, Drive has ${short(current.revision)}, written by ${current.device ?? 'unknown'} at ${now.modifiedTime ?? '?'}`,
        );
      }
    }
    const metadata: Record<string, unknown> = {
      ...(options.name !== undefined
        ? { name: file.kind === 'list' ? `${options.name}.md` : options.name }
        : {}),
      ...(content ? { appProperties: { device: options.device } } : {}),
    };
    const updated = content
      ? await this.upload('PATCH', `/${encodeURIComponent(file.id)}`, metadata, content)
      : await this.json<ApiFile>(
          `${DRIVE_API}/files/${encodeURIComponent(file.id)}?fields=${FILE_FIELDS}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(metadata),
          },
        );
    return this.remote(updated, file.kind);
  }

  async trash(file: RemoteFile): Promise<void> {
    await this.request(`${DRIVE_API}/files/${encodeURIComponent(file.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  /** The account's address (Drive's about.get: no extra scope needed). */
  async email(): Promise<string> {
    const about = await this.json<{ user?: { emailAddress?: string } }>(
      `${DRIVE_API}/about?fields=user(emailAddress)`,
    );
    return about.user?.emailAddress ?? '';
  }

  // ── Spaces (SPACE-05, SPACE-06, D-189, D-190 Q8, 04 §9): a space is two files in the creator's
  // "Flint spaces" folder, shared by Drive itself (it sends the invite e-mail). With `drive.file`,
  // a member's Flint can open them only after picking them in Google's picker. ──

  /**
   * The "Flint spaces" folder in My Drive: found by its mark (any of this account's PCs made it), the
   * oldest when two were made at once. It is looked for each time and a space's files are known by
   * their IDs, so a second one costs nothing: new files go to the oldest from then on.
   */
  async spacesFolder(name: string): Promise<string> {
    const [existing] = await this.folders('flintSpaces', name);
    return (existing ?? (await this.makeFolder('flintSpaces', name))).id;
  }

  /** Makes a space's two files (`<name>.flintspace`, `<name>.flintfiles`) in the spaces folder. */
  async createSpaceFiles(
    folderId: string,
    spaceName: string,
    spaceId: string,
    content: { readonly space: Uint8Array; readonly files: Uint8Array },
    device: string,
  ): Promise<{ readonly spaceFile: string; readonly filesFile: string }> {
    const make = (suffix: string, mimeType: string, kind: string, bytes: Uint8Array) =>
      this.upload(
        'POST',
        '',
        {
          name: `${spaceName}.${suffix}`,
          parents: [folderId],
          mimeType,
          appProperties: { flintKind: kind, flintSpace: spaceId, device },
        },
        bytes,
      );
    const space = await make('flintspace', SPACE_MIME, 'space', content.space);
    const files = await make('flintfiles', SPACE_FILES_MIME, 'space-files', content.files);
    return { spaceFile: space.id, filesFile: files.id };
  }

  /**
   * Shares a file with a person as a writer, silently (SPACE-05, D-190 Q18: Google's own e-mail
   * shows Flint's link unclickable, R-S1; the inviter sends Flint's ready-made e-mail instead).
   * Allowed under `drive.file` because Flint made the file. Drive refuses a silent share to an
   * address with no Google account: that is `NoGoogleAccount`, and nothing was shared (such a person
   * couldn't pick the files anyway).
   */
  async shareWith(fileId: string, email: string): Promise<void> {
    const params = new URLSearchParams({ sendNotificationEmail: 'false', fields: 'id' });
    try {
      await this.request(
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions?${params.toString()}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email }),
        },
      );
    } catch (error) {
      if (
        error instanceof DriveError &&
        /no Google Account associated with this email/i.test(error.message)
      )
        throw new NoGoogleAccount(email);
      throw error;
    }
  }

  /** A space file's facts, or `null` when this account can't open it (not picked, gone, trashed). */
  async spaceFileInfo(fileId: string): Promise<SpaceFileInfo | null> {
    const fields = 'id,name,mimeType,trashed,headRevisionId,md5Checksum,appProperties,capabilities';
    try {
      const file = await this.json<ApiFile & { capabilities?: { canEdit?: boolean } }>(
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=${fields}`,
      );
      if (file.trashed) return null;
      return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType ?? '',
        kind: file.appProperties?.['flintKind'] ?? null,
        spaceId: file.appProperties?.['flintSpace'] ?? null,
        revision: file.headRevisionId ?? file.md5Checksum ?? '',
        canEdit: file.capabilities?.canEdit === true,
      };
    } catch (error) {
      if (error instanceof DriveError && error.problem === 'other' && /\b404\b/.test(error.message))
        return null;
      throw error;
    }
  }

  /** A space file's bytes. */
  async readSpaceFile(fileId: string, onBytes?: OnBytes): Promise<Uint8Array> {
    const response = await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    );
    return bytesOf(response, onBytes);
  }

  /** Writes a space file whole; returns its new revision. (The write-gap repair, D-190 Q9, is S2.) */
  async writeSpaceFile(fileId: string, content: Uint8Array, device: string): Promise<string> {
    const file = await this.upload(
      'PATCH',
      `/${encodeURIComponent(fileId)}`,
      { appProperties: { device } },
      content,
    );
    return file.headRevisionId ?? file.md5Checksum ?? '';
  }

  // ── The space store's calls (S2, D-190 Q9; `main/spaces/google-store.ts` adapts them). ──

  /** A space file's revision, size and time (Drive's clock); throws a 404 `DriveError` when gone. */
  async spaceFacts(fileId: string): Promise<SpaceFacts> {
    const file = await this.json<ApiFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}`,
    );
    return facts(file);
  }

  /** Writes a space file whole and returns its new facts. */
  async uploadSpaceFile(fileId: string, content: Uint8Array, device: string): Promise<SpaceFacts> {
    return facts(
      await this.upload(
        'PATCH',
        `/${encodeURIComponent(fileId)}`,
        { appProperties: { device } },
        content,
      ),
    );
  }

  /** A new file in the spaces folder, marked as Flint's. */
  async createSpaceFile(
    folderId: string,
    name: string,
    mimeType: string,
    marks: Readonly<Record<string, string>>,
    content: Uint8Array,
  ): Promise<SpaceFacts> {
    return facts(
      await this.upload(
        'POST',
        '',
        { name, parents: [folderId], mimeType, appProperties: marks },
        content,
      ),
    );
  }

  /**
   * SPACE-09: this account's `.flintmine` for a space, found by its mark (`flintMine`: the space's
   * ID), the oldest when there are two; null when none was made yet.
   */
  async findMine(spaceId: string, known?: string): Promise<SpaceFacts | null> {
    // The file found before, as long as it is still this account's, of its type, for this space.
    if (known !== undefined && /^[A-Za-z0-9_-]{1,128}$/.test(known)) {
      const file = await this.json<ApiFile & { ownedByMe?: boolean }>(
        `${DRIVE_API}/files/${encodeURIComponent(known)}?fields=id,trashed,mimeType,ownedByMe,appProperties`,
      ).catch(() => null);
      if (
        file &&
        file.trashed !== true &&
        file.ownedByMe === true &&
        file.mimeType === MINE_MIME_TYPE &&
        file.appProperties?.['flintMine'] === spaceId
      )
        return this.spaceFacts(known);
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(spaceId)) throw new Error(`not a space ID: ${spaceId}`);
    const params = new URLSearchParams({
      q: `trashed = false and 'me' in owners and mimeType = '${MINE_MIME_TYPE}' and appProperties has { key='flintMine' and value='${spaceId}' }`,
      fields: 'files(id)',
      orderBy: 'createdTime',
      spaces: 'drive',
    });
    const found =
      (await this.json<{ files?: ApiFile[] }>(`${DRIVE_API}/files?${params.toString()}`)).files ??
      [];
    const first = found[0];
    return first ? this.spaceFacts(first.id) : null;
  }

  /** SPACE-08 (D-190 Q13): a space's file to Drive's trash (kept 30 days). */
  async trashSpaceFile(fileId: string): Promise<void> {
    await this.json(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  /** D-190 Q23: this account's own `.flintmine` files, with the space each is for. */
  async listMines(): Promise<{ fileId: string; space: string }[]> {
    const out: { fileId: string; space: string }[] = [];
    let page: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `trashed = false and 'me' in owners and mimeType = '${MINE_MIME_TYPE}'`,
        fields: 'nextPageToken,files(id,appProperties)',
        pageSize: '100',
        spaces: 'drive',
        ...(page !== undefined && { pageToken: page }),
      });
      const found = await this.json<{ nextPageToken?: string; files?: ApiFile[] }>(
        `${DRIVE_API}/files?${params.toString()}`,
      );
      for (const file of found.files ?? []) {
        const space = file.appProperties?.['flintMine'];
        if (space && /^[A-Za-z0-9_-]{1,64}$/.test(space)) out.push({ fileId: file.id, space });
      }
      page = found.nextPageToken;
    } while (page);
    return out;
  }

  /** SYNC-01's check after a write (D-190 Q9): the file's versions, each with its content's MD5. */
  async versions(file: RemoteFile): Promise<readonly RemoteVersion[]> {
    return (await this.revisions(file.id)).map(({ id, md5, modifiedTime }) => ({
      id,
      revision: md5 ?? id,
      modifiedTime,
    }));
  }

  readVersion(file: RemoteFile, version: string): Promise<Uint8Array> {
    return this.readRevision(file.id, version);
  }

  /** A file's stored revisions, oldest first (Drive keeps a binary file's for 30 days). */
  async revisions(fileId: string): Promise<
    {
      readonly id: string;
      readonly md5?: string;
      readonly size?: number;
      readonly modifiedTime: number;
    }[]
  > {
    const out: { id: string; md5?: string; size?: number; modifiedTime: number }[] = [];
    let page: string | undefined;
    do {
      const params = new URLSearchParams({
        fields: 'nextPageToken,revisions(id,md5Checksum,size,modifiedTime)',
        pageSize: '1000',
        ...(page ? { pageToken: page } : {}),
      });
      const body = await this.json<{
        revisions?: {
          id: string;
          md5Checksum?: string;
          size?: string;
          modifiedTime?: string;
        }[];
        nextPageToken?: string;
      }>(`${DRIVE_API}/files/${encodeURIComponent(fileId)}/revisions?${params.toString()}`);
      for (const revision of body.revisions ?? [])
        out.push({
          id: revision.id,
          ...(revision.md5Checksum !== undefined && { md5: revision.md5Checksum }),
          ...(revision.size !== undefined && { size: Number(revision.size) }),
          modifiedTime: revision.modifiedTime ? Date.parse(revision.modifiedTime) : 0,
        });
      page = body.nextPageToken;
    } while (page);
    return out;
  }

  /** One stored revision's bytes. */
  async readRevision(fileId: string, revisionId: string): Promise<Uint8Array> {
    const response = await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}?alt=media`,
    );
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Who has access to a file Flint made. */
  async permissions(
    fileId: string,
  ): Promise<
    { readonly id: string; readonly email: string; readonly name: string; readonly role: string }[]
  > {
    const body = await this.json<{
      permissions?: { id: string; emailAddress?: string; displayName?: string; role?: string }[];
    }>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,emailAddress,displayName,role)`,
    );
    return (body.permissions ?? []).map((permission) => ({
      id: permission.id,
      email: permission.emailAddress ?? '',
      name: permission.displayName ?? permission.emailAddress ?? '',
      role: permission.role ?? '',
    }));
  }

  /** Takes one person's access away (the file stays with its owner). */
  async removePermission(fileId: string, permissionId: string): Promise<void> {
    await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`,
      { method: 'DELETE' },
    );
  }
}

/** What a file holds after a change. */
export interface ChangedFile {
  /** Its name in Drive. */
  readonly name: string;
  readonly revision: string;
  /** The folder it is in, when said. */
  readonly folder: string | null;
}

/** A space file's facts, as the space store reports them. */
export interface SpaceFacts {
  readonly id: string;
  readonly revision: string;
  readonly size: number;
  readonly modifiedTime: number;
  readonly trashed: boolean;
}

function facts(file: ApiFile): SpaceFacts {
  return {
    id: file.id,
    // Drive's head revision names a stored revision (the write-gap check lists them, D-190 Q9).
    revision: file.headRevisionId ?? file.md5Checksum ?? '',
    size: Number(file.size ?? 0),
    modifiedTime: file.modifiedTime ? Date.parse(file.modifiedTime) : 0,
    trashed: file.trashed === true,
  };
}

/** An invite to an address with no Google account: Drive shared nothing (SPACE-05, R-S1). */
export class NoGoogleAccount extends Error {
  readonly address: string;
  constructor(address: string) {
    super(`${address} has no Google account`);
    this.name = 'NoGoogleAccount';
    this.address = address;
  }
}

export const SPACE_MIME = SPACE_MIME_TYPE;
export const SPACE_FILES_MIME = FILES_MIME_TYPE;

export interface SpaceFileInfo {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** `space` or `space-files` when Flint made it; anything else isn't a Flint space file. */
  readonly kind: string | null;
  readonly spaceId: string | null;
  readonly revision: string;
  /** This account may write it (a writer, D-189 Q5). */
  readonly canEdit: boolean;
}
