import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { INBOX, Workspace } from './workspace';

/** The phone's workspace with spaces beside your own lists (SPACE-11, docs/04 §9, D-224). */

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const LATER = new Date(2026, 2, 10, 12, 0, 0);
const list = (id: string, lines = '', mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n${lines}`;
const space = (id: string, name: string): string => JSON.stringify({ flint: 1, id, name });

const FILES = {
  'Inbox.md': list('inbox'),
  'Groceries.md': list('mine1', '- [ ] Coffee [id:: co01]\n'),
  'Spaces/Home/.flint/space.json': space('s-home1', 'Home'),
  'Spaces/Home/Groceries.md': list(
    'gro1',
    '- [ ] Milk [pinned:: true] [id:: mi01]\n- [ ] Eggs [id:: eg01]\n',
  ),
  'Spaces/Home/Repairs.md': list('rep1', 'The tiles\n', 'note'),
  'Spaces/Home/.flint/sidebar.json': JSON.stringify({
    flint: 1,
    items: [{ list: 'rep1' }, { list: 'gro1' }],
  }),
  // Not a space: a folder without `space.json` stays outside Flint (D-23).
  'Spaces/Holiday/Notes.md': list('hol1', 'x\n', 'note'),
};

async function open(more: Record<string, string> = {}) {
  const files = new MemoryFiles({ ...FILES, ...more });
  const flint = await Workspace.open(files, NOW);
  return {
    files,
    flint,
    names: (id?: string) =>
      flint
        .listsView('manual', id)
        .items.map((item) => (item.kind === 'list' ? item.list.name : `[${item.name}]`)),
  };
}

describe('spaces in the phone’s workspace (SPACE-11, D-224)', () => {
  it('finds the folders that are spaces, each with its own lists in its own order', async () => {
    const { flint, names } = await open();
    expect(flint.spaces()).toEqual([
      { id: 'personal', name: '', folder: '' },
      { id: 's-home1', name: 'Home', folder: 'Spaces/Home' },
    ]);
    expect(names()).toEqual(['Groceries']);
    expect(names('s-home1')).toEqual(['Repairs', 'Groceries']);
    expect(flint.spaceOf('gro1')).toBe('s-home1');
    expect(flint.folderOf('gro1')).toBe('Spaces/Home');
    expect(flint.folderOf('mine1')).toBe('');
    // A space that is gone, or was never here: your own lists.
    expect(names('s-gone1')).toEqual(['Groceries']);
  });

  it('shows Today, reminders and search across all, with the space’s name', async () => {
    const { flint } = await open();
    const { pinned } = flint.todayView(NOW);
    expect(pinned).toMatchObject([{ title: 'Milk', listName: 'Groceries', space: 'Home' }]);
    await flint.setPinned('co01', true, NOW);
    expect(flint.todayView(NOW).pinned.map((task) => task.space)).toEqual([undefined, 'Home']);
    expect(JSON.stringify(flint.search('tiles'))).toContain('Repairs');
  });

  it('changes tasks in a space’s file only, and undoes it', async () => {
    const { files, flint } = await open();
    const mine = files.texts.get('Groceries.md');
    await flint.setDone('mi01', true, NOW);
    expect(files.texts.get('Spaces/Home/Groceries.md')).toMatch(/- \[x\] Milk/);
    expect(files.texts.get('Groceries.md')).toBe(mine);
    await flint.undo(LATER);
    expect(files.texts.get('Spaces/Home/Groceries.md')).toMatch(/- \[ \] Milk/);
    await flint.capture('Bread', 'gro1', NOW);
    expect(files.texts.get('Spaces/Home/Groceries.md')).toContain('Bread');
    expect(files.texts.get('Spaces/Home/.flint/meta.json')).toContain('created');
    // `##` with a name both have: your own.
    await flint.capture('Tea ##Groceries', INBOX, NOW);
    expect(files.texts.get('Groceries.md')).toContain('Tea');
  });

  it('moves tasks between lists of one name in two spaces, and back', async () => {
    const { files, flint } = await open();
    const before = [files.texts.get('Groceries.md'), files.texts.get('Spaces/Home/Groceries.md')];
    await flint.moveTo('eg01', 'mine1', NOW);
    expect(files.texts.get('Groceries.md')).toContain('Eggs');
    expect(files.texts.get('Spaces/Home/Groceries.md')).not.toContain('Eggs');
    await flint.undo(LATER);
    expect([files.texts.get('Groceries.md'), files.texts.get('Spaces/Home/Groceries.md')]).toEqual(
      before,
    );
  });

  it('makes, renames, copies and groups lists where they are', async () => {
    const { files, flint, names } = await open();
    expect(flint.nameProblem('Groceries')).not.toBeNull();
    expect(flint.nameProblem('Repairs')).toBeNull();
    expect(flint.nameProblem('Repairs', undefined, 's-home1')).not.toBeNull();
    const made = await flint.newList('Chores', 'tasks', NOW, 's-home1');
    expect(files.texts.has('Spaces/Home/Chores.md')).toBe(true);
    await flint.renameList(made.listId, 'Jobs');
    expect(files.texts.has('Spaces/Home/Jobs.md')).toBe(true);
    const copy = await flint.duplicateList('gro1', NOW);
    expect(flint.spaceOf(copy.listId)).toBe('s-home1');
    expect(files.texts.has('Spaces/Home/Groceries copy.md')).toBe(true);
    await flint.newGroup('Flat', 'gro1');
    expect(names('s-home1')).toEqual(['[Flat]', 'Repairs', 'Groceries copy', 'Jobs']);
    expect(names()).toEqual(['Groceries']);
    // The same name in your own lists is free.
    await flint.newGroup('Flat');
    expect(names()).toEqual(['[Flat]', 'Groceries']);
    const note = await flint.taskToNote('eg01', NOW);
    expect(flint.spaceOf(note?.listId ?? '')).toBe('s-home1');
  });

  it('keeps each space’s Trash in its folder, and puts things back where they were', async () => {
    const { files, flint, names } = await open();
    await flint.deleteTask('eg01', NOW);
    await flint.deleteList('rep1', NOW);
    await flint.deleteList('mine1', NOW);
    const trashed = [...files.texts.keys()].filter((path) => path.includes('.flint/trash/'));
    expect(trashed.filter((path) => path.startsWith('Spaces/Home/.flint/trash/'))).toHaveLength(2);
    expect(flint.listsView().trash).toBe(3);
    const trash = await flint.trash();
    expect(trash.map(({ title, space: of }) => [title, of]).sort()).toEqual([
      ['Eggs', 'Home'],
      ['Groceries', undefined],
      ['Repairs', 'Home'],
    ]);
    for (const { file } of trash) await flint.restore(file, LATER);
    expect(names('s-home1')).toContain('Repairs');
    expect(names()).toEqual(['Groceries']);
    expect(flint.locate('eg01')).toBe('gro1');
    expect(flint.listsView().trash).toBe(0);
    await expect(flint.restore('s-home1/../../Inbox.md', NOW)).rejects.toThrow('not in the Trash');
    await expect(flint.restore('s-other/2026-03-10-112005-x.md', NOW)).rejects.toThrow('gone');
  });

  it('gives your own sync nothing of a space, and takes nothing from it for one', async () => {
    const { flint } = await open();
    expect(
      flint
        .syncEntries()
        .map(({ listId }) => listId)
        .sort(),
    ).toEqual(['inbox', 'mine1']);
    expect(flint.syncGroups()).toEqual([]);
    expect(await flint.syncText('gro1')).toBeNull();
    await flint.syncTrashList('gro1', NOW);
    expect(flint.spaceOf('gro1')).toBe('s-home1');
    // Another device's "Repairs" of your own is a list beside the space's.
    await flint.syncWrite('mine2', list('mine2', 'x\n', 'note'), 'Repairs', null);
    expect(flint.spaceOf('mine2')).toBe('personal');
  });

  it('takes the pictures along into a space, and keeps the originals', async () => {
    const { files, flint } = await open();
    const picture = new Uint8Array([1, 2, 3]);
    for (const name of ['a.png', 'b.png', 'c.png', 'd e.png'])
      files.bytes.set(`attachments/${name}`, picture);
    const there = (name: string): Uint8Array | undefined =>
      files.bytes.get(`Spaces/Home/attachments/${name}`);
    await flint.capture('Lamp', 'gro1', NOW, ['attachments/a.png']);
    expect(there('a.png')).toEqual(picture);
    await flint.appendToNote('rep1', '![](attachments/b.png)', NOW);
    expect(there('b.png')).toEqual(picture);
    // One moved in, its picture in a subtask's notes too.
    const own = await flint.capture('Shelf', 'mine1', NOW, ['attachments/c.png']);
    expect(there('c.png')).toBeUndefined();
    await flint.moveTo(own?.key ?? '', 'gro1', NOW);
    expect(there('c.png')).toEqual(picture);
    // From the editor, before the text says it.
    expect(await flint.filesFor('rep1', ['attachments/d%20e.png'])).toEqual([
      'attachments/d%20e.png',
    ]);
    expect(there('d e.png')).toEqual(picture);
    expect(files.bytes.get('attachments/c.png')).toEqual(picture);
  });

  it('never writes over a file of that name in the space', async () => {
    const { files, flint } = await open();
    files.bytes.set('attachments/a.png', new Uint8Array([1]));
    files.bytes.set('Spaces/Home/attachments/a.png', new Uint8Array([2]));
    await flint.capture('Lamp', 'gro1', NOW, ['attachments/a.png']);
    expect(files.bytes.get('Spaces/Home/attachments/a.png')).toEqual(new Uint8Array([2]));
  });

  it('means your own list of a name, unless the space’s was picked (SPACE-04)', async () => {
    const { flint } = await open();
    const own = await flint.capture('Tea ##groceries', INBOX, NOW);
    expect(own?.listId).toBe('mine1');
    const picked = await flint.capture('Tea ##groceries', INBOX, NOW, [], '', false, 'gro1');
    expect(picked?.listId).toBe('gro1');
    // The pick counts only while `##` still names it.
    const other = await flint.capture('Tea', INBOX, NOW, [], '', false, 'gro1');
    expect(other?.listId).toBe(INBOX);
  });

  it('locks only your own notes, and knows Inbox only as yours', async () => {
    const { flint } = await open({
      'Spaces/Home/Inbox.md': list('inbox', '- [ ] Not mine [id:: nm01]\n'),
    });
    expect(await flint.lockNote('rep1', true, NOW)).toBeNull();
    expect(flint.isLocked('rep1')).toBe(false);
    await flint.capture('Mine', INBOX, NOW);
    expect(flint.list(INBOX, NOW)?.items).toHaveLength(1);
    expect(flint.task('nm01', NOW)?.listId).toBe('file:Spaces/Home/Inbox');
  });

  it('is as it was without any space', async () => {
    const files = new MemoryFiles({
      'Inbox.md': list('inbox'),
      'Trip.md': list('trp1', '', 'note'),
    });
    const flint = await Workspace.open(files, NOW);
    expect(flint.spaces()).toHaveLength(1);
    expect(flint.listInfos().map(({ name }) => name)).toEqual(['Inbox', 'Trip']);
  });
});
