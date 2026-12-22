/* eslint-disable @typescript-eslint/require-await -- a scripted Drive answers at once. */
/** SYNC-01's check after a write (D-190 Q9): Drive's versions as the sync engine reads them. */
import { describe, expect, it } from 'vitest';
import type { RemoteFile } from '@flint/core/sync';
import { GoogleDrive } from './google-drive.js';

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
