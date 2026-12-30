/* eslint-disable @typescript-eslint/require-await -- a scripted Graph answers at once. */
/**
 * Microsoft Graph for tests, no network: a few personal accounts, as far as Flint asks, answering as
 * the real one did (R-S4 in docs/06 §8, D-197 in docs/07).
 */
import { expect } from 'vitest';
import { OneDrive, unpackRef } from './onedrive.js';

export interface Item {
  readonly id: string;
  readonly drive: string;
  name: string;
  folder: boolean;
  parent: string;
  description: string;
  gone: boolean;
  /** Renames and restores: they move the eTag and make no version (measured, D-197). */
  moves: number;
  /** Descriptions set: they make a version and leave the cTag. */
  marks: number;
  readonly created: number;
  readonly shared: Map<string, string>;
  /** Its versions, oldest first: number `index + 1`. */
  readonly versions: { content: Uint8Array; time: number }[];
}

/** Microsoft Graph for a few personal accounts, as far as Flint asks it. */
export class Graph {
  /** Only the app's own folder was granted (`Files.ReadWrite.AppFolder`). */
  narrow = false;
  /** How many of the newest versions a list lacks. */
  behind = 0;
  /** Listings and items come without their descriptions. */
  noMarks = false;
  /**
   * An organisation's OneDrive: descriptions come back written for a web page, and nothing is taken
   * out of the recycle bin (D-222).
   */
  organisation = false;
  readonly accounts = new Map<string, string>([
    ['alex@example.com', 'aaaaaaaaaaaaaaaa'],
    ['sam@example.com', 'bbbbbbbbbbbbbbbb'],
  ]);
  readonly items = new Map<string, Item>();
  readonly calls: string[] = [];
  /** Every item written, renamed, deleted or put back, in order (the changes Graph tells). */
  readonly changed: Item[] = [];
  private counter = 0;
  clock = Date.UTC(2026, 2, 10, 9, 0);
  /** Runs once, when a write has passed its check: another write lands under it (R-S4). */
  gap: (() => void) | null = null;
  /** Runs once, right after the newest content is read. */
  afterRead: (() => void) | null = null;
  /** Answers given before the real one (429, 503, 401…). */
  readonly first: Response[] = [];

  add(drive: string, name: string, folder: boolean, parent = 'root'): Item {
    const id = `${drive.toUpperCase()}!s${String(++this.counter).padStart(32, '0')}`;
    this.clock += 1000;
    const item: Item = {
      id,
      drive,
      name,
      folder,
      parent,
      description: '',
      gone: false,
      moves: 0,
      marks: 0,
      created: this.clock,
      shared: new Map(),
      versions: [],
    };
    this.items.set(id, item);
    return item;
  }

  push(item: Item, content: Uint8Array): void {
    this.clock += 1000;
    item.versions.push({ content, time: this.clock });
    this.changed.push(item);
  }

  eTag(item: Item): string {
    return `"{${item.id.slice(-8)}},${item.versions.length + item.moves}"`;
  }

  /** The content's tag: only a write moves it. */
  cTag(item: Item): string {
    return `"c:{${item.id.slice(-8)}},${item.versions.length - item.marks}"`;
  }

  /** The names from the top of its drive down to it. */
  private above(item: Item): string[] {
    const parent = this.items.get(item.parent);
    return parent ? [...this.above(parent), parent.name] : [];
  }

  private within(item: Item | undefined, folder: Item): boolean {
    return (
      item !== undefined && (item === folder || this.within(this.items.get(item.parent), folder))
    );
  }

  private readonly apps = new Map<string, Item>();

  /** The app's own folder in a drive, made by the first request for it; it stays it when renamed. */
  app(drive: string): Item {
    const known = this.apps.get(drive);
    if (known && !known.gone) return known;
    const made = this.add(drive, 'Flint', true, this.add(drive, 'Apps', true).id);
    this.apps.set(drive, made);
    return made;
  }

  /** A file that isn't in the recycle bin, by its name (whatever its folder). */
  named(name: string): Item | undefined {
    return [...this.items.values()].find((item) => item.name === name && !item.gone);
  }

  private taken(name: string, parent: string, self?: Item): boolean {
    return [...this.items.values()].some(
      (item) =>
        item !== self &&
        !item.gone &&
        item.parent === parent &&
        item.name.toLowerCase() === name.toLowerCase(),
    );
  }

  /** Renamed (or put back from the recycle bin) by hand, in OneDrive itself. */
  rename(item: Item, name: string): void {
    item.name = name;
    item.moves++;
    this.changed.push(item);
  }

  private view(item: Item): object {
    const last = item.versions.at(-1);
    return {
      id: item.id,
      name: item.name,
      eTag: this.eTag(item),
      cTag: this.cTag(item),
      size: last?.content.length ?? 0,
      createdDateTime: new Date(item.created).toISOString(),
      lastModifiedDateTime: new Date(last?.time ?? item.created).toISOString(),
      parentReference: {
        driveId: item.drive,
        name: this.above(item).at(-1) ?? 'root',
        path: `/drives/${item.drive}/root:${this.above(item)
          .map((name) => `/${encodeURIComponent(name)}`)
          .join('')}`,
      },
      ...(item.description !== '' &&
        !this.noMarks && {
          description: this.organisation
            ? item.description.replaceAll('&', '&amp;').replaceAll(':', '&#58;')
            : item.description,
        }),
      ...(item.folder && { folder: {} }),
    };
  }

  /** OneDrive as this account sees it. */
  drive(address: string): OneDrive {
    const own = this.accounts.get(address) ?? '';
    const json = (body: unknown, status = 200): Response =>
      new Response(status === 204 ? null : JSON.stringify(body), { status });
    const error = (status: number, code: string): Response =>
      json({ error: { code, message: code } }, status);
    const answer = async (path: string, init: RequestInit): Promise<Response> => {
      const method = init.method ?? 'GET';
      const sent = (): Record<string, unknown> =>
        JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<string, unknown>;
      const [where = '', query = ''] = path.split('?');
      const plain = decodeURIComponent(where);
      if (plain === '/me/drive/special/approot') return json(this.view(this.app(own)));
      // Outside it, nothing is there for the narrow access (measured, D-197).
      if (this.narrow && plain.startsWith('/me/')) return error(403, 'accessDenied');
      if (plain === '/me/drive') return json({ id: own });
      if (plain === '/me/drive/root/children') {
        return json(this.view(this.add(own, String(sent()['name']), true)), 201);
      }
      const atRoot = /^\/me\/drive\/root:\/(.+)$/.exec(plain);
      if (atRoot) {
        const found = [...this.items.values()].find(
          (item) => item.drive === own && item.parent === 'root' && item.name === atRoot[1],
        );
        return found ? json(this.view(found)) : error(404, 'itemNotFound');
      }
      const inFolder = /^\/drives\/[^/]+\/items\/([^/]+):\/(.+):\/content$/.exec(plain);
      if (inFolder) {
        const how = /conflictBehavior=(rename|fail)/.exec(decodeURIComponent(query))?.[1];
        expect(how).toBeDefined();
        const [folder = '', wanted = ''] = [inFolder[1], inFolder[2]];
        if (this.items.get(folder)?.gone !== false) return error(404, 'itemNotFound');
        let name = wanted;
        if (how === 'fail' && this.taken(name, folder)) return error(409, 'nameAlreadyExists');
        for (let number = 1; this.taken(name, folder); number++)
          name = wanted.replace(/(\.\w+)$/, ` ${number}$1`);
        const made = this.add(own, name, false, inFolder[1]);
        this.push(made, init.body as Uint8Array);
        return json(this.view(made), 201);
      }
      const byName = /^\/drives\/[^/]+\/items\/([^/:]+):\/([^/]+)$/.exec(plain);
      if (byName) {
        const found = [...this.items.values()].find(
          (item) => item.parent === byName[1] && item.name === byName[2] && !item.gone,
        );
        return found ? json(this.view(found)) : error(404, 'itemNotFound');
      }
      const parts = /^\/drives\/([^/]+)\/items\/([^/]+)(\/.*)?$/.exec(plain);
      const item = this.items.get(parts?.[2] ?? '');
      const rest = parts?.[3] ?? '';
      // Not shared with this account, removed from it, or in the recycle bin: 404 for all.
      if (!item || (item.drive !== own && !item.shared.has(address)))
        return error(404, 'itemNotFound');
      if (this.narrow && !this.within(item, this.app(own))) return error(404, 'itemNotFound');
      if (rest === '/restore' && this.organisation) return error(400, 'notSupported');
      if (rest === '/restore') {
        if (!item.gone) return error(409, 'nameAlreadyExists');
        item.gone = false;
        item.moves++;
        return json(this.view(item));
      }
      if (item.gone) return error(404, 'itemNotFound');
      if (rest === '' && method === 'GET') return json(this.view(item));
      if (rest === '/delta') {
        const token = new URLSearchParams(query).get('token') ?? '';
        const from = token === 'latest' ? this.changed.length : Number(token);
        return json({
          value: this.changed
            .slice(from)
            .filter((each) => this.within(each, item))
            .map((each) => ({ ...this.view(each), ...(each.gone && { deleted: {} }) })),
          '@odata.deltaLink': `https://graph.microsoft.com/v1.0${where}?token=${this.changed.length}`,
        });
      }
      if (rest === '' && method === 'DELETE') {
        item.gone = true;
        this.changed.push(item);
        return json(null, 204);
      }
      if (rest === '' && method === 'PATCH') {
        const { name, description } = sent();
        if (typeof name === 'string') {
          if (this.taken(name, item.parent, item)) return error(409, 'nameAlreadyExists');
          this.rename(item, name);
        }
        if (typeof description !== 'string') return json(this.view(item));
        item.description = description;
        // A description makes a version of its own (R-S4).
        item.marks++;
        this.push(item, item.versions.at(-1)?.content ?? new Uint8Array());
        return json(this.view(item));
      }
      if (rest === '/children' && method === 'POST') {
        const name = String(sent()['name']);
        if (this.taken(name, item.id)) return error(409, 'nameAlreadyExists');
        return json(this.view(this.add(own, name, true, item.id)), 201);
      }
      if (rest === '/children')
        return json({
          value: [...this.items.values()]
            .filter((each) => each.parent === item.id && !each.gone)
            .map((each) => this.view(each)),
        });
      if (rest === '/content' && method === 'GET') {
        const content = item.versions.at(-1)?.content ?? new Uint8Array();
        const then = this.afterRead;
        this.afterRead = null;
        then?.();
        return new Response(Buffer.from(content));
      }
      if (rest === '/content') {
        const expected = new Headers(init.headers).get('If-Match');
        if (expected !== this.eTag(item) && expected !== this.cTag(item))
          return error(412, 'notAllowed');
        const then = this.gap;
        this.gap = null;
        then?.();
        this.push(item, init.body as Uint8Array);
        return json(this.view(item));
      }
      if (rest === '/versions')
        return json({
          value: item.versions
            .map((version, index) => ({
              id: `${index + 1}.0`,
              size: version.content.length,
              lastModifiedDateTime: new Date(version.time).toISOString(),
            }))
            .slice(0, item.versions.length - this.behind)
            .slice(-25)
            .reverse(),
        });
      const old = /^\/versions\/(\d+)\.0\/content$/.exec(rest);
      if (old) {
        const number = Number(old[1]);
        // The newest one can't be asked for as a version (R-S4: 400).
        if (number >= item.versions.length) return error(400, 'invalidRequest');
        return new Response(Buffer.from(item.versions[number - 1]?.content ?? new Uint8Array()));
      }
      if (rest === '/invite') {
        const [who] = sent()['recipients'] as { email: string }[];
        expect(sent()).toMatchObject({ sendInvitation: false, requireSignIn: true });
        if (!who || !this.accounts.has(who.email)) return error(400, 'sharingFailed');
        item.shared.set(who.email, `p-${who.email}`);
        return json({ value: [] });
      }
      const holder = [...this.accounts].find(([, drive]) => drive === item.drive)?.[0] ?? '';
      if (rest === '/permissions')
        return json({
          value: [
            ...[...item.shared].map(([email, id]) => ({
              id,
              roles: ['write'],
              grantedToV2: { siteUser: { displayName: email.split('@')[0], email } },
            })),
            {
              id: 'p-owner',
              roles: ['owner'],
              grantedToV2: { siteUser: { displayName: 'Holder', email: holder } },
            },
          ],
        });
      const permission = /^\/permissions\/(.+)$/.exec(rest);
      if (permission && method === 'DELETE') {
        for (const [email, id] of item.shared) if (id === permission[1]) item.shared.delete(email);
        return json(null, 204);
      }
      return error(400, `unexpected ${method} ${plain}`);
    };
    return new OneDrive({
      token: async (fresh) => (fresh ? 'fresh' : 'token'),
      wait: async (ms) => void this.calls.push(`wait ${ms}`),
      fetch: async (url, init = {}) => {
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        this.calls.push(`${init.method ?? 'GET'} ${path.split('?')[0]}`);
        return this.first.shift() ?? answer(path, init);
      },
    });
  }

  item(fileId: string): Item {
    const item = this.items.get(unpackRef(fileId)?.item ?? '');
    if (!item) throw new Error(`no item ${fileId}`);
    return item;
  }
}
