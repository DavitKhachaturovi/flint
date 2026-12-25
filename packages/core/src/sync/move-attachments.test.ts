/** SYNC-01 (D-197): what goes with your lists when they move: attachments, groups, task times. */
import { expect, it } from 'vitest';
import type { BaseStore, LocalGroup, LocalSide, TaskTimes } from './drive.js';
import { SyncEngine } from './engine.js';
import { FakeDrive } from './fake-drive.js';
import { followMove, movePlace, type MoveOptions } from './move.js';
import { emptyState, type SyncState } from './state.js';

function pc(device: string, google: FakeDrive, microsoft: FakeDrive) {
  const lists = new Map<string, { name: string; text: string }>();
  const files = new Map<string, Uint8Array>();
  const bases = new Map<string, string>();
  const store: BaseStore = {
    get: (id) => Promise.resolve(bases.get(id) ?? null),
    set: (id, text) => Promise.resolve(void bases.set(id, text)),
    delete: (id) => Promise.resolve(void bases.delete(id)),
  };
  const groups = { list: [] as LocalGroup[] };
  const times = new Map<string, Map<string, TaskTimes>>();
  const hook = { attachment: null as (() => Promise<void>) | null };
  const local: LocalSide = {
    device,
    now: () => google.clock,
    items: () =>
      Promise.resolve(
        [...lists].map(([listId, { name }]) => ({ listId, name, group: null, skip: false })),
      ),
    read: (id) => Promise.resolve(lists.get(id)?.text ?? null),
    write: (id, text, name) => {
      lists.set(id, { name, text });
      return Promise.resolve(name);
    },
    rename: (_id, name) => Promise.resolve(name),
    trashList: (id) => Promise.resolve(void lists.delete(id)),
    trashTask: () => Promise.resolve(),
    groups: () => Promise.resolve(groups.list),
    applyGroups: (changed, removed) => {
      const kept = groups.list.filter(
        (group) => !removed.includes(group.id) && !changed.some((each) => each.id === group.id),
      );
      groups.list = [...kept, ...changed];
      return Promise.resolve();
    },
    taskTimes: (listId) => Promise.resolve(times.get(listId) ?? new Map()),
    applyTaskTimes: (listId, changed) => {
      times.set(listId, new Map([...(times.get(listId) ?? []), ...changed]));
      return Promise.resolve();
    },
    renamedTasks: () => Promise.resolve(),
    readAttachment: async (name) => {
      await hook.attachment?.();
      return files.get(name) ?? null;
    },
    attachmentSize: (name) => Promise.resolve(files.get(name)?.length ?? null),
    writeAttachment: (name, content) => Promise.resolve(void files.set(name, content)),
    linkedFileSize: () => Promise.resolve(null),
  };
  const self = {
    lists,
    files,
    groups,
    times,
    hook,
    state: { ...emptyState(), mode: 'everything' } as SyncState,
    engine: null as unknown as SyncEngine,
    at(state: SyncState) {
      self.state = state;
      self.engine = new SyncEngine({
        drive: (state.provider === 'google' ? google : microsoft).as(),
        local,
        bases: store,
        state,
        folderName: 'Flint',
      });
    },
    options: (): MoveOptions => ({
      from: google.as(),
      to: microsoft.as(),
      place: { provider: 'microsoft', account: 'you@example.com' },
      state: self.state,
      save: () => Promise.resolve(),
      bases: store,
      read: (id) => local.read(id),
      device,
      app: { name: 'Flint', version: '1.11.0' },
      now: () => google.clock,
      folderName: 'Flint',
      settled: async () => (await self.engine.run()).status === 'synced',
      gathered: () => self.engine.gather(),
    }),
  };
  self.at(self.state);
  return self;
}

it('a picture still going up when the lists move reaches the others', async () => {
  const [google, microsoft] = [new FakeDrive(), FakeDrive.oneDrive()];
  const [a, b] = [pc('A', google, microsoft), pc('B', google, microsoft)];
  const text = '---\nflint: 1\nid: n1\nmode: note\n---\nmap: ![map](attachments/map.png)\n';
  b.lists.set('n1', { name: 'Trip', text });
  b.files.set('map.png', new Uint8Array(2000));
  // The text is up; the picture is still being read or sent while A moves the lists.
  b.hook.attachment = async () => {
    b.hook.attachment = null;
    await a.engine.run();
    a.at({ ...(await movePlace(a.options())), provider: 'microsoft' });
  };
  await b.engine.run();
  expect(microsoft.contents().has('Trip')).toBe(true);
  expect((await b.engine.run()).status).toBe('moved');
  const next = await followMove(b.options());
  b.at({ ...next, provider: 'microsoft' });
  for (let round = 0; round < 6; round++) for (const each of [b, a]) await each.engine.run();
  expect(a.lists.get('n1')?.text).toBe(text);
  expect(google.contents('attachment').has('map.png')).toBe(true);
  expect(microsoft.contents('attachment').has('map.png')).toBe(true);
  expect(a.files.has('map.png')).toBe(true);
});

it('groups and task times go along: one made too late stays, one deleted before stays gone', async () => {
  const [google, microsoft] = [new FakeDrive(), FakeDrive.oneDrive()];
  const [a, b] = [pc('A', google, microsoft), pc('B', google, microsoft)];
  const text = '---\nflint: 1\nid: k1\nmode: tasks\n---\n- [ ] Milk [id:: t1aaaa]\n';
  a.lists.set('k1', { name: 'Groceries', text });
  a.groups.list = [
    { id: 'g1', name: 'House', lists: ['k1'] },
    { id: 'g2', name: 'Old', lists: [] },
  ];
  a.times.set('k1', new Map([['t1aaaa', { c: google.clock - 1000, t: google.clock - 500 }]]));
  for (let round = 0; round < 2; round++) for (const each of [a, b]) await each.engine.run();
  expect(b.groups.list.map((group) => group.name).sort()).toEqual(['House', 'Old']);
  a.groups.list = a.groups.list.filter((group) => group.id !== 'g2');
  a.at({ ...(await movePlace(a.options())), provider: 'microsoft' });
  b.groups.list = [...b.groups.list, { id: 'g3', name: 'New', lists: [] }];
  expect((await b.engine.run()).status).toBe('moved');
  b.at({ ...(await followMove(b.options())), provider: 'microsoft' });
  for (let round = 0; round < 3; round++) for (const each of [b, a]) await each.engine.run();
  for (const each of [a, b]) {
    expect(each.groups.list.map((group) => group.name).sort()).toEqual(['House', 'New']);
    expect(each.groups.list.find((group) => group.id === 'g1')?.lists).toEqual(['k1']);
    expect(each.times.get('k1')?.get('t1aaaa')).toMatchObject({ c: google.clock - 1000 });
  }
});
