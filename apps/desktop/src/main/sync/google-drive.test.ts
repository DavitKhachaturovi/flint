/* eslint-disable @typescript-eslint/require-await -- a scripted Drive answers at once. */
/** SYNC-01's check after a write (D-190 Q9): Drive's versions as the sync engine reads them. */
import { describe, expect, it } from 'vitest';
import type { RemoteFile } from '@flint/core/sync';
import { GoogleDrive } from './google-drive.js';
import { RequestPace } from './request-pace.js';

const file: RemoteFile = {
  id: 'f1',
  name: 'Groceries',
  kind: 'list',
  flintId: 'groc',
  revision: 'md5-b',
  size: 1,
  modifiedTime: 0,
  device: null,
};

describe('GoogleDrive.versions', () => {
  it('lists every page, oldest first, each with its content’s MD5 (the revision of a list)', async () => {
    const urls: URL[] = [];
    const drive = new GoogleDrive({
      token: async () => 'token',
      fetch: async (url) => {
        const asked = new URL(url);
        urls.push(asked);
        const second = asked.searchParams.get('pageToken') === 'more';
        return new Response(
          JSON.stringify(
            second
              ? { revisions: [{ id: 'r3', modifiedTime: '2026-03-10T09:02:00.000Z' }] }
              : {
                  nextPageToken: 'more',
                  revisions: [
                    { id: 'r1', md5Checksum: 'md5-a', modifiedTime: '2026-03-10T09:00:00.000Z' },
                    { id: 'r2', md5Checksum: 'md5-b', modifiedTime: '2026-03-10T09:01:00.000Z' },
                  ],
                },
          ),
        );
      },
    });
    expect(await drive.versions(file)).toEqual([
      { id: 'r1', revision: 'md5-a', modifiedTime: Date.UTC(2026, 2, 10, 9, 0) },
      { id: 'r2', revision: 'md5-b', modifiedTime: Date.UTC(2026, 2, 10, 9, 1) },
      { id: 'r3', revision: 'r3', modifiedTime: Date.UTC(2026, 2, 10, 9, 2) },
    ]);
    expect(urls.map((url) => url.pathname)).toEqual(
      Array(2).fill('/drive/v3/files/f1/revisions') as string[],
    );
    expect(urls[0]?.searchParams.get('fields')).toContain('md5Checksum');
  });

  it('tells whether what was read is what was listed, by the content’s MD5 (D-199)', () => {
    const drive = new GoogleDrive({
      token: async () => 'token',
      fetch: async () => new Response(),
    });
    const text = new TextEncoder().encode('hello');
    const listed = { ...file, revision: '5d41402abc4b2a76b9719d911017c592' };
    expect(drive.holds(listed, text)).toBe(true);
    expect(drive.holds(listed, new TextEncoder().encode('other'))).toBe(false);
    // No MD5 given: nothing to tell it by.
    expect(drive.holds({ ...file, revision: 'r-17' }, text)).toBe(true);
  });

  it('reads one version’s content', async () => {
    const urls: string[] = [];
    const drive = new GoogleDrive({
      token: async () => 'token',
      fetch: async (url) => {
        urls.push(url);
        return new Response('old text');
      },
    });
    expect(new TextDecoder().decode(await drive.readVersion(file, 'r1'))).toBe('old text');
    expect(urls[0]).toContain('/files/f1/revisions/r1?alt=media');
  });
});

describe('GoogleDrive, requests side by side (D-199)', () => {
  const FOLDER = 'application/vnd.google-apps.folder';
  const answer = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers });
  /** A scripted Drive; `most`: how many requests were under way at once. */
  const scripted = (reply: (url: URL, init: RequestInit) => Response) => {
    const asked: string[] = [];
    const waits: number[] = [];
    let under = 0;
    const parents: string[] = [];
    const told = { asked, waits, parents, most: 0 };
    let now = 0;
    const drive = new GoogleDrive({
      token: async () => 'token',
      pace: new RequestPace({
        now: () => now,
        wait: async (ms) => {
          waits.push(ms);
          now += ms;
        },
      }),
      fetch: async (url, init) => {
        told.most = Math.max(told.most, ++under);
        const at = new URL(url);
        asked.push(`${init?.method ?? 'GET'} ${at.pathname.replace('/drive/v3/', '')}`);
        const parent = /^'(.+?)' in parents/.exec(at.searchParams.get('q') ?? '')?.[1];
        if (parent !== undefined) parents.push(parent);
        await new Promise((done) => setImmediate(done));
        under--;
        return reply(at, init ?? {});
      },
    });
    return { drive, told };
  };
  const folders = (attachments: string) => (url: URL) => {
    const parent = /^'(.+?)' in parents/.exec(url.searchParams.get('q') ?? '')?.[1];
    if (parent === 'top')
      return answer({
        files: [
          { id: attachments, name: 'attachments', mimeType: FOLDER },
          { id: 'meta', name: '.flint-sync', mimeType: FOLDER },
          { id: 'l', name: 'Trip.md', appProperties: { flintKind: 'list', flintId: 'trip' } },
        ],
      });
    if (parent === 'gone') return answer({ error: {} }, 404);
    return answer({ files: [{ id: `in-${parent}`, name: `${parent}.x` }] });
  };

  it('lists the attachments with the folder from the second time on, the bookkeeping only after it', async () => {
    const { drive, told } = scripted(folders('pictures'));
    const first = await drive.list('top');
    expect(told.most).toBe(1);
    expect((await drive.list('top')).map((file) => file.id)).toEqual(first.map((file) => file.id));
    expect(told.most).toBe(2);
    expect(told.parents).toEqual(['top', 'pictures', 'meta', 'pictures', 'top', 'meta']);
  });

  it('a subfolder that is another by now: the new one is listed', async () => {
    let attachments = 'gone';
    const { drive } = scripted((url) =>
      url.searchParams.get('q')?.startsWith("'gone'") && attachments === 'gone'
        ? answer({ files: [] })
        : folders(attachments)(url),
    );
    await drive.list('top');
    attachments = 'new';
    expect((await drive.list('top')).map((file) => file.id)).toContain('in-new');
  });

  it('pictures made side by side share one new subfolder', async () => {
    let made = 0;
    const { drive, told } = scripted((url, init) => {
      if (init.method !== 'POST') return answer({ files: [] });
      if (url.pathname.startsWith('/upload')) return answer({ id: `f${++made}`, name: 'p' });
      return answer({ id: 'attachments-folder' });
    });
    await Promise.all(
      ['a', 'b', 'c'].map((name) =>
        drive.create('top', 'attachment', name, name, new Uint8Array([1]), 'PC'),
      ),
    );
    expect(told.asked.filter((each) => each === 'POST files')).toHaveLength(1);
    expect(made).toBe(3);
  });

  it('asks the cheap question first, and for the list only when something changed', async () => {
    let latest = '10';
    const { drive, told } = scripted((url) =>
      url.pathname.endsWith('startPageToken')
        ? answer({ startPageToken: latest })
        : answer({
            newStartPageToken: latest,
            changes: [
              { fileId: 'x', file: { name: 'Trip.md', md5Checksum: 'm1', parents: ['top'] } },
              { fileId: 'y', removed: true },
            ],
          }),
    );
    const start = await drive.changesStart();
    expect(await drive.changes(start)).toMatchObject({ fileIds: [], token: '10' });
    expect(told.asked).toEqual(Array(2).fill('GET changes/startPageToken'));
    latest = '12';
    const { fileIds, token, contents } = await drive.changes(start);
    expect({ fileIds, token }).toEqual({ fileIds: ['x', 'y'], token: '12' });
    expect([...contents]).toEqual([['x', { name: 'Trip.md', revision: 'm1', folder: 'top' }]]);
    expect(drive.every(1000)).toBe(1000);
  });

  it('a cheap question that never agrees with the list is given up, the old pace kept', async () => {
    const { drive, told } = scripted((url) =>
      url.pathname.endsWith('startPageToken')
        ? answer({ startPageToken: '11' })
        : answer({ newStartPageToken: '10', changes: [] }),
    );
    for (let ask = 0; ask < 5; ask++) await drive.changes('10');
    expect([drive.every(1000), drive.every(10_000), drive.every(180_000)]).toEqual([
      3_000, 30_000, 180_000,
    ]);
    told.asked.length = 0;
    await drive.changes('10');
    expect(told.asked).toEqual(['GET changes']);
  });

  it('too many requests, also as a 403: waits as asked and tries again; never “full” or “failed”', async () => {
    let left = 2;
    const refused = { error: { errors: [{ reason: 'userRateLimitExceeded' }] } };
    const { drive, told } = scripted(() =>
      left-- > 0 ? answer(refused, 403, { 'Retry-After': '3' }) : new Response('text'),
    );
    await drive.read({ id: 'x' });
    expect(told.waits).toEqual([3_000, 3_000]);
    left = 100;
    await expect(drive.read({ id: 'x' })).rejects.toMatchObject({ problem: 'offline' });
    const full = scripted(() =>
      answer({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } }, 403),
    );
    await expect(full.drive.read({ id: 'x' })).rejects.toMatchObject({ problem: 'quota' });
    // Another quota than the storage's, and too many invites: neither, and not tried again.
    for (const reason of ['quotaExceeded', 'sharingRateLimitExceeded']) {
      const other = scripted(() => answer({ error: { errors: [{ reason }] } }, 403));
      await expect(other.drive.read({ id: 'x' })).rejects.toMatchObject({ problem: 'other' });
      expect(other.told.asked).toHaveLength(1);
    }
  });
});
