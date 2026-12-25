import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { sortTasks } from './views';
import { INBOX, NameProblem, Workspace } from './workspace';

/** Tuesday 10 March 2026, 11:20: the end-to-end tests' day (D-107). */
const NOW = new Date(2026, 2, 10, 11, 20, 5);
const later = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);

const head = (id: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const UNICORN = `${head('uni1')}Some words that aren't a task.

- [ ] Fix the login loop [priority:: high] [id:: aa11]
    It bounces back to \`/login\`.
    - [x] Reproduce it [completion:: 2026-03-09T10:00] [id:: aa12]
    - [ ] Check the cookie domain [id:: aa13]
- [ ] Review the pull request [reminder:: 2026-03-10T15:00] [pinned:: true] [id:: bb11]
- [ ] Rotate the storage keys [reminder:: 2026-03-10T09:00] [due:: 2026-04-01] [id:: cc11]

## Completed
- [x] Ship the hotfix [pinned:: true] [completion:: 2026-03-10T09:12] [id:: dd11]
`;

async function open(
  texts: Record<string, string> = {},
): Promise<{ files: MemoryFiles; flint: Workspace; text: (path: string) => string | undefined }> {
  const files = new MemoryFiles({ 'Inbox.md': head('inbox'), 'Unicorn.md': UNICORN, ...texts });
  const flint = await Workspace.open(files, NOW);
  return { files, flint, text: (path) => files.texts.get(path) };
}
const titles = (rows: readonly { readonly title: string }[]): string[] =>
  rows.map(({ title }) => title);
const trashFiles = (files: MemoryFiles): string[] =>
  [...files.texts.keys()].filter((path) => path.startsWith('.flint/trash/'));

describe('opening the Flint folder (docs/04 §8, LIST-03)', () => {
  it('makes Inbox in an empty folder', async () => {
    const files = new MemoryFiles();
    const flint = await Workspace.open(files, NOW);
    expect(files.texts.get('Inbox.md')).toBe(head('inbox'));
    expect(flint.list(INBOX, NOW)).toMatchObject({ name: 'Inbox', mode: 'tasks', open: 0 });
  });

  it('takes a file called Inbox as Inbox, keeping what is in it', async () => {
    const { flint, text } = await open({ 'Inbox.md': '- [ ] Written by hand\n' });
    expect(text('Inbox.md')).toMatch(
      /^---\nflint: 1\nid: inbox\nmode: tasks\n---\n- \[ \] Written by hand \[id:: \w+\]\n$/,
    );
    expect(flint.inboxOpen()).toBe(1);
  });

  it('leaves every other file byte for byte as it was', async () => {
    const byHand = '# Plans\r\n\r\n* one\r\n';
    const { flint, text } = await open({ 'Plans.md': byHand });
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(text('Plans.md')).toBe(byHand);
    expect(flint.list('file:Plans', NOW)).toMatchObject({ mode: 'note', noteText: byHand });
  });

  it('never writes a file from a newer Flint, or one that is not text', async () => {
    const newer = `---\nflint: 2\nid: new1\nmode: tasks\n---\n- [ ] Later [id:: ee11]\n`;
    const { files, flint, text } = await open({ 'Newer.md': newer });
    await expect(flint.setDone('ee11', true, NOW)).rejects.toThrow('newer-format');
    expect(await flint.deleteTask('ee11', NOW)).toBeNull();
    expect(text('Newer.md')).toBe(newer);
    expect(trashFiles(files)).toEqual([]);
    files.notText.add('Unicorn.md');
    await expect(flint.setDone('aa11', true, NOW)).rejects.toThrow('not-utf8');
    expect(text('Unicorn.md')).toBe(UNICORN);
  });
});

describe('a list (MOB-05)', () => {
  it('shows tasks, what they have, other text and the Completed section', async () => {
    const { flint } = await open();
    const list = flint.list('uni1', NOW);
    expect(list).toMatchObject({ name: 'Unicorn', open: 3 });
    expect(list?.items[0]).toEqual({ kind: 'text', text: "Some words that aren't a task." });
    expect(list?.items[1]).toMatchObject({
      kind: 'task',
      task: { priority: 'high', subtasks: [{ done: true }, { done: false }] },
    });
    expect(list?.items[3]).toMatchObject({ task: { reminder: { state: 'overdue' } } });
    expect(titles(list?.completed ?? [])).toEqual(['Ship the hotfix']);
  });

  it('completes a task with its subtasks and undoes it exactly (TASK-06, D-165 Q5)', async () => {
    const { flint, text } = await open();
    expect(await flint.setDone('aa11', true, NOW)).toMatchObject({ label: 'Task completed' });
    expect(text('Unicorn.md')).toContain(
      '## Completed\n- [x] Fix the login loop [completion:: 2026-03-10T11:20] [priority:: high] [id:: aa11]',
    );
    expect(await flint.undo(later(1))).toBe(true);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(await flint.undo(later(1))).toBe(false);
  });

  it('reopens a task where it was (TASK-06)', async () => {
    const { flint, text } = await open();
    await flint.setDone('bb11', true, NOW);
    await flint.setDone('bb11', false, later(1));
    expect(text('Unicorn.md')).toBe(UNICORN);
  });

  it('changes only the task it is asked to, keeping fields it does not know', async () => {
    const { flint, text } = await open();
    await flint.setPriority('cc11', 'low', NOW);
    expect(text('Unicorn.md')).toBe(
      UNICORN.replace(
        '[reminder:: 2026-03-10T09:00] [due:: 2026-04-01] [id:: cc11]',
        '[reminder:: 2026-03-10T09:00] [priority:: low] [id:: cc11] [due:: 2026-04-01]',
      ),
    );
  });

  it('reads shorthand in an edited title, and never empties a task without notes', async () => {
    const { flint } = await open();
    await flint.editTitle('cc11', 'Rotate all the keys !m', NOW);
    expect(flint.task('cc11', NOW)).toMatchObject({
      title: 'Rotate all the keys',
      priority: 'medium',
    });
    expect(await flint.editTitle('cc11', '  ', NOW)).toBeNull();
  });

  it('adds a subtask after the others, one level deep (TASK-04)', async () => {
    const { flint, text } = await open();
    await flint.addSubtask('aa11', 'Ask Alex !l', NOW);
    expect(text('Unicorn.md')).toMatch(
      /\[id:: aa13\]\n {4}- \[ \] Ask Alex \[priority:: low\] \[id:: \w+\]\n- \[ \] Review/,
    );
    expect(await flint.addSubtask('aa13', 'Deeper', NOW)).toBeNull();
    expect(flint.task('aa13', NOW)?.isSubtask).toBe(true);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
  });

  it('makes a checkbox line in the notes a subtask, once (docs/04 §3)', async () => {
    const { files, flint, text } = await open();
    await flint.setBody('bb11', 'Look at the tests\n- [ ] Ask Alex\n    about the mocks', NOW);
    expect(text('Unicorn.md')).toMatch(
      /\[id:: bb11\]\n {4}Look at the tests\n {4}- \[ \] Ask Alex \[id:: \w+\]\n {8}about the mocks\n/,
    );
    expect(flint.task('bb11', NOW)).toMatchObject({
      body: 'Look at the tests',
      subtasks: [{ title: 'Ask Alex', body: 'about the mocks' }],
    });
    await flint.setBody('bb11', 'Look at all the tests', NOW);
    expect(flint.task('bb11', NOW)?.subtasks).toHaveLength(1);
    const again = await Workspace.open(files, NOW);
    expect(again.task('bb11', NOW)).toEqual(flint.task('bb11', NOW));
  });

  it('moves a task to another list and back (TASK-11)', async () => {
    const { flint, text } = await open();
    expect(await flint.moveTo('aa11', INBOX, NOW)).toMatchObject({ label: 'Moved to Inbox' });
    expect(flint.locate('aa13')).toBe(INBOX);
    expect(text('Unicorn.md')).not.toContain('aa11');
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(text('Inbox.md')).toBe(head('inbox'));
  });

  it('takes a change made to the file meanwhile, instead of writing over it (docs/04 §6)', async () => {
    const { files, flint, text } = await open();
    files.set('Unicorn.md', UNICORN.replace('Rotate the', 'Rotate every'));
    await flint.setPinned('cc11', true, NOW);
    expect(text('Unicorn.md')).toContain('Rotate every storage keys');
    expect(flint.task('cc11', NOW)).toMatchObject({ pinned: true });
  });

  it('changes nothing when the phone cannot write, and works again after (DATA-01)', async () => {
    const { files, flint, text } = await open();
    files.failing.add('Unicorn.md');
    await expect(flint.setDone('aa11', true, NOW)).rejects.toThrow('no space');
    await expect(flint.deleteTask('aa11', NOW)).rejects.toThrow('no space');
    expect(flint.task('aa11', NOW)?.done).toBe(false);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(trashFiles(files)).toEqual([]);
    files.failing.clear();
    await flint.setDone('aa11', true, NOW);
    expect(flint.task('aa11', NOW)?.done).toBe(true);
  });

  it('runs changes asked for at once one after another, losing none', async () => {
    const { flint } = await open();
    await Promise.all([
      flint.setPriority('bb11', 'high', NOW),
      flint.capture('One more', 'uni1', NOW),
      flint.setDone('cc11', true, NOW),
      flint.setPinned('aa11', true, NOW),
    ]);
    expect(flint.task('bb11', NOW)?.priority).toBe('high');
    expect(flint.task('cc11', NOW)?.done).toBe(true);
    expect(flint.task('aa11', NOW)?.pinned).toBe(true);
    expect(flint.list('uni1', NOW)?.open).toBe(3);
  });
});

describe('Today (MOB-04)', () => {
  it('has the pinned tasks, the next reminder, what is overdue and the progress', async () => {
    const { flint } = await open();
    const today = flint.todayView(NOW);
    expect(titles(today.pinned)).toEqual(['Review the pull request', 'Ship the hotfix']);
    expect(today).toMatchObject({
      open: 1,
      remindersLeft: 1,
      next: { title: 'Review the pull request', listName: 'Unicorn' },
      progress: { done: 1, total: 3 },
    });
    expect(titles(today.high)).toEqual(['Fix the login loop']);
    expect(titles(today.overdue)).toEqual(['Rotate the storage keys']);
  });

  it('puts a task pinned here first, keeps its order in today.json, and asks the next day (TODAY-02)', async () => {
    const { files, flint } = await open();
    await flint.setPinned('cc11', true, NOW);
    expect(titles(flint.todayView(NOW).pinned)[0]).toBe('Rotate the storage keys');
    expect(flint.todayView(NOW).rollover).toEqual([]);
    const tomorrow = later(24 * 60);
    await flint.setPriority('cc11', 'low', NOW);
    const again = await Workspace.open(files, tomorrow);
    expect(titles(again.todayView(tomorrow).rollover)).toContain('Rotate the storage keys');
    await again.answerRollover(false, tomorrow);
    expect(again.todayView(tomorrow).pinned).toEqual([]);
    await again.undo(tomorrow);
    expect(again.todayView(tomorrow).open).toBe(2);
    expect(again.todayView(tomorrow).rollover).toEqual([]);
  });

  it('lists the reminders still to ring, for Android (MOB-08)', async () => {
    const { flint } = await open();
    expect(flint.reminders(NOW)).toEqual([
      {
        key: 'bb11',
        at: new Date(2026, 2, 10, 15).getTime(),
        title: 'Review the pull request',
        listName: 'Unicorn',
        priority: null,
      },
    ]);
    await flint.setMuted('bb11', true, NOW);
    expect(flint.reminders(NOW)).toEqual([]);
  });
});

describe('capture (MOB-02, CAP-02, CAP-03, CAP-05)', () => {
  it('goes to the top of the list it was opened from, shorthand read', async () => {
    const { files, flint, text } = await open();
    const done = await flint.capture('Call Alex !h @16:00\nabout the plan', 'uni1', NOW);
    expect(done).toMatchObject({ label: 'Added to Unicorn', listId: 'uni1' });
    expect(text('Unicorn.md')).toMatch(
      /task\.\n\n- \[ \] Call Alex \[reminder:: 2026-03-10T16:00\] \[priority:: high\] \[id:: \w+\]\n {4}about the plan\n/,
    );
    const meta = JSON.parse(files.texts.get('.flint/meta.json') ?? '') as {
      tasks: Record<string, unknown>;
    };
    expect(meta.tasks[done?.key ?? '']).toEqual({
      created: '2026-03-10T11:20',
      lastTouched: '2026-03-10T11:20',
      captured: '2026-03-10T11:20',
    });
  });

  it('goes to the list ## names, making it when it is new; undo takes both away', async () => {
    const { flint, text } = await open();
    expect(await flint.capture('Pay it ##unicorn', INBOX, NOW)).toMatchObject({ listId: 'uni1' });
    await flint.capture('Oat milk ##Groceries', INBOX, NOW);
    expect(text('Groceries.md')).toContain('Oat milk');
    await flint.undo(NOW);
    expect(text('Groceries.md')).toBeUndefined();
    expect(await flint.capture('   ', INBOX, NOW)).toBeNull();
  });
});

describe('lists, notes and the Trash (LIST-01, MOB-10)', () => {
  it('makes, renames and deletes a list; each undone', async () => {
    const { flint, text } = await open();
    const { listId } = await flint.newList('Groceries', 'tasks', NOW);
    await flint.renameList(listId, 'Shopping');
    expect(text('Shopping.md')).toBe(head(listId));
    await flint.undo(NOW);
    expect(text('Groceries.md')).toBe(head(listId));
    await flint.deleteList('uni1', NOW);
    expect(text('.flint/trash/2026-03-10-112005-Unicorn.md')).toBe(UNICORN);
    expect(flint.listsView()).toMatchObject({ trash: 1 });
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(flint.listsView()).toMatchObject({ trash: 0 });
  });

  it('says why a name cannot be used', async () => {
    const { flint } = await open();
    await expect(flint.newList('unicorn', 'note', NOW)).rejects.toThrow(NameProblem);
    expect(flint.nameProblem('a/b')).not.toBeNull();
    expect(flint.nameProblem('  ')).toBe('It needs a name');
    expect(await flint.renameList(INBOX, 'Other')).toBeNull();
    expect(await flint.deleteList(INBOX, NOW)).toBeNull();
  });

  it('keeps a deleted task as the desktop does, and restores it (DATA-02)', async () => {
    const { flint, text } = await open();
    await flint.deleteTask('aa13', NOW);
    expect(text('.flint/trash/2026-03-10-112005-task-aa13.md')).toBe(
      '---\nflint: 1\ntrashed: 2026-03-10T11:20\nlist: uni1\nlistName: "Unicorn"\n---\n- [ ] Check the cookie domain [id:: aa13]\n',
    );
    const [item] = await flint.trash();
    expect(item).toMatchObject({ kind: 'task', title: 'Check the cookie domain', from: 'Unicorn' });
    expect(await flint.restore(item?.file ?? '', NOW)).toMatchObject({
      label: 'Restored to Unicorn',
    });
    expect(flint.locate('aa13')).toBe('uni1');
    expect(await flint.trash()).toEqual([]);
    await flint.undo(NOW);
    expect(await flint.trash()).toHaveLength(1);
  });

  it('undoes a delete, restores a list beside one of its name, and empties the Trash', async () => {
    const { files, flint, text } = await open();
    await flint.deleteTask('aa11', NOW);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(trashFiles(files)).toEqual([]);
    await flint.deleteList('uni1', NOW);
    await flint.newList('Unicorn', 'note', NOW);
    const [item] = await flint.trash();
    await flint.restore(item?.file ?? '', NOW);
    expect(text('Unicorn (restored).md')).toBe(UNICORN);
    await flint.deleteTask('aa11', NOW);
    await flint.deleteForever((await flint.trash()).map(({ file }) => file));
    expect(trashFiles(files)).toEqual([]);
    await expect(flint.deleteForever(['../Unicorn.md'])).rejects.toThrow('not in the Trash');
  });

  it('lets go of what has been in the Trash for 30 days, and nothing else', async () => {
    const { files } = await open({
      '.flint/trash/2026-02-07-100000-Old.md': head('old1'),
      '.flint/trash/2026-02-09-100000-Kept.md': head('kep1'),
      '.flint/trash/by hand.md': 'mine',
    });
    expect(trashFiles(files)).toEqual([
      '.flint/trash/2026-02-09-100000-Kept.md',
      '.flint/trash/by hand.md',
    ]);
  });

  it('saves a note byte for byte, and gives one without a header its ID (D-23)', async () => {
    const { flint, text } = await open({
      'Plan.md': `${head('pln1', 'note')}Old\n`,
      'Hand.md': '---\ntags: x\n---\nText\n',
    });
    const words = '# New\r\n\r\n\ttabs   and  spaces\n';
    expect(await flint.saveNote('pln1', words, NOW)).toBe('pln1');
    expect(text('Plan.md')).toBe(head('pln1', 'note') + words);
    const id = await flint.saveNote('file:Hand', 'Text, edited\n', NOW);
    expect(text('Hand.md')).toBe(
      `---\nflint: 1\nid: ${id}\nmode: note\ntags: x\n---\nText, edited\n`,
    );
    expect(await flint.saveNote(id, 'Again\n', NOW)).toBe(id);
  });

  it('converts a list to a note and back without losing anything (LIST-04)', async () => {
    const { flint, text } = await open();
    expect(await flint.convertList('uni1', NOW)).toMatchObject({ label: 'Now a note' });
    expect(flint.list('uni1', NOW)?.noteText).toContain('Fix the login loop');
    expect(flint.reminders(NOW)).toEqual([]);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(await flint.convertList(INBOX, NOW)).toBeNull();
  });

  it('duplicates a list below it: new IDs, no reminders; undo takes the copy away (D-72)', async () => {
    const { flint, text } = await open({ 'Trip.md': head('trp1', 'note') });
    const { listId } = await flint.duplicateList('uni1', NOW);
    const copy = text('Unicorn copy.md') ?? '';
    expect(copy).not.toMatch(/reminder|aa11|uni1/);
    expect(flint.list(listId, NOW)).toMatchObject({ name: 'Unicorn copy', open: 3 });
    const names = flint.listsView().items.map((item) => item.kind === 'list' && item.list.name);
    expect(names.indexOf('Unicorn copy')).toBe(names.indexOf('Unicorn') + 1);
    await flint.undo(NOW);
    expect(text('Unicorn copy.md')).toBeUndefined();
  });

  it('orders lists and groups, each undone, keeping what it does not know (LIST-05)', async () => {
    const { files, flint } = await open({
      'Trip.md': head('trp1', 'note'),
      'Zoo.md': head('zoo1'),
      '.flint/sidebar.json': JSON.stringify({ flint: 1, later: 'kept', items: [{ list: 'zoo1' }] }),
    });
    const shown = (): unknown =>
      flint
        .listsView()
        .items.map((item) =>
          item.kind === 'group' ? [item.name, ...titles2(item.lists)] : item.list.name,
        );
    const titles2 = (lists: readonly { readonly name: string }[]): string[] =>
      lists.map(({ name }) => name);
    expect(shown()).toEqual(['Zoo', 'Trip', 'Unicorn']);
    await flint.placeList('uni1', { group: null, index: 0 });
    expect(shown()).toEqual(['Unicorn', 'Zoo', 'Trip']);
    await flint.newGroup('Work', 'trp1');
    expect(shown()).toEqual([['Work', 'Trip'], 'Unicorn', 'Zoo']);
    await expect(flint.newGroup('work')).rejects.toThrow(NameProblem);
    const work = flint.listsView().items[0];
    const group = work?.kind === 'group' ? work.id : '';
    await flint.placeList('zoo1', { group, index: 0 });
    expect(shown()).toEqual([['Work', 'Zoo', 'Trip'], 'Unicorn']);
    expect(await flint.placeList('zoo1', { group, index: 0 })).toBeNull();
    await flint.placeList(group, { group: null, index: 1 });
    expect(shown()).toEqual(['Unicorn', ['Work', 'Zoo', 'Trip']]);
    await flint.deleteGroup(group);
    expect(shown()).toEqual(['Unicorn', 'Zoo', 'Trip']);
    await flint.undo(NOW);
    expect(shown()).toEqual(['Unicorn', ['Work', 'Zoo', 'Trip']]);
    expect(JSON.parse(files.texts.get('.flint/sidebar.json') ?? '')).toEqual({
      flint: 1,
      later: 'kept',
      items: [{ list: 'uni1' }, { group, name: 'Work', lists: ['zoo1', 'trp1'] }],
    });
    expect((await Workspace.open(files, NOW)).listsView()).toEqual(flint.listsView());
  });

  it('sorts lists by what was edited last, groups staying in place (LIST-06)', async () => {
    const { flint } = await open({ 'Trip.md': head('trp1'), 'Zoo.md': head('zoo1') });
    await flint.capture('A bear', 'zoo1', NOW);
    const first = flint.listsView('edited').items[0];
    expect(first).toMatchObject({ list: { name: 'Zoo' } });
    expect(flint.listsView().items[0]).toMatchObject({ list: { name: 'Trip' } });
  });

  it('sorts tasks for a look, never in the file (TASK-08)', async () => {
    const { flint, text } = await open();
    const tasks = (flint.list('uni1', NOW)?.items ?? []).flatMap((item) =>
      item.kind === 'task' ? [item.task] : [],
    );
    await flint.setPriority('cc11', 'medium', NOW);
    expect(titles(sortTasks(tasks, 'priority'))[0]).toBe('Fix the login loop');
    expect(titles(sortTasks(tasks, 'reminder'))).toEqual([
      'Rotate the storage keys',
      'Review the pull request',
      'Fix the login loop',
    ]);
    expect(titles(sortTasks([...tasks].reverse(), 'added'))).toEqual(titles([...tasks].reverse()));
    expect(text('Unicorn.md')?.indexOf('aa11')).toBeLessThan(
      text('Unicorn.md')?.indexOf('cc11') ?? 0,
    );
  });

  it('shows the groups and order of sidebar.json, keeping quick notes apart', async () => {
    const { flint } = await open({
      'Trip.md': head('trp1', 'note'),
      'Quick note 2026-03-10 0855.md':
        '---\nflint: 1\nid: qck1\nmode: note\nquick: true\n---\nhm\n',
      '.flint/sidebar.json': JSON.stringify({
        flint: 1,
        items: [{ group: 'g1', name: 'Work', lists: ['gone', 'uni1'] }],
      }),
    });
    const { items, quick } = flint.listsView();
    expect(items).toMatchObject([
      { kind: 'group', name: 'Work', lists: [{ name: 'Unicorn', open: 3 }] },
      { kind: 'list', list: { name: 'Trip', mode: 'note' } },
    ]);
    expect(quick).toMatchObject([{ id: 'qck1' }]);
  });
});
