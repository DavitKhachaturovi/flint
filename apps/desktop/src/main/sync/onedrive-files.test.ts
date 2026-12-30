/**
 * SYNC-01 (D-197): your own lists in OneDrive, against a scripted Microsoft Graph (no network) that
 * answers as the real one did.
 */
import type { Drive, RemoteFile } from '@flint/core/sync';
import { beforeEach, describe, expect, it } from 'vitest';
import { Graph } from './graph.fake.js';
import { oneDriveFiles } from './onedrive-files.js';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const list = (id: string, body = '- [ ] milk'): Uint8Array =>
  encode(`---\nflint: 1\nid: ${id}\n---\n${body}\n`);

let graph: Graph;
let drive: Drive;
let folder: string;

beforeEach(async () => {
  graph = new Graph();
  graph.narrow = true;
  drive = oneDriveFiles(graph.drive('alex@example.com'));
  folder = (await drive.folder(null, 'Flint')).id;
});

const make = (name: string, id: string): Promise<RemoteFile> =>
  drive.create(folder, 'list', name, id, list(id), 'DESKTOP');

describe('the folder', () => {
  it('is the app’s own; a development build’s is one in it; known by its ID wherever it is', async () => {
    expect(await drive.folder(null, 'Flint')).toEqual({
      id: folder,
      path: 'My files › Apps › Flint',
    });
    const other = await drive.folder(null, 'Flint (development)');
    expect(other.path).toBe('My files › Apps › Flint › Flint (development)');
    expect(await drive.folder(null, 'Flint (development)')).toEqual(other);
    expect(await drive.folder(other.id, 'Flint (development)')).toEqual(other);
    graph.rename(graph.app('aaaaaaaaaaaaaaaa'), 'Meine Listen');
    expect((await drive.folder(folder, 'Flint')).path).toBe('My files › Apps › Meine Listen');
  });

  it('in the recycle bin: gone, said as such', async () => {
    const item = graph.items.get(folder);
    if (item) item.gone = true;
    await expect(drive.folder(folder, 'Flint')).rejects.toMatchObject({ problem: 'folder-gone' });
    await expect(drive.list(folder)).rejects.toMatchObject({ problem: 'folder-gone' });
  });

  it('asks for nothing outside it', async () => {
    await make('Trip', 'l-1');
    await drive.list(folder);
    const outside = graph.calls.filter((call) => /\/me\/drive\/root/.test(call));
    expect(outside).toEqual([]);
  });
});

describe('files', () => {
  it('lists, attachments and bookkeeping are told apart, each with its ID', async () => {
    await make('Trip', 'l-1');
    await drive.create(folder, 'attachment', 'map.png', 'map.png', encode('png'), 'DESKTOP');
    await drive.create(folder, 'meta', 'items.json', 'items.json', encode('{}'), 'DESKTOP');
    graph.push(
      graph.add('aaaaaaaaaaaaaaaa', 'notes from a friend.md', false, folder),
      encode('hello'),
    );
    graph.push(graph.add('aaaaaaaaaaaaaaaa', 'photo.jpg', false, folder), encode('jpg'));
    // Another PC, that made none of them.
    const files = await oneDriveFiles(graph.drive('alex@example.com')).list(folder);
    expect(files.map(({ kind, name, flintId }) => [kind, name, flintId])).toEqual([
      ['list', 'Trip', 'l-1'],
      ['attachment', 'map.png', 'map.png'],
      ['meta', 'items.json', 'items.json'],
    ]);
  });

  it('a list cut off before its mark was set is found by its text, and marked', async () => {
    graph.push(graph.add('aaaaaaaaaaaaaaaa', 'Trip.md', false, folder), list('l-1'));
    expect(await drive.list(folder)).toMatchObject([
      { kind: 'list', flintId: 'l-1', name: 'Trip' },
    ]);
    expect(graph.named('Trip.md')?.description).toBe('Flint list: l-1');
    // Its content counts as the same.
    const [first] = await drive.list(folder);
    expect((await drive.versions(first as RemoteFile)).at(-1)?.revision).toBe(first?.revision);
  });

  it('an organisation’s OneDrive: its marks are read, and none is set again (D-222)', async () => {
    graph.organisation = true;
    await make('Trip', 'l-1');
    const versions = (): number | undefined => graph.named('Trip.md')?.versions.length;
    const before = versions();
    // Another PC, which hasn't read the list: known by its mark alone.
    const other = oneDriveFiles(graph.drive('alex@example.com'));
    graph.calls.length = 0;
    for (let sync = 0; sync < 3; sync++)
      expect(await other.list(folder)).toMatchObject([{ kind: 'list', flintId: 'l-1' }]);
    expect(graph.calls.filter((call) => /PATCH|content/.test(call))).toEqual([]);
    expect(versions()).toBe(before);
  });

  it('a mark that never comes back is set once, not at every sync (D-222)', async () => {
    graph.noMarks = true;
    await make('Trip', 'l-1');
    const versions = (): number | undefined => graph.named('Trip.md')?.versions.length;
    const before = versions() ?? 0;
    for (let sync = 0; sync < 3; sync++)
      expect(await drive.list(folder)).toMatchObject([{ kind: 'list', flintId: 'l-1' }]);
    expect(versions()).toBeLessThanOrEqual(before + 1);
  });

  it('a copy made by hand is not taken for the list', async () => {
    const { id } = await make('Trip', 'l-1');
    graph.push(graph.add('aaaaaaaaaaaaaaaa', 'Trip - Copy.md', false, folder), list('l-1', 'old'));
    expect((await drive.list(folder)).map((file) => file.id)).toEqual([id]);
  });

  it('a name that is taken gets a number: a new list, a renamed one; its case may change', async () => {
    const trip = await make('Trip', 'l-1');
    const other = await make('trip', 'l-2');
    expect(other.name).toBe('trip 1');
    const plans = await make('Plans', 'l-3');
    expect((await drive.update(plans, null, { name: 'TRIP', device: 'D' })).name).toBe('TRIP 2');
    expect((await drive.update(trip, null, { name: 'TRIP', device: 'D' })).name).toBe('TRIP');
  });

  it('bookkeeping made by two PCs at once: the second reads it on its next run', async () => {
    await drive.create(folder, 'meta', 'items.json', 'items.json', encode('{}'), 'DESKTOP');
    const second = oneDriveFiles(graph.drive('alex@example.com'));
    await expect(
      second.create(folder, 'meta', 'items.json', 'items.json', encode('[]'), 'LAPTOP'),
    ).rejects.toMatchObject({ problem: 'changed' });
    expect((await second.list(folder)).filter((file) => file.kind === 'meta')).toHaveLength(1);
  });
});

describe('revisions', () => {
  it('a write moves it, a rename doesn’t; every version is told and read as itself', async () => {
    const made = await make('Trip', 'l-1');
    const renamed = await drive.update(made, null, { name: 'Tour', device: 'D' });
    expect(renamed.revision).toBe(made.revision);
    const written = await drive.update(renamed, list('l-1', 'two'), {
      device: 'D',
      expect: renamed.revision,
    });
    expect(written.revision).not.toBe(made.revision);
    const versions = await drive.versions(written);
    expect(versions.at(-1)).toMatchObject({ id: written.version, revision: written.revision });
    expect(versions.at(-2)).toMatchObject({ id: renamed.version, revision: made.revision });
    const texts = [];
    for (const { id } of versions) texts.push(decode(await drive.readVersion(written, id)));
    expect(texts.map((text) => text.includes('two'))).toEqual([false, false, true]);
  });

  it('a write over another PC’s is refused', async () => {
    const made = await make('Trip', 'l-1');
    await drive.update(made, list('l-1', 'theirs'), { device: 'L', expect: made.revision });
    await expect(
      drive.update(made, list('l-1', 'mine'), { device: 'D', expect: made.revision }),
    ).rejects.toMatchObject({ problem: 'changed' });
  });

  it('a list of versions still lacking the newest doesn’t pass for a whole one', async () => {
    const made = await make('Trip', 'l-1');
    const written = await drive.update(made, list('l-1', 'two'), {
      device: 'D',
      expect: made.revision,
    });
    graph.behind = 1;
    const versions = await oneDriveFiles(graph.drive('alex@example.com')).versions(written);
    expect(versions.at(-1)?.revision).toBe(made.revision);
    expect(versions.some((each) => each.id === written.version)).toBe(false);
  });
});

describe('the recycle bin', () => {
  it('a deleted list can’t be read there, and comes back as the same file with its versions', async () => {
    const made = await make('Trip', 'l-1');
    const written = await drive.update(made, list('l-1', 'two'), {
      device: 'D',
      expect: made.revision,
    });
    await drive.trash(written);
    await drive.trash(written); // Another PC's delete came first: nothing to say.
    await expect(drive.read(written)).rejects.toMatchObject({ message: /404/ });
    expect(await drive.list(folder)).toEqual([]);
    const back = await drive.restore?.(written);
    expect(back).toMatchObject({ id: made.id, revision: written.revision, flintId: 'l-1' });
    expect(await drive.versions(written)).toHaveLength(3);
    // Put back by another PC meanwhile.
    expect((await drive.restore?.(written))?.id).toBe(made.id);
    expect(await drive.restore?.({ id: 'GONE', kind: 'list', flintId: 'l-9' })).toBeNull();
  });

  it('of an organisation gives nothing back: gone for Flint, unless the file is there (D-222)', async () => {
    graph.organisation = true;
    const made = await make('Trip', 'l-1');
    // There all along, or put back by hand on OneDrive's site.
    expect((await drive.restore?.(made))?.id).toBe(made.id);
    await drive.trash(made);
    expect(await drive.restore?.(made)).toBeNull();
  });
});

it('no list’s or attachment’s name is in an error: errors go into the log', async () => {
  const graph = new Graph();
  const files = oneDriveFiles(graph.drive('alex@example.com'));
  const { id } = await files.folder(null, 'Flint');
  const refuse = () =>
    new Response(JSON.stringify({ error: { code: 'quotaLimitReached' } }), { status: 507 });
  graph.first.push(refuse());
  const said = (error: unknown): string => (error instanceof Error ? error.message : '');
  const list = await files
    .create(id, 'list', 'Divorce lawyer', 'n1', new Uint8Array([1]), 'A')
    .then(() => 'made', said);
  await files.create(id, 'attachment', 'first.png', 'first.png', new Uint8Array([1]), 'A');
  const taken = await files
    .create(id, 'attachment', 'first.png', 'first.png', new Uint8Array([1]), 'A')
    .then(() => 'made', said);
  expect(list).toContain('507');
  expect(list).not.toMatch(/Divorce/);
  expect(taken).toContain('just made');
  expect(taken).not.toContain('first.png');
});
