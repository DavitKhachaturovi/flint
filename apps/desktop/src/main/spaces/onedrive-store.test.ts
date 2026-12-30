/**
 * SPACE-02 (S5): OneDrive as a space store, against a scripted Microsoft Graph (no network) that
 * answers as the real one did in R-S4 (docs/06 §8).
 */
import { SpaceStoreError, writeSafely, type Merge3, type SpaceStore } from '@flint/core/spaces';
import { describe, expect, it } from 'vitest';
import { Graph } from '../sync/graph.fake.js';
import { packRef, unpackRef } from '../sync/onedrive.js';
import { oneDriveSpaceStore } from './onedrive-store.js';

const FOLDER = 'Flint spaces (development)';
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const graphStore = (graph: Graph, address: string): SpaceStore =>
  oneDriveSpaceStore({ drive: graph.drive(address), folderName: FOLDER });

async function shared() {
  const graph = new Graph();
  const alex = graphStore(graph, 'alex@example.com');
  const sam = graphStore(graph, 'sam@example.com');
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

  it('an organisation’s OneDrive that doesn’t share with an address: outside it, not without an account (D-222)', async () => {
    const graph = new Graph();
    graph.accounts.set('kim@contoso.example', 'b!Contoso_0123456789');
    const kim = graphStore(graph, 'kim@contoso.example');
    const { id } = await kim.create('Team.flintspace', '', encode('x'));
    await expect(kim.share([id], 'nobody@example.com')).rejects.toMatchObject({
      problem: 'outside',
    });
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
    const alex = graphStore(graph, 'alex@example.com');
    // Looking makes nothing.
    expect(await alex.mines()).toEqual([]);
    expect(graph.items.size).toBe(0);
    const mine = await alex.mine('s-home1', 'Home.flintmine');
    const other = graphStore(graph, 'alex@example.com');
    expect((await other.mine('s-home1', 'Home.flintmine')).id).toBe(mine.id);
    expect((await other.mine('s-home1', 'Home.flintmine', mine.id)).id).toBe(mine.id);
    expect((await other.mine('s-trip2', 'Trip.flintmine', mine.id)).id).not.toBe(mine.id);
    expect((await other.mines()).map((each) => each.space)).toEqual(['s-home1', 's-trip2']);
    expect(await graphStore(graph, 'sam@example.com').mines()).toEqual([]);
    // An organisation's OneDrive, with its own way to write the mark (D-222): no file is read.
    graph.organisation = true;
    const work = graphStore(graph, 'alex@example.com');
    graph.calls.length = 0;
    expect((await work.mines()).map((each) => each.space)).toEqual(['s-home1', 's-trip2']);
    expect(graph.calls.filter((call) => call.includes('content'))).toEqual([]);
    // Without the mark (Graph may leave descriptions out of a listing): by its name and content.
    graph.noMarks = true;
    const third = graphStore(graph, 'alex@example.com');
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
