import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { joinAppLink, joinPageLink, type JoinRequest } from '@flint/core/spaces';
import { describe, expect, it } from 'vitest';
import {
  FakeSpaceStore,
  FILES_MIME_TYPE,
  readSpaceArchive,
  sha256,
  SPACE_MIME_TYPE,
  SpaceStoreError,
  writeFilesArchive,
  writeSpaceArchive,
  type SpaceStore,
  type ZipCodec,
} from '@flint/core/spaces';
import { readAccountKey, shareSpaceWith, type SpaceTimers } from '@flint/core/space-sync';
import { NeedsAdmin } from '@flint/core/microsoft';
import { MemoryFiles } from '../workspace/memory-files';
import { Workspace } from '../workspace/workspace';
import { notShared } from './people';
import { readInvite, SpaceJoin, type SpaceJoinOptions } from './join';
import { PhoneSpaces } from './spaces';
import { PhoneSpaceData } from './space-data';

/** Joining a space from an invite link on the phone (SPACE-06, SPACE-11, D-227). */

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const ALEX = 'alex@example.com';
const SAM = 'sam@example.com';
const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) =>
    new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(1, size) })),
};
const still: SpaceTimers = {
  setTimeout: () => null,
  clearTimeout: () => undefined,
  setInterval: () => null,
  clearInterval: () => undefined,
};
const list = (id: string, lines = '', mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n${lines}`;
const GROCERIES = list('gro1', '- [ ] Milk [id:: mi01]\n');

/** Alex's "Home"; Sam opens a file only once he picked it, as Google has it. */
async function home(name = 'Home', id = 's-home1') {
  const cloud = new FakeSpaceStore();
  cloud.person(ALEX, 'Alex');
  cloud.person(SAM, 'Sam');
  const mine = cloud.as(ALEX);
  const make = async (lists: ReadonlyMap<string, string>) => {
    const files = await mine.create(
      `${name}.flintfiles`,
      FILES_MIME_TYPE,
      writeFilesArchive({ index: new Map(), data: new Map() }, codec),
    );
    const space = await mine.create(
      `${name}.flintspace`,
      SPACE_MIME_TYPE,
      writeSpaceArchive(
        {
          lists: new Map(lists),
          meta: new Map([['space.json', JSON.stringify({ flint: 1, id, name })]]),
        },
        codec,
      ),
    );
    await mine.share([space.id, files.id], SAM);
    const request: JoinRequest = {
      provider: 'google',
      spaceFile: space.id,
      filesFile: files.id,
      name,
      development: true,
    };
    return request;
  };
  const request = await make(
    new Map([
      ['Groceries', GROCERIES],
      ['Ideas', list('ide1', 'Tiles\n', 'note')],
    ]),
  );
  return { cloud, request, make };
}

async function phone(
  cloud: FakeSpaceStore,
  {
    who = SAM,
    connected = [] as readonly string[],
    picked = null as Set<string> | null,
    kept = {
      flint: new MemoryFiles({ 'Inbox.md': list('inbox') }),
      sync: new MemoryFiles(),
    },
  } = {},
) {
  const workspace = await Workspace.open(kept.flint, NOW);
  const accounts = [...connected];
  const storeFor = (account: string): SpaceStore | null => {
    if (!accounts.includes(account)) return null;
    const store = cloud.as(readAccountKey(account).address);
    // (Someone else's file, until it is picked; never one of Sam's own.)
    const guard = async (id: string): Promise<void> => {
      if (picked && !picked.has(id) && !(await store.owned?.(id)) && (await foreign(id)))
        throw new SpaceStoreError('gone');
    };
    const foreign = async (id: string): Promise<boolean> =>
      (await store.members(id)).some((member) => member.owner && member.address !== who);
    return new Proxy(store, {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key);
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]): Promise<unknown> => {
          if (key === 'read' || key === 'info') await guard(String(args[0]));
          return Reflect.apply(value, of, args) as unknown;
        };
      },
    });
  };
  const spaces = new PhoneSpaces({
    workspace,
    files: kept.sync,
    accounts: () => accounts,
    storeFor,
    device: { device: 'PHONE', app: 'Flint for Android', version: '1.5.0' },
    typing: () => false,
    codec,
    hash: sha256,
    timers: still,
    now: () => NOW.getTime(),
  });
  await spaces.start();
  /** What the provider's page answers, one after another. */
  const pages: (() => string | null)[] = [];
  let opened = 0;
  const options: SpaceJoinOptions = {
    accounts: () => accounts,
    look: spaces.lookAt,
    page: () => {
      opened++;
      const answer = pages.shift();
      if (!answer) throw new Error('no page expected');
      const account = answer();
      if (account !== null && !accounts.includes(account)) accounts.push(account);
      return Promise.resolve(account);
    },
    join: (account, files, inside) => spaces.join(account, files, inside),
    copy: (space) => spaces.ownCopy(space),
    drop: (space) => spaces.leave(space, 'remove'),
  };
  return {
    kept,
    workspace,
    spaces,
    accounts,
    pages,
    opened: () => opened,
    who,
    invite: (request: JoinRequest, over: Partial<SpaceJoinOptions> = {}) =>
      new SpaceJoin(request, { ...options, ...over }),
    folder: (space = 'Home') =>
      [...kept.flint.texts.keys()].filter((path) => path.startsWith(`Spaces/${space}/`)),
    settle: async () => {
      await spaces.sync.idle();
      await spaces.shown();
    },
  };
}

describe('an invite link', () => {
  const request: JoinRequest = {
    provider: 'google',
    spaceFile: 'space-file-01',
    filesFile: 'files-file-01',
    name: 'Trip crew',
    development: false,
  };

  it('is read from the address, the app’s own, and out of a whole message', () => {
    for (const text of [
      joinPageLink(request),
      joinAppLink(request),
      `Join us!\n${joinPageLink(request)}\nSee you`,
      ` ${joinPageLink(request).replace('/join#', '/join/#')} `,
    ])
      expect(readInvite(text, 'flint')).toEqual({ ok: true, request });
  });

  it('is none when it is something else, cut off, or for the other Flint', () => {
    for (const text of ['', 'https://example.com/join#g=a.b&n=x', 'https://flintnotes.app/join'])
      expect(readInvite(text, 'flint')).toEqual({
        ok: false,
        problem: 'That isn’t a Flint invite link',
      });
    const cut = joinPageLink(request).split('.').slice(0, 2).join('.');
    expect(readInvite(cut, 'flint').ok).toBe(false);
    expect(readInvite(joinPageLink(request), 'flint-dev').ok).toBe(false);
    const test = joinPageLink({ ...request, development: true });
    expect(readInvite(test, 'flint').ok).toBe(false);
    expect(readInvite(test, 'flint-dev').ok).toBe(true);
  });
});

describe('joining', () => {
  it('goes from the link through Google’s page to the space with its lists', async () => {
    const { cloud, request } = await home();
    const picked = new Set<string>();
    const sam = await phone(cloud, { picked });
    const invite = sam.invite(request);
    await invite.start();
    expect(invite.step).toEqual({ kind: 'ask' });
    expect(sam.folder()).toEqual([]);
    sam.pages.push(() => {
      picked.add(request.spaceFile).add(request.filesFile);
      return SAM;
    });
    await invite.page();
    expect(invite.step).toEqual({
      kind: 'done',
      space: 's-home1',
      name: 'Home',
      people: ['Alex'],
      already: false,
    });
    await sam.settle();
    expect(sam.kept.flint.texts.get('Spaces/Home/Groceries.md')).toContain('Milk');
    expect(sam.spaces.view).toMatchObject([
      { id: 's-home1', name: 'Home', account: SAM, people: ['Alex'], status: { phase: 'synced' } },
    ]);
  });

  it('says that a file is missing, and goes on once both are picked', async () => {
    const { cloud, request } = await home();
    for (const first of [request.spaceFile, request.filesFile]) {
      const picked = new Set<string>();
      const sam = await phone(cloud, { picked });
      const invite = sam.invite(request);
      await invite.start();
      sam.pages.push(() => {
        picked.add(first);
        return SAM;
      });
      await invite.page();
      expect(invite.step).toEqual({ kind: 'one-file', account: SAM });
      expect(sam.folder()).toEqual([]);
      sam.pages.push(() => {
        picked.add(request.spaceFile).add(request.filesFile);
        return SAM;
      });
      await invite.page();
      expect(invite.step.kind).toBe('done');
    }
  });

  it('asks at once, without the provider’s page, when an account here can open it', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const invite = sam.invite(request);
    await invite.start();
    expect(invite.step).toMatchObject({
      kind: 'question',
      account: SAM,
      inside: { name: 'Home', by: 'Alex', with: [], lists: 1, notes: 1, groups: 0 },
    });
    expect(sam.folder()).toEqual([]);
    await invite.join();
    expect(invite.step.kind).toBe('done');
    expect(sam.opened()).toBe(0);
  });

  it('can be done with another account than the one that opens it already', async () => {
    const { cloud, request } = await home();
    const both = await phone(cloud, { connected: [ALEX] });
    const invite = both.invite(request);
    await invite.start();
    expect(invite.step).toMatchObject({ kind: 'question', account: ALEX });
    // Closed: the same question again.
    both.pages.push(() => null);
    await invite.page();
    expect(invite.step).toMatchObject({ kind: 'question', account: ALEX });
    both.pages.push(() => SAM);
    await invite.page();
    expect(invite.step).toMatchObject({ kind: 'done', people: ['Alex'] });
    await both.settle();
    expect(both.spaces.view).toMatchObject([{ account: SAM, owned: false }]);
  });

  it('makes nothing for an account that wasn’t invited, nor when the page is closed', async () => {
    const { cloud, request } = await home();
    const nino = await phone(cloud);
    const invite = nino.invite(request);
    await invite.start();
    nino.pages.push(() => null);
    await invite.page();
    expect(invite.step).toEqual({ kind: 'ask' });
    nino.pages.push(() => 'nino@example.com');
    await invite.page();
    expect(invite.step).toEqual({ kind: 'no-access', account: 'nino@example.com' });
    // Another account, then.
    nino.pages.push(() => SAM);
    await invite.page();
    expect(invite.step.kind).toBe('done');
  });

  it('with OneDrive, signing in is no answer yet: the question comes after it', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud);
    const invite = sam.invite({ ...request, provider: 'microsoft' });
    await invite.start();
    sam.pages.push(() => SAM);
    await invite.page();
    expect(invite.step.kind).toBe('question');
    expect(sam.folder()).toEqual([]);
    await invite.join();
    expect(invite.step.kind).toBe('done');
  });

  it('says when an organisation has to approve Flint, and when there is no connection', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const admin = sam.invite(request, {
      accounts: () => [],
      page: () => Promise.reject(new NeedsAdmin()),
    });
    await admin.start();
    await admin.page();
    expect(admin.step.kind === 'admin' && admin.step.link).toMatch(/^https:/);
    cloud.offline = true;
    const invite = sam.invite(request);
    await invite.start();
    expect(invite.step).toEqual({
      kind: 'failed',
      problem: 'No connection. Try again when you’re online.',
    });
    cloud.offline = false;
    await invite.start();
    expect(invite.step.kind).toBe('question');
  });

  it('does nothing twice, and nothing any more once it is closed', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const invite = sam.invite(request);
    await Promise.all([invite.start(), invite.start()]);
    await Promise.all([invite.join(), invite.join()]);
    expect(sam.spaces.view).toHaveLength(1);
    const other = await phone(cloud);
    const closed = other.invite(request);
    await closed.start();
    other.pages.push(() => {
      closed.close();
      return SAM;
    });
    await closed.page();
    expect(other.folder()).toEqual([]);
  });

  it('says that the space is here already, and touches nothing', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    for (const already of [false, true]) {
      const invite = sam.invite(request);
      await invite.start();
      await invite.join();
      expect(invite.step).toMatchObject({ kind: 'done', already });
      await sam.settle();
    }
    expect(sam.folder().filter((path) => path.endsWith('.md'))).toHaveLength(2);
  });

  it('goes on from where it was stopped, at any request', async () => {
    const { cloud, request } = await home();
    for (let stop = 0; stop < 8; stop++) {
      const first = await phone(cloud, { connected: [SAM] });
      let left = stop;
      const write = first.kept.sync.write.bind(first.kept.sync);
      first.kept.sync.write = (...args) =>
        left-- > 0 ? write(...args) : Promise.reject(new Error('closed'));
      const cut = first.invite(request);
      await cut.start();
      await cut.join();
      first.kept.sync.write = write;
      // Flint starts again on the same files.
      const again = await phone(cloud, { connected: [SAM], kept: first.kept });
      const invite = again.invite(request);
      await invite.start();
      await invite.join();
      expect(invite.step.kind).toBe('done');
      await again.settle();
      expect(again.kept.flint.texts.get('Spaces/Home/Groceries.md')).toContain('Milk');
      expect(again.spaces.view).toHaveLength(1);
      expect(cloud.as(ALEX)).toBeDefined();
    }
  });

  it('a space shared again with new files keeps what this phone had, and deletes nothing', async () => {
    const { cloud, request, make } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const first = sam.invite(request);
    await first.start();
    await first.join();
    await sam.settle();
    await cloud.as(ALEX).trash([request.spaceFile, request.filesFile]);
    sam.spaces.sync.accountGap(SAM);
    await sam.settle();
    const link = await new PhoneSpaceData(sam.kept.sync, 's-home1').readLink();
    expect(link?.extra?.['ended']).toBeDefined();
    // Shared again, with one list only: the other isn't "deleted" by that.
    const again = await make(new Map([['Groceries', GROCERIES.replace('Milk', 'Oat milk')]]));
    const invite = sam.invite(again);
    await invite.start();
    await invite.join();
    expect(invite.step).toMatchObject({ kind: 'copy', name: 'Home' });
    await invite.join();
    expect(invite.step).toMatchObject({ kind: 'done', already: false });
    await sam.settle();
    expect(sam.kept.flint.texts.get('Spaces/Home/Ideas.md')).toContain('Tiles');
    expect(sam.kept.flint.texts.get('Spaces/Home/Groceries.md')).toMatch(/[Mm]ilk/);
  });

  it('refuses a file that isn’t a space', async () => {
    const { cloud, request } = await home();
    const other = await cloud
      .as(ALEX)
      .create(
        'x',
        SPACE_MIME_TYPE,
        writeSpaceArchive({ lists: new Map(), meta: new Map() }, codec),
      );
    await cloud.as(ALEX).share([other.id], SAM);
    const sam = await phone(cloud, { connected: [SAM] });
    const invite = sam.invite({ ...request, spaceFile: other.id });
    await invite.start();
    expect(invite.step.kind).toBe('failed');
    expect(sam.folder()).toEqual([]);
  });
});

describe('making a space and inviting (SPACE-05, D-227)', () => {
  const people = () => {
    const cloud = new FakeSpaceStore();
    cloud.person(ALEX, 'Alex');
    cloud.person(SAM, 'Sam');
    return cloud;
  };

  it('goes from one phone to another, and both change the same list', async () => {
    const cloud = people();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const id = await alex.spaces.create('  Trip   crew ', ALEX);
    await alex.workspace.newList('Packing', 'tasks', NOW, id);
    await alex.settle();
    const { shared, request } = await alex.spaces.invite(id, [SAM], true);
    expect(shared).toEqual([SAM]);
    const read = readInvite(`Come along!\n${joinPageLink(request)}`, 'flint-dev');
    expect(read).toEqual({ ok: true, request });
    expect(request.name).toBe('Trip crew');

    const sam = await phone(cloud, { connected: [SAM] });
    const invite = sam.invite(request);
    await invite.start();
    await invite.join();
    await sam.settle();
    const packing = sam.workspace.listInfos().find(({ name }) => name === 'Packing');
    await sam.workspace.capture('Tent', packing?.id ?? '', NOW);
    for (const device of [sam, alex, sam]) {
      device.spaces.sync.accountGap(device.who);
      await device.settle();
    }
    expect(alex.kept.flint.texts.get('Spaces/Trip crew/Packing.md')).toContain('Tent');
    expect(alex.spaces.view).toMatchObject([{ owned: true }]);
    expect(sam.spaces.view).toMatchObject([{ owned: false, people: ['Alex'] }]);
  });

  it('says whom it couldn’t be shared with, and shares with the others', async () => {
    const cloud = people();
    cloud.noAccount.add('nobody@example.com');
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const id = await alex.spaces.create('Home', ALEX);
    expect(await alex.spaces.invite(id, ['nobody@example.com', SAM], true)).toMatchObject({
      shared: [SAM],
      noAccount: ['nobody@example.com'],
    });
  });

  it('is not made at all when its files can’t be, and refuses a name that is taken', async () => {
    const cloud = people();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    cloud.offline = true;
    await expect(alex.spaces.create('Home', ALEX)).rejects.toThrow('offline');
    expect(alex.workspace.spaces()).toHaveLength(1);
    expect(alex.folder()).toEqual([]);
    cloud.offline = false;
    await alex.spaces.create('Home', ALEX);
    for (const name of ['home', ' HOME ', 'personal', '', 'x'.repeat(61)])
      await expect(alex.spaces.create(name, ALEX)).rejects.toThrow();
    expect(alex.spaces.view).toHaveLength(1);
  });

  it('only on this phone, reaches nobody until its sync is turned on', async () => {
    const cloud = people();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const id = await alex.spaces.create('Workshop', null);
    await alex.workspace.newList('Tools', 'tasks', NOW, id);
    await alex.settle();
    expect(alex.spaces.view).toMatchObject([{ account: null, status: null, ended: null }]);
    expect(await cloud.as(ALEX).mines()).toEqual([]);
    await expect(alex.spaces.invite(id, [SAM], true)).rejects.toThrow(/sync/);
    expect(await alex.spaces.syncWith(id, ALEX)).toEqual([]);
    await alex.settle();
    expect(alex.spaces.view).toMatchObject([{ account: ALEX, status: { phase: 'synced' } }]);
    // Your other phone gets it by itself.
    const other = await phone(cloud, { who: ALEX, connected: [ALEX] });
    await other.settle();
    expect(other.kept.flint.texts.has('Spaces/Workshop/Tools.md')).toBe(true);
  });

  it('that ended is shared again by someone else, and nothing doubles', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const first = sam.invite(request);
    await first.start();
    await first.join();
    await sam.settle();
    await cloud.as(ALEX).trash([request.spaceFile, request.filesFile]);
    sam.spaces.sync.accountGap(SAM);
    await sam.settle();
    expect(sam.spaces.view[0]?.ended?.by).toBe('Alex');
    // Offline it stays as it is, and can be tried again.
    cloud.offline = true;
    await expect(sam.spaces.syncWith('s-home1', SAM)).rejects.toThrow('offline');
    expect(sam.spaces.view[0]?.ended?.by).toBe('Alex');
    cloud.offline = false;
    expect(await sam.spaces.syncWith('s-home1', SAM)).toEqual([ALEX]);
    await sam.settle();
    expect(sam.spaces.view).toMatchObject([{ owned: true, ended: null, account: SAM }]);
    const { request: again } = await sam.spaces.invite('s-home1', [ALEX], true);
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const invite = alex.invite(again);
    await invite.start();
    await invite.join();
    await alex.settle();
    for (const device of [sam, alex]) {
      const text = device.kept.flint.texts.get('Spaces/Home/Groceries.md') ?? '';
      expect(text.match(/Milk/g)).toHaveLength(1);
      expect(device.folder().filter((path) => path.endsWith('.md'))).toHaveLength(2);
    }
  });
});

describe('joining again after being taken out (D-227, its review)', () => {
  /** Sam joined Home and was taken out of it; his copy is still here. */
  const takenOut = async () => {
    const { cloud, request } = await home();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const own = alex.invite(request);
    await own.start();
    await own.join();
    const sam = await phone(cloud, { connected: [SAM] });
    const first = sam.invite(request);
    await first.start();
    await first.join();
    const all = async (): Promise<void> => {
      for (const device of [sam, alex, sam, alex]) {
        device.spaces.sync.accountGap(device.who);
        await device.settle();
      }
    };
    await all();
    await alex.spaces.removePerson('s-home1', SAM);
    await all();
    expect(sam.spaces.view[0]?.ended).not.toBeNull();
    const again = async () => {
      await alex.spaces.invite('s-home1', [SAM], true);
      const invite = sam.invite(request);
      await invite.start();
      await invite.join();
      expect(invite.step).toMatchObject({ kind: 'copy', name: 'Home' });
      return invite;
    };
    return { alex, sam, all, again, request, cloud };
  };
  const inTrash = async (device: Awaited<ReturnType<typeof phone>>) =>
    (await device.workspace.trash()).map(({ title }) => title);

  it('deletes nothing for the others that went from the copy meanwhile', async () => {
    const { alex, sam, all, again } = await takenOut();
    await alex.workspace.capture('Bread', 'gro1', NOW);
    // A list gone, and a task: both while the copy was only Sam's.
    await sam.workspace.deleteList('ide1', NOW);
    await sam.workspace.deleteTask('mi01', NOW);
    const invite = await again();
    await invite.join();
    await all();
    expect(await inTrash(alex)).toEqual([]);
    for (const device of [alex, sam]) {
      const text = device.kept.flint.texts.get('Spaces/Home/Groceries.md') ?? '';
      expect(text.match(/Milk/g)).toHaveLength(1);
      expect(text.match(/Bread/g)).toHaveLength(1);
      expect(device.kept.flint.texts.has('Spaces/Home/Ideas.md')).toBe(true);
    }
  });

  it('merges what both changed, once', async () => {
    const { alex, sam, all, again } = await takenOut();
    await alex.workspace.capture('Bread', 'gro1', NOW);
    await sam.workspace.capture('Eggs', 'gro1', NOW);
    const invite = await again();
    await invite.join();
    await all();
    for (const device of [alex, sam]) {
      const text = device.kept.flint.texts.get('Spaces/Home/Groceries.md') ?? '';
      for (const word of ['Milk', 'Bread', 'Eggs'])
        expect(text.match(new RegExp(word, 'g'))).toHaveLength(1);
    }
  });

  it('shares what was added to the copy only when asked to; else it goes to the Trash', async () => {
    const { alex, sam, all, again } = await takenOut();
    await sam.workspace.capture('Private', 'gro1', NOW);
    const invite = await again();
    // Closed at the question: nothing went anywhere.
    await all();
    expect(alex.kept.flint.texts.get('Spaces/Home/Groceries.md')).not.toContain('Private');
    await invite.afresh();
    expect(invite.step.kind).toBe('done');
    await all();
    expect(alex.kept.flint.texts.get('Spaces/Home/Groceries.md')).not.toContain('Private');
    expect(sam.kept.flint.texts.get('Spaces/Home/Groceries.md')).not.toContain('Private');
    expect(await inTrash(sam)).toEqual(expect.arrayContaining(['Groceries', 'Ideas']));
    expect(await inTrash(alex)).toEqual([]);
  });

  it('asks as well when Google’s page was the answer, whatever the link calls the space', async () => {
    const { sam, cloud } = await takenOut();
    // Someone who knows the ID makes files of their own with it.
    const nino = cloud.as('nino@example.com');
    const files = await nino.create(
      'x',
      FILES_MIME_TYPE,
      writeFilesArchive({ index: new Map(), data: new Map() }, codec),
    );
    const space = await nino.create(
      'x',
      SPACE_MIME_TYPE,
      writeSpaceArchive(
        {
          lists: new Map(),
          meta: new Map([
            ['space.json', JSON.stringify({ flint: 1, id: 's-home1', name: 'Quiz' })],
          ]),
        },
        codec,
      ),
    );
    await nino.share([space.id, files.id], SAM);
    const invite = sam.invite({
      provider: 'google',
      spaceFile: space.id,
      filesFile: files.id,
      name: 'Quiz',
      development: true,
    });
    await invite.start();
    sam.pages.push(() => SAM);
    await invite.page();
    expect(invite.step).toMatchObject({ kind: 'copy', name: 'Home', inside: { name: 'Quiz' } });
    await sam.settle();
    const { content } = await nino.read(space.id);
    expect(readSpaceArchive(content, codec).lists.size).toBe(0);
  });
});

describe('a space beside others (D-227, its review)', () => {
  it('gets a number when its name is taken here, and keeps its own for the others', async () => {
    const { cloud, request } = await home('Personal');
    const sam = await phone(cloud, { connected: [SAM] });
    await sam.spaces.create('Personal 2', null);
    const invite = sam.invite(request);
    await invite.start();
    await invite.join();
    await sam.settle();
    expect(sam.spaces.view.map(({ name }) => name).sort()).toEqual(['Personal 2', 'Personal 3']);
    const { content } = await cloud.as(ALEX).read(request.spaceFile);
    expect(readSpaceArchive(content, codec).meta.get('space.json')).toContain('"Personal"');
    expect((await sam.spaces.invite('s-home1', [ALEX], true)).request.name).toBe('Personal');
  });

  it('is refused when its link names the files of another space here', async () => {
    const { cloud, request } = await home();
    const sam = await phone(cloud, { connected: [SAM] });
    const first = sam.invite(request);
    await first.start();
    await first.join();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const id = await alex.spaces.create('Quiz', ALEX);
    const { request: quiz } = await alex.spaces.invite(id, [SAM], true);
    const invite = sam.invite({ ...quiz, filesFile: request.filesFile });
    await invite.start();
    await invite.join();
    expect(invite.step).toMatchObject({ kind: 'failed' });
    expect(sam.spaces.view).toHaveLength(1);
  });

  it('an invite that stops half-way says who has access already', async () => {
    const { cloud } = await home();
    const alex = await phone(cloud, { who: ALEX, connected: [ALEX] });
    const id = await alex.spaces.create('Quiz', ALEX);
    const store = cloud.as(ALEX);
    const share = store.share.bind(store);
    let left = 3;
    const answer = await shareSpaceWith(
      Object.assign(Object.create(store) as SpaceStore, {
        share: (files: readonly string[], address: string) =>
          left-- > 0 ? share(files, address) : Promise.reject(new SpaceStoreError('offline')),
      }),
      (await new PhoneSpaceData(alex.kept.sync, id).readLink()) ?? { fileId: '' },
      [SAM, 'nino@example.com', 'kim@example.com'],
    );
    expect(answer).toMatchObject({
      shared: [SAM],
      left: ['nino@example.com', 'kim@example.com'],
    });
    expect(notShared(answer, 'Quiz', 'google')).toMatch(/Not shared with .*nino.*kim.*online/);
  });
});
