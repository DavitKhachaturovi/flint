import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJoinPageLink, FakeSpaceStore, SpaceStoreError } from '@flint/core/spaces';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../capture/workspace.js';
import { prepareFlintFolder } from '../storage/flint-folder.js';
import { GraphError } from '../sync/onedrive.js';
import { readAccountKey } from './accounts.js';
import { SpaceHub } from './hub.js';
import { spaceCodec, spaceHash } from './platform.js';
import { SpaceData, linkedSpaces, spaceDataFolder } from './space-data.js';
import type { SpaceTimers } from './service.js';

// Several PCs' real folders through many rounds each: under the whole suite's parallel load a
// test can take more than Vitest's 5 s (a ceiling only; nothing here waits for a time, D-156).
vi.setConfig({ testTimeout: 30_000 });

/**
 * S3a (SPACE-05, SPACE-10, D-190 Q14, Q18, Q23): making spaces of each kind, inviting, and your
 * other devices' spaces offered, on real Flint folders with the fake provider.
 */
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flint-space-hub-'));
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const each of cleanup.splice(0)) await each();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

const quiet: SpaceTimers = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  setInterval: () => 0,
  clearInterval: () => undefined,
};

async function pc(name: string, account: string | null, cloud: FakeSpaceStore) {
  const folder = join(root, name, 'Flint');
  await prepareFlintFolder(folder, {});
  const workspace = await Workspace.open(folder, join(root, name, 'ui-state.json'));
  const userData = join(root, name, 'app');
  const hub = new SpaceHub({
    userData,
    workspace: () => workspace,
    accounts: () => Promise.resolve(account ? [account] : []),
    storeFor: (key) => (key === account ? cloud.as(readAccountKey(key).address) : null),
    codec: spaceCodec,
    hash: spaceHash,
    device: { device: name, app: 'Flint', version: '1.8.0' },
    development: false,
    busy: () => false,
    log: () => undefined,
    onChange: () => undefined,
    timers: quiet,
  });
  await hub.start();
  // Joining returns once the space is made here; its first sync runs in the background (the spaces
  // preview). These tests look at what that sync brought, so they wait for it.
  const joinSpace = hub.join.bind(hub);
  hub.join = async (request) => {
    const outcome = await joinSpace(request);
    await hub.service.idle();
    return outcome;
  };
  cleanup.push(async () => {
    await hub.stop();
    await workspace.settled();
  });
  const sync = async () => {
    await hub.service.requestAll();
    await hub.service.idle();
  };
  const spaceFolder = (id: string) =>
    workspace.spaces().find((space) => space.id === id)?.folder ?? '';
  return { workspace, hub, sync, userData, spaceFolder };
}

describe('making spaces (S3a, D-190 Q14)', () => {
  it('On this PC: only its folder, no files anywhere, no sync', async () => {
    const cloud = new FakeSpaceStore();
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({ name: 'Notes', kind: 'local' });
    expect(made.ok).toBe(true);
    expect(await linkedSpaces(alex.userData)).toEqual([]);
    expect(cloud.calls).toEqual([]);
    expect((await alex.hub.details()).map((space) => [space.name, space.kind])).toEqual([
      ['Notes', 'local'],
    ]);
  });

  it('With people: two files in your Drive, shared silently, and the invite to send yourself', async () => {
    const cloud = new FakeSpaceStore();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    cloud.noAccount.add('nobody@example.com');
    cloud.outside.add('guest@example.com');
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Trip crew',
      kind: 'people',
      account: 'alex@example.com',
      people: ['sam@example.com', 'nobody@example.com', 'guest@example.com'],
      note: 'Our trip.',
    });
    if (!made.ok || !made.invite?.ok) throw new Error('not made');
    expect(made.invite.shared).toEqual(['sam@example.com']);
    expect(made.invite.noAccount).toEqual(['nobody@example.com']);
    expect(made.invite.outside).toEqual(['guest@example.com']);
    expect(made.invite.email.subject).toBe('Join Trip crew in Flint');
    expect(made.invite.email.body).toContain('Our trip.');
    expect(made.invite.link).toMatch(/^https:\/\/flintnotes\.app\/join#/);
    expect(made.invite.gmail).toContain('mail.google.com');
    const [link] = await linkedSpaces(alex.userData);
    expect(link).toMatchObject({ space: made.space, account: 'alex@example.com' });
    // Sam can read both files; the round puts the people in, so the space is With people.
    const sam = cloud.as('sam@example.com');
    await expect(sam.read(link?.fileId ?? '')).resolves.toBeDefined();
    await expect(sam.read(link?.filesId ?? '')).resolves.toBeDefined();
    await alex.sync();
    const [details] = await alex.hub.details();
    expect(details).toMatchObject({ name: 'Trip crew', kind: 'people', owned: true });
    expect(details?.people.map((person) => person.name)).toEqual(['Alex', 'Sam']);
  });

  it('a new name goes to everyone in the space; its folder stays (D-229)', async () => {
    const cloud = new FakeSpaceStore();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Trip crew',
      kind: 'people',
      account: 'alex@example.com',
      people: ['sam@example.com'],
    });
    if (!made.ok) throw new Error(made.problem);
    await alex.hub.createSpace({ name: 'Notes', kind: 'local' });
    await alex.sync();
    const [link] = await linkedSpaces(alex.userData);
    const sam = await pc('SAM-PC', 'sam@example.com', cloud);
    await sam.hub.join({
      spaceFile: link?.fileId ?? '',
      filesFile: link?.filesId ?? '',
      account: 'sam@example.com',
    });
    const folder = alex.spaceFolder(made.space);
    for (const name of ['', 'notes', 'Personal', 'x'.repeat(61)])
      expect(await alex.hub.rename(made.space, name)).toMatchObject({ ok: false });
    expect(await alex.hub.rename(made.space, 'Lisbon')).toEqual({ ok: true });
    expect(alex.spaceFolder(made.space)).toBe(folder);
    const named = async (one: typeof alex): Promise<string[]> =>
      (await one.hub.details()).filter(({ id }) => id === made.space).map(({ name }) => name);
    await alex.sync();
    await sam.sync();
    expect([await named(alex), await named(sam)]).toEqual([['Lisbon'], ['Lisbon']]);
    expect(await sam.hub.rename(made.space, 'Lisbon 2027')).toEqual({ ok: true });
    await sam.sync();
    await alex.sync();
    expect([await named(alex), await named(sam)]).toEqual([['Lisbon 2027'], ['Lisbon 2027']]);
  });

  it('a OneDrive space is never looked for with a Google account of the same address, also by an older Flint', async () => {
    const cloud = new FakeSpaceStore();
    const alex = await pc('ALEX-PC', 'microsoft:alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Unicorn',
      kind: 'devices',
      account: 'microsoft:alex@example.com',
    });
    if (!made.ok) throw new Error('not made');
    // 1.9 asks for the store by this account as it stands: none, so the space only waits for a
    // sign-in. By its address alone it asked Google Drive, got 404 and ended the space.
    const stored = JSON.parse(
      await readFile(join(spaceDataFolder(alex.userData, made.space), 'state.json'), 'utf8'),
    ) as { account: string };
    expect(stored.account).toBe('microsoft:alex@example.com');
    expect(await linkedSpaces(alex.userData)).toMatchObject([
      { provider: 'microsoft', account: 'alex@example.com' },
    ]);
  });

  it('the look before joining: an account that can’t open it is told from a provider that didn’t answer (S5)', async () => {
    const cloud = new FakeSpaceStore();
    const sam = await pc('SAM-PC', 'microsoft:sam@example.com', cloud);
    const answers = async (error: Error): Promise<string> => {
      const store = cloud.as('sam@example.com');
      vi.spyOn(cloud, 'as').mockReturnValueOnce(
        new Proxy(store, {
          get: (target, key) =>
            key === 'read' ? () => Promise.reject(error) : (Reflect.get(target, key) as unknown),
        }),
      );
      const look = await sam.hub.look({
        spaceFile: 'space-file-1',
        filesFile: 'files-file-1',
        account: 'microsoft:sam@example.com',
      });
      return look.ok ? 'ok' : look.reason;
    };
    const refused = (status: number, code: string): Error =>
      Object.assign(new SpaceStoreError('other'), { cause: new GraphError('other', status, code) });
    // A work account asking for a file in a personal OneDrive (found in Davit's test).
    expect(await answers(refused(400, 'invalidRequest'))).toBe('no-access');
    expect(await answers(refused(403, 'accessDenied'))).toBe('no-access');
    expect(await answers(new SpaceStoreError('gone'))).toBe('no-access');
    expect(await answers(refused(500, 'generalException'))).toBe('other');
    expect(await answers(new SpaceStoreError('offline'))).toBe('other');
    expect(await answers(new SpaceStoreError('auth'))).toBe('signed-out');
  });

  it('a space on OneDrive: made, invited to with an m link, joined; each account by its address (S5)', async () => {
    const cloud = new FakeSpaceStore();
    const alex = await pc('ALEX-PC', 'microsoft:alex@example.com', cloud);
    const sam = await pc('SAM-PC', 'microsoft:sam@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Home',
      kind: 'people',
      account: 'microsoft:alex@example.com',
      people: ['sam@example.com'],
    });
    if (!made.ok || !made.invite?.ok) throw new Error('not made');
    expect(made.invite.link).toContain('/join#m=');
    expect(made.invite.email.body).toContain('Microsoft account');
    const request = parseJoinPageLink(made.invite.link);
    if (!request) throw new Error('no request');
    const joined = await sam.hub.join({ ...request, account: 'microsoft:sam@example.com' });
    expect(joined.ok).toBe(true);
    await alex.sync();
    for (const each of [alex, sam])
      expect((await each.hub.details())[0]).toMatchObject({
        provider: 'microsoft',
        kind: 'people',
      });
    const [mine] = await alex.hub.details();
    expect(mine).toMatchObject({ account: 'alex@example.com', owned: true });
    expect(mine?.people.map((person) => person.address).sort()).toEqual([
      'alex@example.com',
      'sam@example.com',
    ]);
  });

  it('a synced kind with no account connected is refused before anything is made', async () => {
    const cloud = new FakeSpaceStore();
    const alex = await pc('ALEX-PC', null, cloud);
    expect(
      await alex.hub.createSpace({ name: 'Home', kind: 'devices', account: 'alex@example.com' }),
    ).toEqual({ ok: false, problem: 'Connect an account first' });
    expect(alex.workspace.spaces().map((space) => space.name)).toEqual(['Personal']);
  });
});

describe('your other devices’ spaces, offered (D-190 Q23)', () => {
  it('a Your devices space made on the PC is offered on the laptop and comes down with its lists', async () => {
    const cloud = new FakeSpaceStore();
    const desk = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await desk.hub.createSpace({
      name: 'Home',
      kind: 'devices',
      account: 'alex@example.com',
    });
    if (!made.ok) throw new Error(made.problem);
    await writeFile(
      join(desk.spaceFolder(made.space), 'Groceries.md'),
      '---\nflint: 1\nid: gro1\nmode: tasks\n---\n- [ ] Eggs [id:: eg01]\n',
    );
    await desk.workspace.syncWritten(join(desk.spaceFolder(made.space), 'Groceries.md'));
    await desk.sync();
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com', cloud);
    const offers = await laptop.hub.offers();
    expect(offers.map((offer) => [offer.space, offer.name])).toEqual([[made.space, 'Home']]);
    // Offered, never added by itself.
    expect(laptop.workspace.spaces().map((space) => space.name)).toEqual(['Personal']);
    const [offer] = offers;
    if (!offer) throw new Error('no offer');
    const added = await laptop.hub.addOffer(offer);
    expect(added.ok).toBe(true);
    await laptop.sync();
    expect(await readFile(join(laptop.spaceFolder(made.space), 'Groceries.md'), 'utf8')).toBe(
      '---\nflint: 1\nid: gro1\nmode: tasks\n---\n- [ ] Eggs [id:: eg01]\n',
    );
    expect(await laptop.hub.offers()).toEqual([]);
  });
});

describe('your own spaces come to your other devices by themselves (D-195)', () => {
  const home = async (cloud: FakeSpaceStore, people: readonly string[] = [], name = 'ALEX-PC') => {
    const desk = await pc(name, 'alex@example.com', cloud);
    const made = await desk.hub.createSpace({
      name: 'Home',
      kind: people.length > 0 ? 'people' : 'devices',
      account: 'alex@example.com',
      people,
    });
    if (!made.ok) throw new Error(made.problem);
    await desk.sync();
    return { desk, space: made.space };
  };

  it('a Your devices space is added, once, also when asked twice at the same time', async () => {
    const cloud = new FakeSpaceStore();
    const { space } = await home(cloud);
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com', cloud);
    const both = await Promise.all([laptop.hub.bringOwn(), laptop.hub.bringOwn()]);
    expect(both.flat()).toContainEqual({ space, name: 'Home' });
    expect(laptop.workspace.spaces().map((each) => each.name)).toEqual(['Personal', 'Home']);
    expect(await laptop.hub.bringOwn()).toEqual([]);
    expect(await laptop.hub.offers()).toEqual([]);
  });

  it('a space shared with people is only offered; one removed here stays away', async () => {
    const cloud = new FakeSpaceStore();
    cloud.person('sam@example.com', 'Sam');
    const { space } = await home(cloud, ['sam@example.com']);
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com', cloud);
    expect(await laptop.hub.bringOwn()).toEqual([]);
    expect((await laptop.hub.offers()).map((offer) => offer.space)).toEqual([space]);
    const other = new FakeSpaceStore();
    const mine = await home(other, [], 'ALEX-DESK');
    const second = await pc('ALEX-TABLET', 'alex@example.com', other);
    expect(await second.hub.bringOwn()).toHaveLength(1);
    await second.sync();
    expect(await second.hub.leave(mine.space, 'here')).toMatchObject({ ok: true });
    expect(await second.hub.bringOwn()).toEqual([]);
    expect(second.workspace.spaces().map((each) => each.name)).toEqual(['Personal']);
    // The other device keeps it, syncing; here it can be added again.
    await mine.desk.sync();
    expect((await mine.desk.hub.details()).map((each) => [each.id, each.ended])).toEqual([
      [mine.space, undefined],
    ]);
    const [again] = await second.hub.offers();
    expect(again).toMatchObject({ space: mine.space, own: true, removed: true });
    if (again) expect(await second.hub.addOffer(again)).toMatchObject({ ok: true });
    expect(second.workspace.spaces().map((each) => each.name)).toEqual(['Personal', 'Home']);
  });
});

describe('your own spaces coming by themselves never cost a list (D-195, its review)', () => {
  const EGGS = '---\nflint: 1\nid: gro1\nmode: tasks\n---\n- [ ] Eggs [id:: eg01]\n';
  type Pc = Awaited<ReturnType<typeof pc>>;
  const put = async (at: Pc, space: string, name: string, text: string): Promise<void> => {
    const path = join(at.spaceFolder(space), name);
    await writeFile(path, text);
    await at.workspace.syncWritten(path);
  };
  const text = (at: Pc, space: string, name: string): Promise<string | null> =>
    readFile(join(at.spaceFolder(space), name), 'utf8').catch(() => null);
  /** Home, with Groceries, on the desk and (by itself) on the laptop. */
  const two = async (cloud: FakeSpaceStore, tag: string) => {
    const desk = await pc(`${tag}-PC`, 'alex@example.com', cloud);
    const made = await desk.hub.createSpace({
      name: 'Home',
      kind: 'devices',
      account: 'alex@example.com',
    });
    if (!made.ok) throw new Error(made.problem);
    await put(desk, made.space, 'Groceries.md', EGGS);
    await desk.sync();
    const laptop = await pc(`${tag}-LAPTOP`, 'alex@example.com', cloud);
    expect(await laptop.hub.bringOwn()).toHaveLength(1);
    await laptop.sync();
    expect(await text(laptop, made.space, 'Groceries.md')).toBe(EGGS);
    return { desk, laptop, space: made.space };
  };

  it('its folder gone without Leave: it comes back whole, and nothing is deleted elsewhere', async () => {
    const { desk, laptop, space } = await two(new FakeSpaceStore(), 'GONE');
    expect((await laptop.workspace.removeSpace(space, new Date())).ok).toBe(true);
    expect(await laptop.hub.bringOwn()).toHaveLength(1);
    for (const each of [laptop, desk, laptop]) await each.sync();
    for (const each of [desk, laptop]) expect(await text(each, space, 'Groceries.md')).toBe(EGGS);
  });

  it('removed from this PC while a change can’t go up: said first, then only when asked again', async () => {
    const cloud = new FakeSpaceStore();
    const { desk, laptop, space } = await two(cloud, 'OFF');
    await put(laptop, space, 'New.md', EGGS.replace('gro1', 'new1').replace('eg01', 'ne01'));
    cloud.offline = true;
    const refused = await laptop.hub.leave(space, 'here');
    expect(refused).toMatchObject({ ok: false });
    expect(laptop.workspace.spaces().map((each) => each.name)).toEqual(['Personal', 'Home']);
    cloud.offline = false;
    expect(await laptop.hub.leave(space, 'here')).toEqual({ ok: true });
    await desk.sync();
    expect(await text(desk, space, 'New.md')).toContain('Eggs');
    // Offered again; removed though it can't go up, when that is what is wanted.
    const [offer] = await laptop.hub.offers();
    if (offer) await laptop.hub.addOffer(offer);
    await laptop.sync();
    cloud.offline = true;
    expect(await laptop.hub.leave(space, 'here-anyway')).toEqual({ ok: true });
  });

  it('many spaces are asked about at the same time, not one after another', async () => {
    const cloud = new FakeSpaceStore();
    const desk = await pc('MANY-PC', 'alex@example.com', cloud);
    const names = ['Attic', 'Barn', 'Cellar', 'Den', 'Garden'];
    for (const name of names)
      expect(
        (await desk.hub.createSpace({ name, kind: 'devices', account: 'alex@example.com' })).ok,
      ).toBe(true);
    await desk.sync();
    const real = cloud.as.bind(cloud);
    // Every answer waits until all five were asked: one after another it would never come.
    let asked = 0;
    let all: () => void = () => undefined;
    const five = new Promise<void>((done) => (all = done));
    const spy = vi.spyOn(cloud, 'as').mockImplementation((address) => {
      const store = real(address);
      return {
        ...store,
        conditionalWrites: false,
        members: async (id) => {
          if (++asked === names.length) all();
          await five;
          return store.members(id);
        },
      };
    });
    const laptop = await pc('MANY-LAPTOP', 'alex@example.com', cloud);
    expect((await laptop.hub.offers()).map((offer) => offer.name).sort()).toEqual(names);
    spy.mockRestore();
    // (Only ends a wait that would never: five spaces on a slow disk take seconds by themselves.)
  }, 20_000);

  it('looked for at any moment while it is being removed: it doesn’t come back', async () => {
    const { laptop, space } = await two(new FakeSpaceStore(), 'RACE');
    // Begun before the removal, and again the moment its folder is gone.
    const remove = laptop.workspace.removeSpace.bind(laptop.workspace);
    vi.spyOn(laptop.workspace, 'removeSpace').mockImplementation(async (...args) => {
      const outcome = await remove(...args);
      expect(await laptop.hub.bringOwn()).toEqual([]);
      return outcome;
    });
    const looks = [laptop.hub.bringOwn()];
    const leaving = laptop.hub.leave(space, 'here');
    for (let look = 0; look < 5; look++) {
      looks.push(laptop.hub.bringOwn());
      await readdir(laptop.userData);
    }
    expect(await leaving).toEqual({ ok: true });
    expect((await Promise.all(looks)).flat()).toEqual([]);
    expect(laptop.workspace.spaces().map((each) => each.name)).toEqual(['Personal']);
  });

  it('another round asked for meanwhile is waited for, not taken for unsent changes', async () => {
    const { laptop, space } = await two(new FakeSpaceStore(), 'QUEUE');
    const { service } = laptop.hub;
    const sure = service.upToDate(space);
    // As a change arriving does: one runs, and one more waits behind it.
    for (let turn = 0; turn < 200; turn++) {
      void service.request(space);
      if (turn % 20 === 0) await readdir(laptop.userData);
    }
    expect(await sure).toBe(true);
  });

  it('a space that ended goes at once: nothing of it can go up any more', async () => {
    const { desk, laptop, space } = await two(new FakeSpaceStore(), 'END');
    expect(await desk.hub.leave(space, 'remove')).toEqual({ ok: true });
    await laptop.sync();
    expect(await laptop.hub.leave(space, 'here')).toEqual({ ok: true });
  });

  it('its folder held by another program: it stays, and goes on syncing', async () => {
    const { desk, laptop, space } = await two(new FakeSpaceStore(), 'LOCK');
    const remove = vi
      .spyOn(laptop.workspace, 'removeSpace')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    expect(await laptop.hub.leave(space, 'here')).toMatchObject({ ok: false });
    remove.mockRestore();
    await put(desk, space, 'Groceries.md', EGGS.replace('Eggs', 'Ten eggs'));
    for (const each of [desk, laptop]) await each.sync();
    expect(await text(laptop, space, 'Groceries.md')).toContain('Ten eggs');
  });

  it('a list moved in a moment ago goes up before the space leaves this PC', async () => {
    const { desk, laptop, space } = await two(new FakeSpaceStore(), 'HELD');
    laptop.hub.service.hold(space, 60_000);
    await put(laptop, space, 'New.md', EGGS.replace('gro1', 'new1').replace('eg01', 'ne01'));
    expect(await laptop.hub.leave(space, 'here')).toEqual({ ok: true });
    await desk.sync();
    expect(await text(desk, space, 'New.md')).toContain('Eggs');
  });

  it('only a space whose owner is this account is yours; one that can’t be asked hides no other', async () => {
    const cloud = new FakeSpaceStore();
    const sam = await pc('OWN-SAM', 'sam@example.com', cloud);
    const theirs = await sam.hub.createSpace({
      name: 'Sam’s',
      kind: 'people',
      account: 'sam@example.com',
      people: ['alex@example.com'],
    });
    if (!theirs.ok || !theirs.invite?.ok) throw new Error('not made');
    const request = parseJoinPageLink(theirs.invite.link);
    if (!request) throw new Error('no request');
    const desk = await pc('OWN-PC', 'alex@example.com', cloud);
    expect((await desk.hub.join({ ...request, account: 'alex@example.com' })).ok).toBe(true);
    const mine = await desk.hub.createSpace({
      name: 'Mine',
      kind: 'devices',
      account: 'alex@example.com',
    });
    if (!mine.ok) throw new Error(mine.problem);
    await desk.sync();
    const real = cloud.as.bind(cloud);
    const members = vi.spyOn(cloud, 'as');
    // The provider names only the owner of Sam's space.
    members.mockImplementation((address) => {
      const store = real(address);
      return {
        ...store,
        conditionalWrites: false,
        members: async (id) => (await store.members(id)).filter((member) => member.owner),
      };
    });
    const laptop = await pc('OWN-LAPTOP', 'alex@example.com', cloud);
    expect((await laptop.hub.bringOwn()).map((each) => each.name)).toEqual(['Mine']);
    // Or refuses to say who is in it.
    members.mockImplementation((address) => {
      const store = real(address);
      return {
        ...store,
        conditionalWrites: false,
        members: async (id) => {
          const all = await store.members(id);
          if (all.some((member) => member.address === 'sam@example.com'))
            throw new SpaceStoreError('other', '403');
          return all;
        },
      };
    });
    const tablet = await pc('OWN-TABLET', 'alex@example.com', cloud);
    expect((await tablet.hub.bringOwn()).map((each) => each.name)).toEqual(['Mine']);
    members.mockRestore();
  });

  it('another space has its name here: it comes with a number, on this PC only', async () => {
    const cloud = new FakeSpaceStore();
    const { desk, laptop, space } = await two(cloud, 'NAME');
    const tablet = await pc('NAME-TABLET', 'alex@example.com', cloud);
    expect((await tablet.hub.createSpace({ name: 'Home', kind: 'local' })).ok).toBe(true);
    expect(await tablet.hub.bringOwn()).toEqual([{ space, name: 'Home 2' }]);
    await put(desk, space, 'Groceries.md', EGGS.replace('Eggs', 'Ten eggs'));
    for (let round = 0; round < 2; round++)
      for (const each of [tablet, desk, laptop]) await each.sync();
    const named = (at: Pc) => at.workspace.spaces().find((each) => each.id === space)?.name;
    expect([named(desk), named(laptop), named(tablet)]).toEqual(['Home', 'Home', 'Home 2']);
    expect(await text(tablet, space, 'Groceries.md')).toContain('Ten eggs');
    // Renamed by someone else (as a phone of a later version could): followed, never undone.
    const [link] = await linkedSpaces(desk.userData);
    const file = join(desk.spaceFolder(space), '.flint', 'space.json');
    const now = await readFile(file, 'utf8');
    await writeFile(file, now.replace('"Home"', '"House"'));
    expect(link).toBeDefined();
    for (let round = 0; round < 3; round++)
      for (const each of [desk, tablet, laptop]) {
        await put(
          each,
          space,
          `Round ${round}.md`,
          EGGS.replace('gro1', `rou${round}`).replace('eg01', `eg1${round}`),
        );
        await each.sync();
      }
    expect(await readFile(file, 'utf8')).toContain('"House"');
    expect(
      await readFile(join(tablet.spaceFolder(space), '.flint', 'space.json'), 'utf8'),
    ).toContain('"House"');
    // A device that comes later gets its own name too.
    const phone = await pc('NAME-PHONE', 'alex@example.com', cloud);
    expect(await phone.hub.bringOwn()).toEqual([{ space, name: 'Home' }]);
  });
});

describe('joining (SPACE-06, S3b)', () => {
  it('Sam joins Alex’s space: made here under its ID, its lists synced down; twice says it’s here', async () => {
    const cloud = new FakeSpaceStore();
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Trip crew',
      kind: 'people',
      account: 'alex@example.com',
      people: ['sam@example.com'],
    });
    if (!made.ok) throw new Error(made.problem);
    await writeFile(
      join(alex.spaceFolder(made.space), 'Packing.md'),
      '---\nflint: 1\nid: pac1\nmode: tasks\n---\n- [ ] Passport [id:: pa01]\n',
    );
    await alex.workspace.syncWritten(join(alex.spaceFolder(made.space), 'Packing.md'));
    await alex.sync();
    const [link] = await linkedSpaces(alex.userData);
    const sam = await pc('SAM-PC', 'sam@example.com', cloud);
    const request = {
      spaceFile: link?.fileId ?? '',
      filesFile: link?.filesId ?? '',
      account: 'sam@example.com',
    };
    const joined = await sam.hub.join(request);
    expect(joined).toMatchObject({ ok: true, space: made.space, name: 'Trip crew' });
    expect(await readFile(join(sam.spaceFolder(made.space), 'Packing.md'), 'utf8')).toBe(
      '---\nflint: 1\nid: pac1\nmode: tasks\n---\n- [ ] Passport [id:: pa01]\n',
    );
    expect(await sam.hub.join(request)).toEqual({
      ok: false,
      problem: 'Trip crew is already on this PC',
    });
  });

  it('a file that isn’t a Flint space is refused before anything is made', async () => {
    const cloud = new FakeSpaceStore();
    const owner = cloud.as('alex@example.com');
    const other = await owner.create('notes.txt', 'text/plain', new TextEncoder().encode('hello'));
    await owner.share([other.id], 'sam@example.com');
    const sam = await pc('SAM-PC', 'sam@example.com', cloud);
    const joined = await sam.hub.join({
      spaceFile: other.id,
      filesFile: other.id,
      account: 'sam@example.com',
    });
    expect(joined).toEqual({ ok: false, problem: 'The space’s file couldn’t be read safely' });
    expect(sam.workspace.spaces().map((space) => space.name)).toEqual(['Personal']);
  });
});

describe('ending (SPACE-08, D-190 Q13, Q14; S3c)', () => {
  const task = (title: string, id: string, list = 'pac1') =>
    `---\nflint: 1\nid: ${list}\nmode: tasks\n---\n- [ ] ${title} [id:: ${id}]\n`;

  async function shared() {
    const cloud = new FakeSpaceStore();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Trip crew',
      kind: 'people',
      account: 'alex@example.com',
      people: ['sam@example.com'],
    });
    if (!made.ok) throw new Error(made.problem);
    const packing = join(alex.spaceFolder(made.space), 'Packing.md');
    await writeFile(packing, task('Passport', 'pa01'));
    await alex.workspace.syncWritten(packing);
    await alex.sync();
    const [link] = await linkedSpaces(alex.userData);
    const request = { spaceFile: link?.fileId ?? '', filesFile: link?.filesId ?? '' };
    const sam = await pc('SAM-PC', 'sam@example.com', cloud);
    await sam.hub.join({ ...request, account: 'sam@example.com' });
    return { cloud, alex, sam, space: made.space, request };
  }

  it('the creator’s Leave ends it for everyone: files to Drive’s trash; Sam keeps his copy, told so', async () => {
    const { cloud, alex, sam, space, request } = await shared();
    expect(await alex.hub.leave(space, 'personal')).toEqual({ ok: true });
    await expect(cloud.as('sam@example.com').read(request.spaceFile)).rejects.toMatchObject({
      problem: 'gone',
    });
    expect(alex.workspace.spaces().map((each) => each.name)).toEqual(['Personal']);
    expect(alex.workspace.listInfos().some((info) => info.name === 'Packing')).toBe(true);
    await sam.sync();
    const [details] = await sam.hub.details();
    expect(details).toMatchObject({ name: 'Trip crew', kind: 'local', ended: { by: 'Alex' } });
    expect(await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8')).toContain(
      'Passport',
    );
  });

  it('a space that ended, or one left on this PC, is never offered from your other devices (D-190 Q23)', async () => {
    const { cloud, alex, sam, space, request } = await shared();
    // Sam leaves on this PC: his `.flintmine` stays (his other devices use it), yet no offer here.
    expect((await cloud.as('sam@example.com').mines()).map((mine) => mine.space)).toEqual([space]);
    expect(await sam.hub.leave(space, 'remove')).toEqual({ ok: true });
    expect(await sam.hub.offers()).toEqual([]);
    // Joining by the link again is still possible (and takes it off the list).
    expect(await sam.hub.join({ ...request, account: 'sam@example.com' })).toMatchObject({
      ok: true,
    });
    // The creator ends it: the files and the creator's own `.flintmine` go to Drive's trash.
    expect(await alex.hub.leave(space, 'remove')).toEqual({ ok: true });
    expect(await cloud.as('alex@example.com').mines()).toEqual([]);
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com', cloud);
    expect(await laptop.hub.offers()).toEqual([]);
  });

  it('Alex takes Packing out (D-190 Q15): Sam keeps his copy, detached, never trashed; moved back in it is a fresh copy beside Sam’s', async () => {
    const { alex, sam, space } = await shared();
    const listId = 'pac1';
    // Sam's edit, not synced yet when Alex takes the list out.
    const samPacking = join(sam.spaceFolder(space), 'Packing.md');
    await writeFile(samPacking, task('Passport and tickets', 'pa01'));
    await sam.workspace.syncWritten(samPacking);
    await alex.hub.markUnshared(space, listId, 0);
    expect((await alex.workspace.moveToSpace(listId, 'personal', new Date())).ok).toBe(true);
    await alex.sync();
    await sam.sync();
    expect(await readFile(samPacking, 'utf8')).toContain('Passport and tickets');
    const [details] = await sam.hub.details();
    expect(details?.detached).toEqual([expect.objectContaining({ listId, by: 'Alex' })]);
    // Out of the sync: Sam's next edit stays his; Alex never gets the list back in the space.
    await writeFile(samPacking, task('Passport, tickets, charger', 'pa01'));
    await sam.workspace.syncWritten(samPacking);
    await sam.sync();
    await alex.sync();
    expect(alex.workspace.spaceItemIds(space)).toEqual([]);
    // Alex moves it back in: a fresh copy (new IDs); Sam's own copy moves aside, kept.
    expect(await alex.hub.wasUnshared(space, listId)).toBe(true);
    const back = await alex.workspace.moveToSpace(listId, space, new Date(), { fresh: true });
    expect(back.ok && back.listId !== listId).toBe(true);
    await alex.sync();
    await sam.sync();
    const names = (await readdir(sam.spaceFolder(space))).filter((name) => name.endsWith('.md'));
    expect(names.sort()).toEqual(['Packing (not shared).md', 'Packing.md']);
    expect(
      await readFile(join(sam.spaceFolder(space), 'Packing (not shared).md'), 'utf8'),
    ).toContain('Passport, tickets, charger');
    // Alex's copy as Alex had it (Sam's edits never reached it), under new IDs.
    const fresh = await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8');
    expect(fresh).toContain('- [ ] Passport [id:: ');
    expect(fresh).not.toContain('id: pac1');
    expect(fresh).not.toContain('pa01');
  });

  it('a member’s Leave touches nothing at the provider; Remove from this PC keeps the folder in Trash', async () => {
    const { cloud, alex, sam, space, request } = await shared();
    const folder = sam.spaceFolder(space);
    expect(await sam.hub.leave(space, 'remove')).toEqual({ ok: true });
    expect(cloud.content(request.spaceFile)).toBeDefined();
    expect(sam.workspace.spaces().map((each) => each.name)).toEqual(['Personal']);
    const trash = await readdir(join(root, 'SAM-PC', 'Flint', '.flint', 'trash'));
    expect(trash.some((name) => name.endsWith('-space Trip crew'))).toBe(true);
    expect(folder).not.toBe('');
    await alex.sync();
    expect((await alex.hub.details())[0]?.kind).toBe('people');
  });

  it('kept as a space of your own (D-228): on this PC only, and never the shared one again', async () => {
    const { alex, sam, space, request } = await shared();
    expect(await alex.hub.removePerson(space, 'sam@example.com')).toEqual({ ok: true });
    await sam.sync();
    const kept = await sam.hub.leave(space, 'space');
    const own = kept.ok ? (kept.space ?? '') : '';
    expect(own).toMatch(/^s-/);
    expect(own).not.toBe(space);
    expect(await sam.hub.details()).toMatchObject([
      { id: own, name: 'Trip crew', kind: 'local', account: null, people: [] },
    ]);
    expect((await sam.hub.details())[0]?.ended).toBeUndefined();
    const file = join(sam.spaceFolder(own), 'Packing.md');
    await writeFile(file, `${task('Passport', 'pa01')}- [ ] Private [id:: pr01]\n`);
    await sam.workspace.syncWritten(file);
    // Invited again: the shared one comes beside it, and nothing private goes there.
    await alex.hub.invite(space, ['sam@example.com'], '');
    expect(await sam.hub.join({ ...request, account: 'sam@example.com' })).toMatchObject({
      ok: true,
      name: 'Trip crew 2',
    });
    for (const each of [sam, alex, sam]) await each.sync();
    expect(await readFile(join(alex.spaceFolder(space), 'Packing.md'), 'utf8')).not.toContain(
      'Private',
    );
    expect(await readFile(file, 'utf8')).toContain('Private');
    // Synced to Sam's own devices later, and shared, as any space of his.
    expect(await sam.hub.syncSpace(own, 'sam@example.com')).toEqual({ ok: true });
    await sam.sync();
    const details = (await sam.hub.details()).find((each) => each.id === own);
    expect(details).toMatchObject({ kind: 'devices', owned: true, account: 'sam@example.com' });
  });

  it('removed, then invited again: what went from Sam’s copy meanwhile was not deleted for Alex', async () => {
    const { alex, sam, space, request } = await shared();
    const second = join(alex.spaceFolder(space), 'Hotels.md');
    await writeFile(second, task('Book', 'bo01', 'hot1'));
    await alex.workspace.syncWritten(second);
    await alex.sync();
    await sam.sync();
    expect(await alex.hub.removePerson(space, 'sam@example.com')).toEqual({ ok: true });
    await sam.sync();
    expect((await sam.workspace.moveToSpace('hot1', 'personal', new Date())).ok).toBe(true);
    const samFile = join(sam.spaceFolder(space), 'Packing.md');
    await writeFile(samFile, task('Snacks', 'sn01'));
    await sam.workspace.syncWritten(samFile);
    await alex.hub.invite(space, ['sam@example.com'], '');
    expect(await sam.hub.join({ ...request, account: 'sam@example.com' })).toMatchObject({
      ok: true,
    });
    for (const each of [sam, alex, sam]) await each.sync();
    for (const each of [alex, sam]) {
      const packing = await readFile(join(each.spaceFolder(space), 'Packing.md'), 'utf8');
      for (const title of ['Passport', 'Snacks']) expect(packing.split(title)).toHaveLength(2);
      expect(await readFile(join(each.spaceFolder(space), 'Hotels.md'), 'utf8')).toContain('Book');
    }
  });

  it('removed, then invited again: joining merges with Sam’s own copy, nothing doubled or lost', async () => {
    const { alex, sam, space, request } = await shared();
    expect(await alex.hub.removePerson(space, 'sam@example.com')).toEqual({ ok: true });
    await sam.sync();
    expect((await sam.hub.details())[0]?.ended).toBeDefined();
    // Both change it meanwhile.
    const alexFile = join(alex.spaceFolder(space), 'Packing.md');
    await writeFile(alexFile, `${task('Passport', 'pa01')}- [ ] Charger [id:: ch01]\n`);
    await alex.workspace.syncWritten(alexFile);
    await alex.sync();
    const samFile = join(sam.spaceFolder(space), 'Packing.md');
    await writeFile(samFile, `${task('Passport', 'pa01')}- [ ] Snacks [id:: sn01]\n`);
    await sam.workspace.syncWritten(samFile);
    await alex.hub.invite(space, ['sam@example.com'], '');
    expect(await sam.hub.join({ ...request, account: 'sam@example.com' })).toMatchObject({
      ok: true,
    });
    await sam.sync();
    const text = await readFile(samFile, 'utf8');
    for (const title of ['Passport', 'Charger', 'Snacks'])
      expect(text.split(title).length - 1).toBe(1);
  });

  it('Share again from my Drive: new files, the sync started over (nothing trashed), the old people answered', async () => {
    const { alex, sam, space, cloud } = await shared();
    await alex.hub.leave(space, 'personal');
    await sam.sync();
    // Offline it stays as it is, and who was in it isn't forgotten.
    cloud.offline = true;
    expect((await sam.hub.shareAgain(space, 'sam@example.com')).ok).toBe(false);
    cloud.offline = false;
    expect((await sam.hub.details())[0]?.ended?.by).toBe('Alex');
    const again = await sam.hub.shareAgain(space, 'sam@example.com');
    expect(again).toEqual({ ok: true, people: ['alex@example.com'] });
    await sam.sync();
    expect(await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8')).toContain(
      'Passport',
    );
    const [details] = await sam.hub.details();
    expect(details).toMatchObject({ kind: 'devices', owned: true });
    expect(details?.ended).toBeUndefined();
  });
});

describe('the S3 review’s findings (D-190 Q13–Q15)', () => {
  const task = (title: string, id: string, list = 'pac1') =>
    `---\nflint: 1\nid: ${list}\nmode: tasks\n---\n- [ ] ${title} [id:: ${id}]\n`;

  async function shared(people: readonly string[] = ['sam@example.com']) {
    const cloud = new FakeSpaceStore();
    cloud.person('alex@example.com', 'Alex');
    cloud.person('sam@example.com', 'Sam');
    cloud.person('nino@example.com', 'Nino');
    const alex = await pc('ALEX-PC', 'alex@example.com', cloud);
    const made = await alex.hub.createSpace({
      name: 'Trip crew',
      kind: 'people',
      account: 'alex@example.com',
      people,
    });
    if (!made.ok) throw new Error(made.problem);
    const packing = join(alex.spaceFolder(made.space), 'Packing.md');
    await writeFile(packing, task('Passport', 'pa01'));
    await alex.workspace.syncWritten(packing);
    await alex.sync();
    const [link] = await linkedSpaces(alex.userData);
    const request = { spaceFile: link?.fileId ?? '', filesFile: link?.filesId ?? '' };
    const sam = await pc('SAM-PC', 'sam@example.com', cloud);
    await sam.hub.join({ ...request, account: 'sam@example.com' });
    return { cloud, alex, sam, space: made.space, request };
  }
  const exists = (path: string) =>
    readFile(path, 'utf8').then(
      () => true,
      () => false,
    );

  it('1: Sam leaves and joins again by the same link: nothing is deleted for anyone', async () => {
    const { alex, sam, space, request } = await shared();
    expect(await sam.hub.leave(space, 'remove')).toEqual({ ok: true });
    expect(await sam.hub.join({ ...request, account: 'sam@example.com' })).toMatchObject({
      ok: true,
    });
    await sam.sync();
    await alex.sync();
    expect(await exists(join(alex.spaceFolder(space), 'Packing.md'))).toBe(true);
    expect(await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8')).toContain(
      'Passport',
    );
  });

  it('2: an ended copy joining someone else’s Share again keeps what the new host lacked', async () => {
    const { cloud, alex, sam, space, request } = await shared([
      'sam@example.com',
      'nino@example.com',
    ]);
    const nino = await pc('NINO-PC', 'nino@example.com', cloud);
    await nino.hub.join({ ...request, account: 'nino@example.com' });
    // Repairs is made while Nino is away: Sam has it, Nino doesn't.
    const repairs = join(alex.spaceFolder(space), 'Repairs.md');
    await writeFile(repairs, task('Fix the tap', 'ft01', 'rep1'));
    await alex.workspace.syncWritten(repairs);
    await alex.sync();
    await sam.sync();
    expect(await alex.hub.leave(space, 'personal')).toEqual({ ok: true });
    await sam.sync();
    await nino.sync();
    const again = await nino.hub.shareAgain(space, 'nino@example.com');
    expect(again.ok).toBe(true);
    await nino.hub.invite(space, ['sam@example.com'], '');
    const [ninoLink] = await linkedSpaces(nino.userData);
    expect(
      await sam.hub.join({
        spaceFile: ninoLink?.fileId ?? '',
        filesFile: ninoLink?.filesId ?? '',
        account: 'sam@example.com',
      }),
    ).toMatchObject({ ok: true });
    await sam.sync();
    await nino.sync();
    expect(await exists(join(sam.spaceFolder(space), 'Repairs.md'))).toBe(true);
    expect(await exists(join(nino.spaceFolder(space), 'Repairs.md'))).toBe(true);
  });

  it('3: Undo and Redo of a move out go through the spaces too: undone, it reaches no one; redone, it is taken out', async () => {
    const { alex, sam, space } = await shared();
    // As the app wires it: every move between spaces, Undo and Redo too (no Undo window here).
    alex.workspace.onSpaceMove(async (listId, from, to) => {
      if (from !== 'personal') await alex.hub.markUnshared(from, listId, 0);
      return { fresh: to !== 'personal' && (await alex.hub.wasUnshared(to, listId)) };
    });
    expect((await alex.workspace.moveToSpace('pac1', 'personal', new Date())).ok).toBe(true);
    expect(await alex.workspace.undoLast(new Date())).not.toBeNull();
    await alex.sync();
    await sam.sync();
    expect(alex.workspace.spaceItemIds(space).map((each) => each.listId)).toEqual(['pac1']);
    expect((await sam.hub.details())[0]?.detached).toBeUndefined();
    expect(await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8')).toContain(
      'Passport',
    );
    // Redo: taken out (the hook told), Sam's copy kept detached, never trashed.
    expect(await alex.workspace.redoLast(new Date())).not.toBeNull();
    await alex.sync();
    await sam.sync();
    expect((await sam.hub.details())[0]?.detached).toEqual([
      expect.objectContaining({ listId: 'pac1', by: 'Alex' }),
    ]);
    expect(await exists(join(sam.spaceFolder(space), 'Packing.md'))).toBe(true);
  });

  it('4: a list renamed onto a detached list’s name comes in; the detached copy moves aside', async () => {
    const { alex, sam, space } = await shared();
    await alex.hub.markUnshared(space, 'pac1', 0);
    await alex.workspace.moveToSpace('pac1', 'personal', new Date());
    await alex.sync();
    await sam.sync();
    const shopping = join(alex.spaceFolder(space), 'Shopping.md');
    await writeFile(shopping, task('Bread', 'br01', 'sho1'));
    await alex.workspace.syncWritten(shopping);
    await alex.sync();
    await sam.sync();
    expect((await alex.workspace.renameList('sho1', 'Packing', new Date())).ok).toBe(true);
    await alex.sync();
    await sam.sync();
    expect(await readFile(join(sam.spaceFolder(space), 'Packing.md'), 'utf8')).toContain('Bread');
    expect(
      await readFile(join(sam.spaceFolder(space), 'Packing (not shared).md'), 'utf8'),
    ).toContain('Passport');
  });

  it('8: the attachments file alone gone doesn’t end the space', async () => {
    const { cloud, sam, space, request } = await shared();
    cloud.remove(request.filesFile);
    await sam.sync();
    const [details] = await sam.hub.details();
    expect(details?.ended).toBeUndefined();
    expect(details?.id).toBe(space);
  });

  it('10: starting a space’s sync afresh keeps its taken-out records; moves still waiting go', async () => {
    const data = new SpaceData(spaceDataFolder(join(root, 'DATA'), 's-trip01'));
    await data.writeMeta('removed.json', '{"flint":1,"removed":{}}\n');
    await data.writeMeta('people.json', '{"flint":1,"people":{}}\n');
    await data.writeUnsharing(new Map([['pac1', 1]]));
    await data.reset();
    expect(await data.readMeta('removed.json')).toBe('{"flint":1,"removed":{}}\n');
    expect(await data.readMeta('people.json')).toBeNull();
    expect((await data.readUnsharing()).size).toBe(0);
  });
});
