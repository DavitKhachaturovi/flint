/**
 * SYNC-01, D-199: the folder your lists are in, made by the first PC that syncs. Google Drive takes
 * two folders of one name, and its search lags behind what was just made: PCs that sync for the first
 * time in the same moment must still end in one folder.
 */
import { describe, expect, it } from 'vitest';
import { GoogleDrive } from './google-drive.js';
import { RequestPace } from './request-pace.js';

const FOLDER = 'application/vnd.google-apps.folder';
interface Made {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties?: Record<string, string>;
  createdTime: string;
  trashed: boolean;
  /** When the search knows it (ms). */
  listed: number;
  content?: string;
}

/** Google Drive's files on a clock of its own: everyone's waits and requests move it. */
class Cloud {
  now = Date.UTC(2026, 2, 10, 9, 0);
  /** How far the search is behind (ms), and how long a request takes. */
  lag = 2_000;
  readonly files: Made[] = [];
  readonly asked: string[] = [];
  offline: ((what: string) => boolean) | null = null;
  private readonly sleepers: { at: number; wake: () => void }[] = [];

  sleep = (ms: number): Promise<void> =>
    new Promise((wake) => void this.sleepers.push({ at: this.now + ms, wake }));

  /** Runs `work` to its end, the clock moved on whenever everyone waits. */
  async run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = work.finally(() => (done = true));
    end.catch(() => undefined);
    while (!done) {
      await new Promise((next) => setImmediate(next));
      if (done) break;
      this.sleepers.sort((a, b) => a.at - b.at);
      const next = this.sleepers.shift();
      if (!next) continue;
      this.now = Math.max(this.now, next.at);
      next.wake();
    }
    return end;
  }

  add(name: string, more: Partial<Made> = {}): Made {
    const made: Made = {
      id: `id-${String(this.files.length + 1).padStart(2, '0')}`,
      name,
      mimeType: FOLDER,
      parents: ['root'],
      createdTime: new Date(this.now).toISOString(),
      trashed: false,
      listed: this.now + this.lag,
      ...more,
    };
    this.files.push(made);
    return made;
  }

  pc(): GoogleDrive {
    return new GoogleDrive({
      token: () => Promise.resolve('token'),
      pace: new RequestPace({ now: () => this.now, wait: this.sleep }),
      wait: this.sleep,
      fetch: async (url, init = {}) => {
        const at = new URL(url);
        const what = `${init.method ?? 'GET'} ${at.pathname.replace('/drive/v3/', '')}`;
        this.asked.push(what);
        await this.sleep(200);
        if (this.offline?.(what)) throw new Error('offline');
        const answer = (body: unknown, status = 200): Response =>
          new Response(JSON.stringify(body), { status });
        const id = /\/files\/([^/?]+)/.exec(at.pathname)?.[1];
        const file = this.files.find((each) => each.id === id);
        if (init.method === 'POST') {
          const body = JSON.parse(init.body as string) as Pick<Made, 'name' | 'appProperties'>;
          const made = this.add(body.name, { appProperties: body.appProperties ?? {} });
          // The answer takes its time as well.
          await this.sleep(400);
          return answer(made);
        }
        if (init.method === 'PATCH' && file) {
          Object.assign(file, JSON.parse(init.body as string));
          return answer(file);
        }
        if (id !== undefined && at.searchParams.get('alt') === 'media')
          return new Response(file?.content ?? '');
        if (id === 'root') return answer({ id, name: 'My Drive' });
        if (id !== undefined) return file ? answer(file) : answer({}, 404);
        const query = at.searchParams.get('q') ?? '';
        const parent = /^'(.+?)' in parents/.exec(query)?.[1];
        const mark = /key='(\w+)'/.exec(query)?.[1];
        const name = /name = '(.+?)'/.exec(query)?.[1];
        const files = this.files.filter(
          (each) =>
            !each.trashed &&
            each.listed <= this.now &&
            (parent !== undefined
              ? each.parents.includes(parent)
              : each.name === name && each.appProperties?.[mark ?? ''] === '1'),
        );
        // In no order that says anything.
        return answer({ files: files.reverse() });
      },
    });
  }

  get folders(): string[] {
    return this.files.filter((each) => !each.trashed && each.mimeType === FOLDER).map((f) => f.id);
  }
}

describe('the folder two PCs make in the same moment', () => {
  it('both take the older one; the other one stays, empty', async () => {
    for (const apart of [0, 100, 300, 500, 700, 1_500, 2_500, 4_000]) {
      const cloud = new Cloud();
      const [one, other] = [cloud.pc(), cloud.pc()];
      const found = await cloud.run(
        Promise.all([
          one.folder(null, 'Flint'),
          cloud.sleep(apart).then(() => other.folder(null, 'Flint')),
        ]),
      );
      expect(new Set(found.map(({ id }) => id)).size, `${apart} ms apart`).toBe(1);
      expect(found[0]?.id, `${apart} ms apart`).toBe('id-01');
      expect(cloud.asked.some((each) => each.startsWith('PATCH'))).toBe(false);
      expect(found[0]?.path).toBe('My Drive › Flint');
    }
  });

  it('three at once, the search slow for some: one folder', async () => {
    for (const lag of [0, 1_000, 3_000, 6_000]) {
      const cloud = new Cloud();
      cloud.lag = lag;
      const found = await cloud.run(
        Promise.all(
          [0, 150, 400].map((ms) => cloud.sleep(ms).then(() => cloud.pc().folder(null, 'Flint'))),
        ),
      );
      expect(new Set(found.map(({ id }) => id)), `${lag} ms behind`).toEqual(new Set(['id-01']));
    }
  });

  it('one that has files already stays: another PC may be using it', async () => {
    const cloud = new Cloud();
    const older = cloud.add('Flint', {
      appProperties: { flintFolder: '1' },
      listed: cloud.now + 1_000,
    });
    const looking = cloud.pc().folder(null, 'Flint');
    void cloud.sleep(1_200).then(() => {
      const spare = cloud.files.find((each) => each.id !== older.id);
      if (spare)
        cloud.add('Groceries.md', { mimeType: 'text/markdown', parents: [spare.id], listed: 0 });
    });
    expect((await cloud.run(looking)).id).toBe(older.id);
    expect(cloud.folders).toHaveLength(2);
  });

  it('the older one listed only later: taken at the next sync while this one is empty, not once it has files', async () => {
    for (const used of [false, true]) {
      const cloud = new Cloud();
      const older = cloud.add('Flint', {
        appProperties: { flintFolder: '1' },
        listed: cloud.now + 60_000,
      });
      const pc = cloud.pc();
      const { id } = await cloud.run(pc.folder(null, 'Flint'));
      expect(id).not.toBe(older.id);
      // The first sync was cut off right after it, or it did its work.
      if (used) cloud.add('Groceries.md', { mimeType: 'text/markdown', parents: [id], listed: 0 });
      cloud.now += 120_000;
      expect((await cloud.run(pc.folder(id, 'Flint'))).id).toBe(used ? id : older.id);
      expect(cloud.folders).toEqual([older.id, id]);
      // From its first file on nothing is looked for any more.
      cloud.asked.length = 0;
      await cloud.run(pc.folder(used ? id : older.id, 'Flint'));
      await cloud.run(pc.folder(used ? id : older.id, 'Flint'));
      expect(cloud.asked.filter((each) => each === 'GET files')).toEqual([]);
    }
  });

  it('one known by its ID is used whatever its age or name, and costs no search', async () => {
    const cloud = new Cloud();
    cloud.add('Flint', { appProperties: { flintFolder: '1' }, listed: 0 });
    cloud.now += 60_000;
    const mine = cloud.add('My notes', { appProperties: { flintFolder: '1' }, listed: 0 });
    expect(await cloud.run(cloud.pc().folder(mine.id, 'Flint'))).toEqual({
      id: mine.id,
      path: 'My Drive › My notes',
    });
    expect(cloud.asked).not.toContain('GET files');
  });

  it('one that is there already is found at once: no waiting, none made', async () => {
    const cloud = new Cloud();
    const there = cloud.add('Flint', { appProperties: { flintFolder: '1' }, listed: 0 });
    const from = cloud.now;
    expect((await cloud.run(cloud.pc().folder(null, 'Flint'))).id).toBe(there.id);
    expect(cloud.now - from).toBeLessThan(1_000);
    expect(cloud.files).toHaveLength(1);
  });

  it('cut off while it looks: the folder made is found by the next try', async () => {
    const cloud = new Cloud();
    const pc = cloud.pc();
    let looks = 0;
    cloud.offline = (what) => what === 'GET files' && ++looks === 2;
    await expect(cloud.run(pc.folder(null, 'Flint'))).rejects.toMatchObject({ problem: 'offline' });
    cloud.offline = null;
    cloud.now += 10_000;
    expect((await cloud.run(pc.folder(null, 'Flint'))).id).toBe('id-01');
    expect(cloud.folders).toEqual(['id-01']);
  });

  it('“Flint spaces”: the oldest of two, on every PC, without waiting', async () => {
    const cloud = new Cloud();
    const [one, other] = [cloud.pc(), cloud.pc()];
    await cloud.run(
      Promise.all([one.spacesFolder('Flint spaces'), other.spacesFolder('Flint spaces')]),
    );
    cloud.now += 10_000;
    for (const pc of [one, other])
      expect(await cloud.run(pc.spacesFolder('Flint spaces'))).toBe('id-01');
  });

  describe('two that were there before', () => {
    const DAY = 86_400_000;
    /** A sync folder with what its `compat.json` says; `seen`: days ago. */
    const folder = (
      cloud: Cloud,
      { seen, moved = false, lists = 0 }: { seen?: number; moved?: boolean; lists?: number },
    ): string => {
      const { id } = cloud.add('Flint', { appProperties: { flintFolder: '1' }, listed: 0 });
      const listed = 0;
      if (seen !== undefined || moved) {
        const { id: inside } = cloud.add('.flint-sync', { parents: [id], listed });
        const devices =
          seen === undefined
            ? {}
            : {
                PC: { seen: new Date(cloud.now - seen * DAY).toISOString() },
                OLD: { seen: 'never' },
              };
        cloud.add('compat.json', {
          mimeType: 'application/json',
          parents: [inside],
          listed,
          content: JSON.stringify({
            flint: 1,
            sync: 1,
            devices,
            ...(moved && { moved: { id: 'm' } }),
          }),
        });
      }
      for (let n = 0; n < lists; n++)
        cloud.add(`List ${n}.md`, {
          mimeType: 'text/markdown',
          parents: [id],
          listed,
          appProperties: { flintKind: 'list', flintId: `${id}-${n}` },
        });
      cloud.now += 1_000;
      return id;
    };
    const cases: [string, Parameters<typeof folder>[1], Parameters<typeof folder>[1], 0 | 1][] = [
      [
        'one restored from the trash, and the one in use since',
        { seen: 40, lists: 9 },
        { seen: 0, lists: 3 },
        1,
      ],
      ['the older one in use', { seen: 0, lists: 1 }, { seen: 40, lists: 9 }, 0],
      [
        'one your lists moved away from, though synced later',
        { seen: 0, moved: true, lists: 5 },
        { seen: 9 },
        1,
      ],
      ['lists, and nothing said', {}, { lists: 1 }, 1],
      ['both empty', {}, {}, 0],
      ['alike in all', { seen: 2, lists: 1 }, { seen: 2.00001157, lists: 1 }, 0],
    ];
    it.each(cases)('%s', async (_what, first, second, which) => {
      const cloud = new Cloud();
      const ids = [folder(cloud, first), folder(cloud, second)];
      for (let pc = 0; pc < 2; pc++)
        expect((await cloud.run(cloud.pc().folder(null, 'Flint'))).id).toBe(ids[which]);
      expect(cloud.folders).toEqual(expect.arrayContaining(ids));
    });

    it('a broken `compat.json` stops nothing; a request that fails is no answer', async () => {
      const cloud = new Cloud();
      const ids = [folder(cloud, { seen: 3 }), folder(cloud, { seen: 1 })];
      const broken = cloud.files.find((each) => each.content !== undefined);
      if (broken) broken.content = '{ "devices": ';
      expect((await cloud.run(cloud.pc().folder(null, 'Flint'))).id).toBe(ids[1]);
      cloud.offline = (what) => what === `GET files/${broken?.id ?? ''}`;
      await expect(cloud.run(cloud.pc().folder(null, 'Flint'))).rejects.toMatchObject({
        problem: 'offline',
      });
    });
  });
});
