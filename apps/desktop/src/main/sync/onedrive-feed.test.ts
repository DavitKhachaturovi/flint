/** S5: OneDrive's change feed, on a scripted Graph that answers as R-S4 measured (docs/06 §8). */
import { describe, expect, it } from 'vitest';
import type { FeedSource } from './change-feed.js';
import { Graph } from './graph.fake.js';
import { oneDriveFiles } from './onedrive-files.js';
import { bothFeeds, noFeed, oneDriveFeed, oneDriveFolderFeed } from './onedrive-feed.js';
import { OneDrive, packRef } from './onedrive.js';

const BASE = 'https://graph.microsoft.com/v1.0';
const MINE = 'aaaaaaaaaaaaaaaa';
const THEIRS = 'bbbbbbbbbbbbbbbb';
const own = packRef({ drive: MINE, item: 'AAAAAAAAAAAAAAAA!s1' });
const own2 = packRef({ drive: MINE, item: 'AAAAAAAAAAAAAAAA!s2' });
const theirs = packRef({ drive: THEIRS, item: 'BBBBBBBBBBBBBBBB!s1' });
const theirs2 = packRef({ drive: THEIRS, item: 'BBBBBBBBBBBBBBBB!s2' });

/** Every item's changes, in order; a delta link names how many were seen. */
function graph() {
  const log: { id: string; eTag: string; deleted: boolean; name: string }[] = [];
  const gone = new Set<string>();
  const calls: string[] = [];
  /** An answer names its item even when nothing changed. */
  const state = { repeats: false, expired: false, link: BASE, pageSize: 100 };
  const answer = (path: string): Response => {
    calls.push(path);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (path.startsWith('/me/drive?')) return json({ id: MINE.toUpperCase() });
    const [where = '', query = ''] = path.split('?');
    const at = /^(?:\/me\/drive\/root|\/drives\/([^/]+)\/items\/([^/]+))\/delta$/.exec(
      decodeURIComponent(where),
    );
    if (!at) return json({ error: { code: 'unexpected' } }, 400);
    const item = at[2];
    if (item !== undefined && gone.has(item)) return json({ error: { code: 'itemNotFound' } }, 404);
    const token = new URLSearchParams(query).get('token') ?? '';
    if (token !== 'latest' && state.expired)
      return json({ error: { code: 'resyncRequired' } }, 410);
    const from = token === 'latest' ? log.length : Number(token);
    const inIt = (each: { id: string }): boolean =>
      item === undefined ? each.id.startsWith(MINE.toUpperCase()) : each.id === item;
    const to = Math.min(log.length, from + state.pageSize);
    let value = log.slice(from, to).filter(inIt);
    if (state.repeats && value.length === 0 && token !== 'latest')
      value = log.filter(inIt).slice(-1);
    return json({
      value: value.map(({ id, eTag, deleted, name }) => ({
        id,
        eTag,
        name,
        ...(deleted && { deleted: {} }),
      })),
      [to < log.length ? '@odata.nextLink' : '@odata.deltaLink']:
        `${state.link}${where}?token=${to}`,
    });
  };
  const drive = new OneDrive({
    fetch: (url) => Promise.resolve(answer(url.slice(BASE.length))),
    token: () => Promise.resolve('token'),
    wait: () => Promise.resolve(),
  });
  let version = 0;
  const change = (id: string, deleted = false, name = 'a file'): void =>
    void log.push({ id, eTag: `"{x},${++version}"`, deleted, name });
  return { drive, change, gone, calls, state };
}

describe('OneDrive’s change feed', () => {
  it('its own files in one call, others’ one by one; only the spaces’ files count', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => [own, own2, theirs, theirs2]);
    g.change('AAAAAAAAAAAAAAAA!s1');
    let token = await feed.changesStart();
    const next = async (): Promise<readonly string[]> => {
      const answer = await feed.changes(token);
      token = answer.token;
      return answer.fileIds;
    };
    expect(await next()).toEqual([]);
    g.change('AAAAAAAAAAAAAAAA!s2');
    g.change('BBBBBBBBBBBBBBBB!s1');
    g.change('AAAAAAAAAAAAAAAA!sHolidayPhoto');
    g.calls.length = 0;
    expect([...(await next())].sort()).toEqual([own2, theirs].sort());
    expect(g.calls).toHaveLength(3);
    expect(await next()).toEqual([]);
  });

  it('an answer that repeats a file unchanged starts nothing; pages are followed', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => [own, theirs]);
    let { token } = { token: await feed.changesStart() };
    g.state.pageSize = 1;
    g.change('AAAAAAAAAAAAAAAA!other');
    g.change('AAAAAAAAAAAAAAAA!s1');
    g.change('BBBBBBBBBBBBBBBB!s1');
    const first = await feed.changes(token);
    expect([...first.fileIds].sort()).toEqual([own, theirs].sort());
    token = first.token;
    g.state.repeats = true;
    for (let each = 0; each < 3; each++) {
      const again = await feed.changes(token);
      expect(again.fileIds).toEqual([]);
      token = again.token;
    }
  });

  it('your other device’s new space is seen, with no space here yet; other files are not', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => []);
    let token = await feed.changesStart();
    const next = async (): Promise<readonly string[]> => {
      const answer = await feed.changes(token);
      token = answer.token;
      return answer.fileIds;
    };
    g.change('AAAAAAAAAAAAAAAA!photo', false, 'Holiday.jpg');
    expect(await next()).toEqual([]);
    g.change('AAAAAAAAAAAAAAAA!mine', false, 'Home.flintmine');
    expect(await next()).toEqual([
      packRef({ drive: MINE.toUpperCase(), item: 'AAAAAAAAAAAAAAAA!mine' }),
    ]);
    g.state.repeats = true;
    expect(await next()).toEqual([]);
  });

  it('a space joined later is asked for once, then watched; one left is no longer asked', async () => {
    const g = graph();
    let files: string[] = [];
    const feed = oneDriveFeed(g.drive, () => files);
    let token = await feed.changesStart();
    // No OneDrive space yet: only its own drive is watched, for one your other device makes.
    expect(g.calls).toEqual(['/me/drive/root/delta?token=latest']);
    files = [own, theirs];
    const joined = await feed.changes(token);
    expect([...joined.fileIds].sort()).toEqual([own, theirs].sort());
    token = joined.token;
    g.change('BBBBBBBBBBBBBBBB!s1');
    const changed = await feed.changes(token);
    expect(changed.fileIds).toEqual([theirs]);
    files = [own];
    g.calls.length = 0;
    await feed.changes(changed.token);
    expect(g.calls).toHaveLength(1);
  });

  it('removed from a space: said once, and the other spaces go on', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => [theirs, theirs2]);
    let token = await feed.changesStart();
    g.gone.add('BBBBBBBBBBBBBBBB!s1');
    g.change('BBBBBBBBBBBBBBBB!s2');
    const answer = await feed.changes(token);
    expect([...answer.fileIds].sort()).toEqual([theirs, theirs2].sort());
    token = answer.token;
    g.calls.length = 0;
    expect((await feed.changes(token)).fileIds).toEqual([]);
    // The other space's file and the account's own drive; the one that is gone no more.
    expect(g.calls).toHaveLength(2);
  });

  it('an own file in the recycle bin is a change', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => [own]);
    const token = await feed.changesStart();
    g.change('AAAAAAAAAAAAAAAA!s1', true);
    expect((await feed.changes(token)).fileIds).toEqual([own]);
  });

  it('a link too old fails (the feed starts afresh); a link to another address is never followed', async () => {
    const g = graph();
    const feed = oneDriveFeed(g.drive, () => [own]);
    const token = await feed.changesStart();
    g.state.expired = true;
    await expect(feed.changes(token)).rejects.toThrow('410');
    g.state.expired = false;
    g.state.link = 'https://graph.microsoft.com.example/v1.0';
    await expect(feed.changesStart()).rejects.toThrow('no link');
  });
});

describe('your own lists’ folder (SYNC-01, D-197)', () => {
  it('names what changed in it, with the narrow access; another folder starts afresh', async () => {
    const scripted = new Graph();
    scripted.narrow = true;
    const drive = scripted.drive('alex@example.com');
    const files = oneDriveFiles(drive);
    const { id } = await files.folder(null, 'Flint');
    let folder: string | null = null;
    const feed = oneDriveFolderFeed(drive, () => folder);
    let token = await feed.changesStart();
    const next = async (): Promise<readonly string[]> => {
      const answer = await feed.changes(token);
      token = answer.token;
      expect(answer.spaces).toBe(false);
      return answer.fileIds;
    };
    expect(await next()).toEqual([]);
    // Your lists are here from now on.
    folder = id;
    expect(await next()).toEqual([]);
    const list = await files.create(id, 'list', 'Trip', 'l-1', new Uint8Array([1]), 'LAPTOP');
    expect(await next()).toContain(list.id);
    expect(await next()).toEqual([]);
    await files.trash(list);
    expect(await next()).toEqual([list.id]);
    folder = 'another';
    await expect(next()).rejects.toMatchObject({ status: 404 });
  });

  it('beside the spaces of the same account: both are asked, each with its own place', async () => {
    const source = (name: string, spaces?: boolean): FeedSource => ({
      changesStart: () => Promise.resolve(`${name}0`),
      changes: (token) =>
        Promise.resolve({
          fileIds: [token],
          token: `${name}${Number(token.slice(1)) + 1}`,
          ...(spaces !== undefined && { spaces }),
        }),
    });
    const quiet = bothFeeds(source('a', false), source('b', false));
    const first = await quiet.changes(await quiet.changesStart());
    expect(first).toMatchObject({ fileIds: ['a0', 'b0'], spaces: false });
    expect((await quiet.changes(first.token)).fileIds).toEqual(['a1', 'b1']);
    // One that doesn't say may have a space among them.
    const told = bothFeeds(source('a'), source('b', false));
    expect((await told.changes(await told.changesStart())).spaces).toBe(true);
  });
});

it('one of the two sources may start or end while the account is watched', async () => {
  const source = (name: string): FeedSource => ({
    changesStart: () => Promise.resolve(`${name} 0`),
    changes: (token) => {
      expect(token.startsWith(name)).toBe(true);
      return Promise.resolve({ fileIds: [name], token: `${name} 1` });
    },
  });
  // Spaces only, then your own lists are there too, then only they are.
  const first = await bothFeeds(source('spaces'), noFeed).changesStart();
  const second = await bothFeeds(source('spaces'), source('own')).changes(first);
  expect(second.fileIds).toEqual(['spaces']);
  const third = await bothFeeds(source('spaces'), source('own')).changes(second.token);
  expect(third.fileIds).toEqual(['spaces', 'own']);
  const last = await bothFeeds(noFeed, source('own')).changes(third.token);
  expect(last).toMatchObject({ fileIds: ['own'] });
});

it('asks at most twice a second for an account, however many files others share (D-199)', async () => {
  const scripted = new Graph();
  const own = scripted.drive('alex@example.com');
  const shared = ['a', 'b', 'c', 'd'].map((item) => packRef({ drive: 'others', item }));
  const feed = oneDriveFeed(own, () => shared);
  expect(feed.every?.(1_000)).toBe(1_000);
  await feed.changesStart().catch(() => undefined);
  expect(feed.every?.(1_000)).toBe(2_500);
  expect(feed.every?.(10_000)).toBe(10_000);
  expect(bothFeeds(feed, noFeed).every?.(1_000)).toBe(2_500);
  // (The app makes the feed anew for each look.)
  expect(oneDriveFeed(own, () => shared).every?.(1_000)).toBe(2_500);
});
