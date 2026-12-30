/**
 * OneDrive through Microsoft Graph, as far as spaces need it (S5, docs/05 §5, R-S4 in docs/06 §8):
 * one file read, written over a known version, its versions, who has it, and this account's own
 * folder of space files. A file is named by its drive and its own ID together (`DriveRef`), since a
 * member reads it in someone else's drive.
 */
import {
  bytesOf,
  type HttpFetch,
  type HttpRequest,
  type HttpResponse,
  type OnBytes,
} from '../google/http.js';
import { RequestPace, retryAfter } from '../google/request-pace.js';
import { DriveError } from '../sync/index.js';
import { fromBase64url, toBase64url } from './base64url.js';
import { GRAPH } from './identity.js';

/** A file of any account: its drive's ID and its own. */
export interface DriveRef {
  readonly drive: string;
  readonly item: string;
}

/** Graph's IDs: letters, digits and `!` for personal accounts; `-` and `_` too for organisations. */
const GRAPH_ID = /^[A-Za-z0-9!_-]{1,120}$/;

/** A file as one text, safe in links, file names and JSON (`join-link.ts`, `.flintmine`). */
export function packRef({ drive, item }: DriveRef): string {
  return toBase64url(`${drive} ${item}`);
}

/** Reads `packRef`'s text back; null for anything else (it comes from links and other devices). */
export function unpackRef(text: string): DriveRef | null {
  const [drive, item, ...rest] = (fromBase64url(text) ?? '').split(' ');
  if (drive === undefined || item === undefined || rest.length > 0) return null;
  if (!GRAPH_ID.test(drive) || !GRAPH_ID.test(item)) return null;
  return packRef({ drive, item }) === text ? { drive, item } : null;
}

/** Whether a file is in an organisation's OneDrive: its drive's ID tells (measured, D-222). */
export const inOrganisation = (ref: DriveRef): boolean => /^b!/i.test(ref.drive);

export interface ItemFacts {
  readonly ref: DriveRef;
  readonly name: string;
  /** Changes with anything: the content, the name, a description, a way back from the recycle bin. */
  readonly eTag: string;
  /** Changes with the content only, one number per write: `If-Match` takes it as it is. */
  readonly cTag: string;
  readonly size: number;
  readonly modifiedTime: number;
  readonly createdTime: number;
  readonly description: string;
}

/** A folder, and the names from the top of the OneDrive down to it. */
export interface PlacedFolder {
  readonly ref: DriveRef;
  readonly path: readonly string[];
}

/** One item of a change feed's answer. */
export interface ItemChange {
  readonly id: string;
  readonly name: string;
  readonly eTag: string | null;
  readonly deleted: boolean;
  /** Its content's tag, when Graph says it. */
  readonly cTag: string | null;
  readonly folder: boolean;
}

/** A stored content of a file: its version, and the cTag the file had with it. */
export interface ItemRevision extends ItemVersion {
  readonly cTag: string;
}

/** `"c:{4F…},14"` → its number, and the same tag with another: a file's tags share the rest. */
export function numbered(
  tag: string,
): { readonly number: number; readonly with: (number: number) => string } | null {
  const found = /^(.*,)(\d+)("?)$/.exec(tag);
  return found
    ? {
        number: Number(found[2]),
        with: (number) => `${found[1] ?? ''}${number}${found[3] ?? ''}`,
      }
    : null;
}

export interface ItemVersion {
  /** `14.0`: one more than the last one's, for each write and each description (`revisions`). */
  readonly id: string;
  readonly size: number;
  readonly modifiedTime: number;
}

export interface ItemPermission {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly owner: boolean;
}

/** An invite to an address with no Microsoft account: nothing was shared (R-S4: `sharingFailed`). */
export class NoMicrosoftAccount extends Error {
  readonly address: string;
  constructor(address: string) {
    super(`${address} has no Microsoft account`);
    this.name = 'NoMicrosoftAccount';
    this.address = address;
  }
}

/**
 * An organisation's OneDrive didn't share with this address: one outside it, as far as is known
 * (`sharingFailed` too, D-222). Nothing was shared.
 */
export class OutsideOrganisation extends Error {
  readonly address: string;
  constructor(address: string) {
    super('an address outside the organisation');
    this.name = 'OutsideOrganisation';
    this.address = address;
  }
}

/** Graph's answer to a request that failed, with its code (`itemNotFound`, `resourceModified`…). */
export class GraphError extends DriveError {
  readonly status: number;
  readonly code: string;
  constructor(problem: DriveError['problem'], status: number, code: string, asked = '') {
    super(
      problem,
      `OneDrive answered ${status}${code === '' ? '' : ` ${code}`}${asked === '' ? '' : ` to ${asked}`}`,
    );
    this.name = 'GraphError';
    this.status = status;
    this.code = code;
  }
}

interface GraphItem {
  readonly id: string;
  readonly name?: string;
  readonly eTag?: string;
  readonly cTag?: string;
  readonly size?: number;
  readonly description?: string;
  readonly createdDateTime?: string;
  readonly lastModifiedDateTime?: string;
  readonly parentReference?: {
    readonly driveId?: string;
    readonly name?: string;
    /** `/drives/{id}/root:/Apps/Flint` */
    readonly path?: string;
  };
  readonly folder?: object;
}

interface GraphIdentity {
  readonly displayName?: string;
  readonly email?: string;
}

interface GraphPermission {
  readonly id: string;
  readonly roles?: readonly string[];
  readonly grantedToV2?: { readonly siteUser?: GraphIdentity; readonly user?: GraphIdentity };
  readonly invitation?: { readonly email?: string };
}

const FACTS =
  'id,name,eTag,cTag,size,description,createdDateTime,lastModifiedDateTime,parentReference';
const ONEDRIVE_PAGE = /^https:\/\/(?:onedrive\.live\.com|1drv\.ms|[a-z0-9-]+\.sharepoint\.com)\//i;
/** The app's own folder (`Apps/Flint`), made by the first request for it. */
const APP_FOLDER = '/me/drive/special/approot';
/** Requests tried again when Graph is busy, and how long each wait may be. */
const TRIES = 4;
const LONGEST_WAIT_MS = 30_000;

/** Which request it was, for the log: "/drives/…/items/…:/…:/content", with no ID or name in it. */
export const requestName = (path: string): string =>
  (path.split('?')[0] ?? '')
    .replace(/:\/[^/]*?(?=:\/|:?$)/g, ':/…')
    .replace(/(drives|items|permissions|versions)\/[^/:]+/g, '$1/…');

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * A description as it was set: an organisation's OneDrive answers with it written for a web page,
 * `Flint list&#58; l-1` (measured, D-222); a personal one as it is.
 */
export const plainText = (text: string): string =>
  text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi,
    (all, ten, hex, name) => {
      if (typeof name === 'string') return NAMED[name.toLowerCase()] ?? all;
      const code = typeof ten === 'string' ? Number(ten) : Number.parseInt(String(hex), 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );

const time = (text: string | undefined): number => (text === undefined ? 0 : Date.parse(text) || 0);

export interface OneDriveOptions {
  readonly fetch: HttpFetch;
  /** A valid access token (refreshed when needed); `fresh`: the last one was refused. */
  readonly token: (fresh: boolean) => Promise<string>;
  /**
   * A file's content, for Electron: Graph redirects it to another host, which refuses the sign-in
   * (`download.ts`). Without it `fetch` is used.
   */
  readonly download?: (
    url: string,
    headers: Readonly<Record<string, string>>,
  ) => Promise<HttpResponse>;
  readonly wait?: (ms: number) => Promise<void>;
}

export class OneDrive {
  private readonly options: OneDriveOptions;
  /** The account's own drive, asked once. */
  private own: string | null = null;
  /** How far a file's version numbers are ahead of its cTag's, by `packRef` (`revisions`). */
  private readonly ahead = new Map<string, number>();
  private readonly pace: RequestPace;

  constructor(options: OneDriveOptions) {
    this.options = options;
    const { wait } = options;
    // (With waits of its own, a clock that they move.)
    let at = 0;
    this.pace = new RequestPace(
      wait && {
        now: () => at,
        wait: async (ms) => {
          await wait(ms);
          at += ms;
        },
      },
    );
  }

  private path({ drive, item }: DriveRef): string {
    return `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(item)}`;
  }

  /** One request, retried on 401 (once, a fresh token) and while Graph is busy (as long as it asks). */
  private async request(
    path: string,
    init: HttpRequest = {},
    content = false,
  ): Promise<HttpResponse> {
    // "GET /drives/…/items/…/content": which request it was, for the log, without the IDs.
    const asked = `${init.method ?? 'GET'} ${requestName(path)}`;
    let fresh = false;
    for (let attempt = 1; ; attempt++) {
      // (Microsoft names no rate for writes: only what it asks for is waited for.)
      await this.pace.ready(false);
      const token = await this.options.token(fresh);
      let response: HttpResponse;
      try {
        const headers = {
          ...init.headers,
          Authorization: `Bearer ${token}`,
        };
        const { fetch, download } = this.options;
        response =
          content && download
            ? await download(`${GRAPH}${path}`, headers)
            : await fetch(`${GRAPH}${path}`, { ...init, headers });
      } catch (error) {
        throw new DriveError('offline', error instanceof Error ? error.message : String(error));
      }
      if (response.ok) return response;
      const { status } = response;
      if (status === 401 && !fresh) {
        fresh = true;
        continue;
      }
      const code = await response
        .json()
        .then((body) => (body as { error?: { code?: string } } | null)?.error?.code ?? '')
        .catch(() => '');
      const busy = status === 429 || status >= 500;
      if (busy && status !== 507 && attempt < TRIES) {
        // Every other request of this account waits too (D-199).
        this.pace.hold(Math.min(retryAfter(response) ?? 1000 * 2 ** attempt, LONGEST_WAIT_MS));
        continue;
      }
      if (status === 401) throw new GraphError('auth', status, code, asked);
      if (status === 507 || code === 'quotaLimitReached')
        throw new GraphError('quota', status, code, asked);
      // A losing race answers either (R-S4); `nameAlreadyExists` is a 409 of another kind.
      if (status === 412 || (status === 409 && code === 'resourceModified'))
        throw new GraphError('changed', status, code, asked);
      throw new GraphError(busy ? 'offline' : 'other', status, code, asked);
    }
  }

  private async json<T>(path: string, init?: HttpRequest): Promise<T> {
    return (await (await this.request(path, init)).json()) as T;
  }

  private send<T>(path: string, method: string, body: object): Promise<T> {
    return this.json<T>(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  private facts(item: GraphItem, drive: string): ItemFacts {
    return {
      ref: { drive: item.parentReference?.driveId ?? drive, item: item.id },
      name: item.name ?? '',
      eTag: item.eTag ?? '',
      cTag: item.cTag ?? '',
      size: item.size ?? 0,
      modifiedTime: time(item.lastModifiedDateTime),
      createdTime: time(item.createdDateTime),
      description: plainText(item.description ?? ''),
    };
  }

  private async ownDrive(): Promise<string> {
    if (this.own !== null) return this.own;
    try {
      this.own = (await this.json<{ id: string }>('/me/drive?$select=id')).id;
    } catch (error) {
      // With access to the app's folder only, Graph may not tell of the drive around it.
      const drive =
        error instanceof GraphError && (error.status === 403 || error.status === 404)
          ? (await this.json<GraphItem>(APP_FOLDER)).parentReference?.driveId
          : undefined;
      if (drive === undefined) throw error;
      this.own = drive;
    }
    return this.own;
  }

  /** A file of this account's own OneDrive, by its ID there. */
  async ownFile(item: string): Promise<DriveRef> {
    return { drive: await this.ownDrive(), item };
  }

  /** Whether a file is in this account's own OneDrive. */
  async owns(ref: DriveRef): Promise<boolean> {
    return ref.drive.toLowerCase() === (await this.ownDrive()).toLowerCase();
  }

  async info(ref: DriveRef): Promise<ItemFacts> {
    return this.facts(await this.json<GraphItem>(`${this.path(ref)}?$select=${FACTS}`), ref.drive);
  }

  async read(ref: DriveRef, onBytes?: OnBytes): Promise<Uint8Array> {
    const response = await this.request(`${this.path(ref)}/content`, {}, true);
    return bytesOf(response, onBytes);
  }

  /**
   * Writes a file whole, over the content `tag` names (its cTag or eTag): refused (`changed`) when
   * it is no longer that, though not always (R-S4: both of two writes at once were accepted in 8 of 70 races).
   */
  async write(ref: DriveRef, content: Uint8Array, tag: string): Promise<ItemFacts> {
    return this.facts(
      await this.json<GraphItem>(`${this.path(ref)}/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'If-Match': tag },
        body: content as Uint8Array<ArrayBuffer>,
      }),
      ref.drive,
    );
  }

  /** The stored versions (a personal account keeps 25), oldest first (Graph lists the newest first). */
  async versions(ref: DriveRef): Promise<ItemVersion[]> {
    const out: ItemVersion[] = [];
    let path: string | null = `${this.path(ref)}/versions`;
    while (path !== null) {
      const page: {
        value?: { id: string; size?: number; lastModifiedDateTime?: string }[];
        '@odata.nextLink'?: string;
      } = await this.json(path);
      for (const { id, size, lastModifiedDateTime } of page.value ?? [])
        out.push({ id, size: size ?? 0, modifiedTime: time(lastModifiedDateTime) });
      const next = page['@odata.nextLink'];
      path = next?.startsWith(GRAPH) ? next.slice(GRAPH.length) : null;
    }
    return out.reverse();
  }

  /**
   * The stored contents, oldest first, each with the cTag the file had: the last one's is the file's
   * own, unless the list is behind. A version has a number of its own (measured, D-197): a write
   * moves the version, the cTag and the eTag; a description the version and the eTag; a rename or a
   * way back from the recycle bin the eTag alone. So versions run ahead of the cTag by the
   * descriptions there were: known from a file that nobody wrote to in between, and never less than
   * the one its mark took (else a list still lacking the newest version would pass for a whole one).
   */
  async revisions(ref: DriveRef): Promise<ItemRevision[]> {
    const key = packRef(ref);
    for (let attempt = 1; ; attempt++) {
      const known = this.ahead.get(key);
      const before = known === undefined ? (await this.info(ref)).cTag : null;
      const versions = await this.versions(ref);
      const now = await this.info(ref);
      const tag = numbered(now.cTag);
      const newest = Number.parseInt(versions.at(-1)?.id ?? '', 10);
      // Not Graph's numbers: nothing to go by but the versions themselves.
      if (!tag || !(newest > 0)) return versions.map((each) => ({ ...each, cTag: each.id }));
      if (before !== null && before !== now.cTag && attempt < TRIES) continue;
      const ahead = Math.max(known ?? (now.description === '' ? 0 : 1), newest - tag.number);
      this.ahead.set(key, ahead);
      return versions.map((each) => ({
        ...each,
        cTag: tag.with(Number.parseInt(each.id, 10) - ahead),
      }));
    }
  }

  /** The content the file had with this cTag: the file itself, or the newest version that had it. */
  async readRevision(ref: DriveRef, cTag: string): Promise<Uint8Array> {
    for (let attempt = 1; ; attempt++) {
      // The newest version is only to be had as the file itself: the tag is asked again after
      // reading, as someone may write in between (it is then an older version, read as one).
      if ((await this.info(ref)).cTag === cTag) {
        const content = await this.read(ref);
        if ((await this.info(ref)).cTag === cTag) return content;
      }
      const known = this.ahead.get(packRef(ref));
      const number = numbered(cTag)?.number;
      const version =
        known !== undefined && number !== undefined
          ? `${number + known}.0`
          : [...(await this.revisions(ref))].reverse().find((each) => each.cTag === cTag)?.id;
      if (version === undefined) throw new GraphError('other', 404, 'itemNotFound', 'a version');
      try {
        return await this.readVersion(ref, version);
      } catch (error) {
        // The newest after all: its write was only just listed.
        if (!(error instanceof GraphError) || error.status !== 400 || attempt >= 2) throw error;
      }
    }
  }

  /** An older version's content (the newest one answers 400 here: it is the file itself). */
  async readVersion(ref: DriveRef, version: string): Promise<Uint8Array> {
    const response = await this.request(
      `${this.path(ref)}/versions/${encodeURIComponent(version)}/content`,
      {},
      true,
    );
    return new Uint8Array(await response.arrayBuffer());
  }

  /** This account's folder for spaces at the top of its OneDrive; null when there is none yet. */
  async findFolder(name: string): Promise<DriveRef | null> {
    try {
      const found = await this.json<GraphItem>(
        `/me/drive/root:/${encodeURIComponent(name)}?$select=id,parentReference`,
      );
      return { drive: found.parentReference?.driveId ?? (await this.ownDrive()), item: found.id };
    } catch (error) {
      if (error instanceof GraphError && error.status === 404) return null;
      throw error;
    }
  }

  /** That folder, made when there is none. */
  async folder(name: string): Promise<DriveRef> {
    const found = await this.findFolder(name);
    if (found) return found;
    try {
      const made = await this.send<GraphItem>('/me/drive/root/children', 'POST', {
        name,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      });
      return { drive: await this.ownDrive(), item: made.id };
    } catch (error) {
      // Another device made it a moment ago.
      const there =
        error instanceof GraphError && error.status === 409 ? await this.findFolder(name) : null;
      if (there) return there;
      throw error;
    }
  }

  /** The files in a folder of this account. */
  async files(folder: DriveRef): Promise<ItemFacts[]> {
    return (await this.children(folder)).files;
  }

  /**
   * A new file, never over one of the same name ("Home 1.flintspace"). `description` marks what it
   * is (OneDrive doesn't keep Flint's file type, R-S4); set now, as it would move the eTag later.
   */
  async create(
    folder: DriveRef,
    name: string,
    content: Uint8Array,
    description: string,
  ): Promise<ItemFacts> {
    const made = await this.json<GraphItem>(
      `${this.path(folder)}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=rename`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: content as Uint8Array<ArrayBuffer>,
      },
    );
    return this.describe({ drive: folder.drive, item: made.id }, description);
  }

  // ── Your own lists (SYNC-01, D-197): the app's own folder, its files made, renamed, put back. ──

  /** How far this file's version numbers are ahead of its cTag's, as far as is known (`revisions`). */
  aheadOf({ ref, description }: Pick<ItemFacts, 'ref' | 'description'>): number {
    return this.ahead.get(packRef(ref)) ?? (description === '' ? 0 : 1);
  }

  /** A folder and where it is, from the top: `['Apps', 'Flint']`. */
  private placed(item: GraphItem, drive: string): PlacedFolder {
    const { path, name } = item.parentReference ?? {};
    const above = /root:\/?(.*)$/.exec(path ?? '')?.[1];
    const parents =
      above === undefined
        ? name === undefined
          ? []
          : [name]
        : above.split('/').filter((each) => each !== '');
    const plain = (text: string): string => {
      try {
        return decodeURIComponent(text);
      } catch {
        return text;
      }
    };
    return { ref: this.facts(item, drive).ref, path: [...parents.map(plain), item.name ?? ''] };
  }

  /** The app's own folder, or the one named `child` in it; made when there is none. */
  async appFolder(child: string | null): Promise<PlacedFolder> {
    const app = await this.json<GraphItem>(APP_FOLDER);
    this.own ??= app.parentReference?.driveId ?? null;
    const placed = this.placed(app, await this.ownDrive());
    if (child === null) return placed;
    return { ref: await this.childFolder(placed.ref, child), path: [...placed.path, child] };
  }

  async folderAt(ref: DriveRef): Promise<PlacedFolder> {
    return this.placed(await this.json<GraphItem>(`${this.path(ref)}?$select=${FACTS}`), ref.drive);
  }

  /** A file's or folder's page on OneDrive's site. */
  async webUrl(ref: DriveRef): Promise<string> {
    const { webUrl } = await this.json<{ webUrl?: string }>(`${this.path(ref)}?$select=webUrl`);
    // Opened in the browser: nothing but Microsoft's own sites.
    if (!webUrl || !ONEDRIVE_PAGE.test(webUrl)) throw new DriveError('other', 'no page for it');
    return webUrl;
  }

  /** A folder in a folder, made when there is none. */
  async childFolder(parent: DriveRef, name: string): Promise<DriveRef> {
    try {
      const made = await this.send<GraphItem>(`${this.path(parent)}/children`, 'POST', {
        name,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      });
      return { drive: parent.drive, item: made.id };
    } catch (error) {
      if (!(error instanceof GraphError) || error.status !== 409) throw error;
      const found = await this.json<GraphItem>(
        `${this.path(parent)}:/${encodeURIComponent(name)}?$select=id`,
      );
      return { drive: parent.drive, item: found.id };
    }
  }

  /** What is in a folder. */
  async children(
    folder: DriveRef,
  ): Promise<{ readonly files: ItemFacts[]; readonly folders: ItemFacts[] }> {
    const files: ItemFacts[] = [];
    const folders: ItemFacts[] = [];
    let path: string | null = `${this.path(folder)}/children?$select=${FACTS},folder&$top=200`;
    while (path !== null) {
      const page: { value?: GraphItem[]; '@odata.nextLink'?: string } = await this.json(path);
      for (const item of page.value ?? [])
        (item.folder ? folders : files).push(this.facts(item, folder.drive));
      const next = page['@odata.nextLink'];
      path = next?.startsWith(GRAPH) ? next.slice(GRAPH.length) : null;
    }
    return { files, folders };
  }

  /** A new file under exactly this name: 409 `nameAlreadyExists` when it is taken. */
  async createNamed(folder: DriveRef, name: string, content: Uint8Array): Promise<ItemFacts> {
    return this.facts(
      await this.json<GraphItem>(
        `${this.path(folder)}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=fail`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: content as Uint8Array<ArrayBuffer>,
        },
      ),
      folder.drive,
    );
  }

  /** Sets a file's description: a version more, the content's tag as it was. */
  async describe(ref: DriveRef, description: string): Promise<ItemFacts> {
    return this.facts(
      await this.send<GraphItem>(this.path(ref), 'PATCH', { description }),
      ref.drive,
    );
  }

  /** Renames a file: 409 `nameAlreadyExists` when another in its folder has the name. */
  async rename(ref: DriveRef, name: string): Promise<ItemFacts> {
    return this.facts(await this.send<GraphItem>(this.path(ref), 'PATCH', { name }), ref.drive);
  }

  /**
   * Takes a file out of the recycle bin (personal accounts), its ID, content and versions as they
   * were: 404 when it is gone for good, 409 `nameAlreadyExists` when it isn't in it.
   */
  async restore(ref: DriveRef): Promise<void> {
    await this.send<GraphItem>(`${this.path(ref)}/restore`, 'POST', {});
  }

  /** Where to ask for the changes from now on: the account's own drive (null) or one file. */
  async startChanges(ref: DriveRef | null): Promise<string> {
    const at = ref === null ? '/me/drive/root' : this.path(ref);
    return (await this.changesSince(`${at}/delta?token=latest`)).next;
  }

  /**
   * What changed since `from` (a link's path): each item's latest state, possibly more than once
   * (the last counts). A link too old answers 410: the feed starts afresh.
   */
  async changesSince(
    from: string,
  ): Promise<{ readonly items: readonly ItemChange[]; readonly next: string }> {
    const items: ItemChange[] = [];
    for (let path = from; ;) {
      const page: {
        value?: (GraphItem & { deleted?: object })[];
        '@odata.nextLink'?: string;
        '@odata.deltaLink'?: string;
      } = await this.json(path);
      for (const item of page.value ?? [])
        items.push({
          id: item.id,
          name: item.name ?? '',
          eTag: item.eTag ?? null,
          deleted: item.deleted !== undefined,
          cTag: item.cTag ?? null,
          folder: item.folder !== undefined,
        });
      const link = page['@odata.nextLink'] ?? page['@odata.deltaLink'];
      // Never the account's token to another address than Graph's.
      if (!link?.startsWith(`${GRAPH}/`)) throw new DriveError('other', 'no link to go on from');
      path = link.slice(GRAPH.length);
      if (page['@odata.nextLink'] === undefined) return { items, next: path };
    }
  }

  /** Write access for an address, with no e-mail of Microsoft's (D-190 Q18: the inviter sends it). */
  async share(ref: DriveRef, address: string): Promise<void> {
    try {
      await this.send(`${this.path(ref)}/invite`, 'POST', {
        recipients: [{ email: address }],
        requireSignIn: true,
        sendInvitation: false,
        roles: ['write'],
      });
    } catch (error) {
      if (error instanceof GraphError && error.code === 'sharingFailed')
        throw inOrganisation(ref)
          ? new OutsideOrganisation(address)
          : new NoMicrosoftAccount(address);
      throw error;
    }
  }

  async permissions(ref: DriveRef): Promise<ItemPermission[]> {
    const { value } = await this.json<{ value?: GraphPermission[] }>(
      `${this.path(ref)}/permissions`,
    );
    return (value ?? []).map((permission) => {
      const who = permission.grantedToV2?.siteUser ?? permission.grantedToV2?.user;
      const address = who?.email ?? permission.invitation?.email ?? '';
      return {
        id: permission.id,
        name: who?.displayName ?? address,
        address,
        owner: permission.roles?.includes('owner') === true,
      };
    });
  }

  async removePermission(ref: DriveRef, permission: string): Promise<void> {
    await this.request(`${this.path(ref)}/permissions/${encodeURIComponent(permission)}`, {
      method: 'DELETE',
    });
  }

  /** To the owner's recycle bin (OneDrive keeps it there for a while), never deleted for good. */
  async trash(ref: DriveRef): Promise<void> {
    await this.request(this.path(ref), { method: 'DELETE' });
  }
}
