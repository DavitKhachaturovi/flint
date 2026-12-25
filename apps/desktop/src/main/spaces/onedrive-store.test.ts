/* eslint-disable @typescript-eslint/require-await -- a scripted Graph answers at once. */
/**
 * SPACE-02 (S5): OneDrive as a space store, against a scripted Microsoft Graph (no network) that
 * answers as the real one did in R-S4 (docs/06 §8).
 */
import { SpaceStoreError, writeSafely, type Merge3, type SpaceStore } from '@flint/core/spaces';
import { describe, expect, it } from 'vitest';
import { OneDrive, packRef, unpackRef } from '../sync/onedrive.js';
import { oneDriveSpaceStore } from './onedrive-store.js';

const FOLDER = 'Flint spaces (development)';
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

interface Item {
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
class Graph {
  /** Listings and items come without their descriptions. */
  noMarks = false;
  readonly accounts = new Map<string, string>([
    ['alex@example.com', 'aaaaaaaaaaaaaaaa'],
    ['sam@example.com', 'bbbbbbbbbbbbbbbb'],
  ]);
  readonly items = new Map<string, Item>();
  readonly calls: string[] = [];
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
  }

  eTag(item: Item): string {
    return `"{${item.id.slice(-8)}},${item.versions.length + item.moves}"`;
  }

  /** The content's tag: only a write moves it. */
  cTag(item: Item): string {
    return `"c:{${item.id.slice(-8)}},${item.versions.length - item.marks}"`;
  }

  /** Renamed (or put back from the recycle bin) by hand, in OneDrive itself. */
  rename(item: Item, name: string): void {
    item.name = name;
    item.moves++;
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
      parentReference: { driveId: item.drive },
      ...(item.description !== '' && !this.noMarks && { description: item.description }),
      ...(item.folder && { folder: {} }),
    };
  }

  as(address: string): SpaceStore {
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
        expect(decodeURIComponent(query)).toContain('conflictBehavior=rename');
        let name = inFolder[2] ?? '';
        const taken = (): boolean =>
          [...this.items.values()].some((item) => item.name === name && !item.gone);
        if (taken()) name = name.replace(/(\.\w+)$/, ' 1$1');
        const made = this.add(own, name, false, inFolder[1]);
        this.push(made, init.body as Uint8Array);
        return json(this.view(made), 201);
      }
      const parts = /^\/drives\/([^/]+)\/items\/([^/]+)(\/.*)?$/.exec(plain);
      const item = this.items.get(parts?.[2] ?? '');
      const rest = parts?.[3] ?? '';
      // Not shared with this account, removed from it, or in the recycle bin: 404 for all.
      if (!item || item.gone || (item.drive !== own && !item.shared.has(address)))
        return error(404, 'itemNotFound');
      if (rest === '' && method === 'GET') return json(this.view(item));
      if (rest === '' && method === 'DELETE') {
        item.gone = true;
        return json(null, 204);
      }
      if (rest === '' && method === 'PATCH') {
        item.description = String(sent()['description']);
        // A description makes a version of its own (R-S4).
        item.marks++;
        this.push(item, item.versions.at(-1)?.content ?? new Uint8Array());
        return json(this.view(item));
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
    const drive = new OneDrive({
      token: async (fresh) => (fresh ? 'fresh' : 'token'),
      wait: async (ms) => void this.calls.push(`wait ${ms}`),
      fetch: async (url, init = {}) => {
        const path = url.replace('https://graph.microsoft.com/v1.0', '');
        this.calls.push(`${init.method ?? 'GET'} ${path.split('?')[0]}`);
        return this.first.shift() ?? answer(path, init);
      },
    });
    return oneDriveSpaceStore({ drive, folderName: FOLDER });
  }

  item(fileId: string): Item {
    const item = this.items.get(unpackRef(fileId)?.item ?? '');
    if (!item) throw new Error(`no item ${fileId}`);
    return item;
  }
}

async function shared() {
  const graph = new Graph();
  const alex = graph.as('alex@example.com');
  const sam = graph.as('sam@example.com');
  const { id } = await alex.create('Home.flintspace', 'x/y', encode('start'));
  await alex.share([id], 'sam@example.com');
  return { graph, alex, sam, id };
}

/** Lines added by either side kept, taken out by either gone. */
const merge: Merge3 = (base, mine, theirs) => {
  const set = (bytes: Uint8Array | null): string[] =>
    decode(bytes ?? new Uint8Array())
      .split('\n')
      .filter((line) => line !== '');
  const [b, m, t] = [set(base), set(mine), set(theirs)];
  const kept = [...new Set([...m, ...t])].filter(
    (line) => !b.includes(line) || (m.includes(line) && t.includes(line)),
  );
  return encode(kept.sort().join('\n'));
};

describe('a file’s reference', () => {
  it('goes into links and file names, and only its own form reads back', () => {
    const ref = {
      drive: 'aaaaaaaaaaaaaaaa',
      item: 'AAAAAAAAAAAAAAAA!s00000000000000000000000000000001',
    };
    const text = packRef(ref);
    expect(text).toMatch(/^[A-Za-z0-9_-]{10,200}$/);
    expect(unpackRef(text)).toEqual(ref);
    for (const bad of ['', 'x', `${text}=`, `${text}A`, packRef({ ...ref, item: '../me' }), '%%'])
      expect(unpackRef(bad)).toBeNull();
  });
});

describe('oneDriveSpaceStore', () => {
  it('makes files in the account’s own folder, marked, never over one of the same name', async () => {
    const { graph, alex, id } = await shared();
    const second = await alex.create('Home.flintspace', 'x/y', encode('other'));
    expect(second.id).not.toBe(id);
    const folders = [...graph.items.values()].filter((item) => item.folder);
    expect(folders.map((item) => item.name)).toEqual([FOLDER]);
    expect(graph.item(second.id)).toMatchObject({
      name: 'Home 1.flintspace',
      parent: folders[0]?.id,
      description: 'Flint space',
    });
  });

  it('the invited account opens the same file by its reference, with the same revision', async () => {
    const { alex, sam, id } = await shared();
    const [mine, theirs] = [await alex.read(id), await sam.read(id)];
    expect(decode(theirs.content)).toBe('start');
    expect(theirs.ref).toEqual(mine.ref);
    expect(theirs.ref.id).toBe(id);
  });

  it('a write over a revision that has moved on is refused as changed, whichever way Graph says it', async () => {
    const { graph, alex, sam, id } = await shared();
    const { revision } = await alex.info(id);
    await sam.write(id, encode('sam'), revision);
    await expect(alex.write(id, encode('alex'), revision)).rejects.toMatchObject({
      problem: 'changed',
    });
    graph.first.push(
      new Response(JSON.stringify({ error: { code: 'resourceModified' } }), { status: 409 }),
    );
    await expect(alex.write(id, encode('alex'), revision)).rejects.toMatchObject({
      problem: 'changed',
    });
  });

  it('lists revisions oldest first, each readable, the newest being the file itself', async () => {
    const { alex, id } = await shared();
    for (const text of ['one', 'two'])
      await alex.write(id, encode(text), (await alex.info(id)).revision);
    const list = await alex.revisions(id);
    expect(list.at(-1)?.revision).toBe((await alex.info(id)).revision);
    const contents = [];
    for (const { revision, size } of list) {
      const content = await alex.readRevision(id, revision);
      expect(content.length).toBe(size);
      contents.push(decode(content));
    }
    expect(contents).toEqual(['start', 'start', 'one', 'two']);
    expect(list.map((each) => each.modifiedTime)).toEqual(
      [...list].map((each) => each.modifiedTime).sort((a, b) => a - b),
    );
  });

  it('someone writing while the newest revision is read: its own content all the same', async () => {
    const { graph, alex, id } = await shared();
    const { revision } = await alex.info(id);
    graph.afterRead = () => graph.push(graph.item(id), encode('sam'));
    expect(decode(await alex.readRevision(id, revision))).toBe('start');
  });

  it('both writes accepted at once: what was replaced is merged back (R-S4, D-190 Q9)', async () => {
    const { graph, alex, id } = await shared();
    graph.gap = () => graph.push(graph.item(id), encode('sam\nstart'));
    const done = await writeSafely(alex, id, encode('start'), encode('alex\nstart'), merge);
    expect(decode(done.content)).toBe('alex\nsam\nstart');
    expect(decode((await alex.read(id)).content)).toBe('alex\nsam\nstart');
  });

  it.each([1, 2, 3])(
    'renamed or put back by hand in OneDrive (%i times), a file goes on: saved, and what was replaced merged back (D-197)',
    async (times) => {
      const { graph, alex, id } = await shared();
      const item = graph.item(id);
      for (let n = 0; n < times; n++) graph.rename(item, `Ours ${n}.flintspace`);
      // Every revision is still told and read as itself, the newest being the file.
      const before = await alex.revisions(id);
      expect(before.at(-1)?.revision).toBe((await alex.info(id)).revision);
      for (const { revision } of before)
        expect(decode(await alex.readRevision(id, revision))).toBe('start');
      const plain = await writeSafely(alex, id, encode('start'), encode('start\none'), merge);
      expect(decode(plain.content)).toBe('one\nstart');
      graph.gap = () => graph.push(item, encode('one\nsam\nstart'));
      const written = await writeSafely(alex, id, plain.content, encode('alex\none\nstart'), merge);
      expect(decode(written.content)).toBe('alex\none\nsam\nstart');
      expect(decode((await alex.read(id)).content)).toBe('alex\none\nsam\nstart');
    },
  );

  it('members with their addresses; removed, the file is gone for them', async () => {
    const { alex, sam, id } = await shared();
    expect(await sam.members(id)).toEqual([
      { name: 'sam', address: 'sam@example.com', owner: false },
      { name: 'Holder', address: 'alex@example.com', owner: true },
    ]);
    expect([await alex.owned?.(id), await sam.owned?.(id)]).toEqual([true, false]);
    await alex.unshare([id], ' Sam@example.com ');
    await expect(sam.info(id)).rejects.toMatchObject({ problem: 'gone' });
    // Never the owner's own access.
    await alex.unshare([id], 'alex@example.com');
    expect(await alex.members(id)).toHaveLength(1);
  });

  it('an address with no Microsoft account, a file in the recycle bin, a reference that is none', async () => {
    const { graph, alex, sam, id } = await shared();
    await expect(alex.share([id], 'nobody@example.com')).rejects.toMatchObject({
      problem: 'no-account',
    });
    // Refused for another reason: not "gone" (a space that syncs would end); its status is kept.
    graph.first.push(new Response('{"error":{"code":"invalidRequest"}}', { status: 400 }));
    await expect(sam.info(id)).rejects.toMatchObject({
      problem: 'other',
      cause: { status: 400, code: 'invalidRequest' },
    });
    await alex.trash([id]);
    await expect(sam.read(id)).rejects.toMatchObject({ problem: 'gone' });
    await expect(alex.info('1AbCdEfGhIjKlMnOp')).rejects.toBeInstanceOf(SpaceStoreError);
  });

  it('your own file for a space: made once, found again from another device, never someone else’s', async () => {
    const graph = new Graph();
    const alex = graph.as('alex@example.com');
    // Looking makes nothing.
    expect(await alex.mines()).toEqual([]);
    expect(graph.items.size).toBe(0);
    const mine = await alex.mine('s-home1', 'Home.flintmine');
    const other = graph.as('alex@example.com');
    expect((await other.mine('s-home1', 'Home.flintmine')).id).toBe(mine.id);
    expect((await other.mine('s-home1', 'Home.flintmine', mine.id)).id).toBe(mine.id);
    expect((await other.mine('s-trip2', 'Trip.flintmine', mine.id)).id).not.toBe(mine.id);
    expect((await other.mines()).map((each) => each.space)).toEqual(['s-home1', 's-trip2']);
    expect(await graph.as('sam@example.com').mines()).toEqual([]);
    // Without the mark (Graph may leave descriptions out of a listing): by its name and content.
    graph.noMarks = true;
    const third = graph.as('alex@example.com');
    expect((await third.mines()).map((each) => each.space)).toEqual(['s-home1', 's-trip2']);
    expect((await third.mine('s-home1', 'Home.flintmine')).id).toBe(mine.id);
    expect((await third.mine('s-home1', 'Home.flintmine', mine.id)).id).toBe(mine.id);
  });

  it('waits as long as OneDrive asks, renews a refused sign-in once, and says when it is full', async () => {
    const { graph, alex, id } = await shared();
    graph.calls.length = 0;
    graph.first.push(new Response('{}', { status: 429, headers: { 'Retry-After': '7' } }));
    await alex.info(id);
    expect(graph.calls).toContain('wait 7000');
    graph.first.push(new Response('{}', { status: 401 }));
    await alex.info(id);
    graph.first.push(new Response('{}', { status: 401 }), new Response('{}', { status: 401 }));
    await expect(alex.info(id)).rejects.toMatchObject({ problem: 'auth' });
    graph.first.push(
      new Response(JSON.stringify({ error: { code: 'insufficientStorage' } }), { status: 507 }),
    );
    await expect(alex.write(id, encode('x'), 'any')).rejects.toMatchObject({ problem: 'quota' });
    for (let n = 0; n < 4; n++) graph.first.push(new Response('{}', { status: 503 }));
    await expect(alex.info(id)).rejects.toMatchObject({ problem: 'offline' });
  });
});
