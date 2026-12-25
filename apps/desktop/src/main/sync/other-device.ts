/**
 * Test runs only: another PC of yours, whose Flint moves your own lists to the other place (D-197),
 * on the fake Drives this process has.
 */
import {
  SyncEngine,
  emptyState,
  movePlace,
  type BaseStore,
  type FakeDrive,
  type LocalSide,
} from '@flint/core/sync';

export async function moveListsAway(
  places: Readonly<Record<'google' | 'microsoft', FakeDrive>>,
  to: 'google' | 'microsoft',
  account: string,
): Promise<void> {
  const from = places[to === 'google' ? 'microsoft' : 'google'];
  const lists = new Map<string, { name: string; text: string }>();
  const kept = new Map<string, string>();
  const bases: BaseStore = {
    get: (id) => Promise.resolve(kept.get(id) ?? null),
    set: (id, text) => Promise.resolve(void kept.set(id, text)),
    delete: (id) => Promise.resolve(void kept.delete(id)),
  };
  const state = emptyState();
  state.mode = 'everything';
  const now = (): number => from.clock;
  const local: LocalSide = {
    device: 'LAPTOP',
    now,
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
    groups: () => Promise.resolve([]),
    applyGroups: () => Promise.resolve(),
    taskTimes: () => Promise.resolve(new Map()),
    applyTaskTimes: () => Promise.resolve(),
    renamedTasks: () => Promise.resolve(),
    readAttachment: () => Promise.resolve(null),
    attachmentSize: () => Promise.resolve(null),
    writeAttachment: () => Promise.resolve(),
    linkedFileSize: () => Promise.resolve(null),
  };
  const app = { name: 'Flint', version: '1.11.0' };
  const folderName = 'Flint (development)';
  const engine = new SyncEngine({ drive: from.as(), local, bases, state, folderName, app });
  // It has your lists, as any PC that syncs.
  await engine.run();
  await movePlace({
    from: from.as(),
    to: places[to].as(),
    place: { provider: to, account },
    state,
    save: () => Promise.resolve(),
    bases,
    read: (id) => local.read(id),
    device: local.device,
    app,
    now,
    folderName,
    gathered: () => engine.gather(),
    settled: async () => (await engine.run()).status === 'synced',
  });
}
