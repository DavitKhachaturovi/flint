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

  it('moves a task to the ##list typed in its title, one undo with the rest (D-111)', async () => {
    const { flint, text } = await open({ 'Infra.md': head('inf1') });
    const done = await flint.editTitle('cc11', 'Rotate the keys !h ##infra', NOW);
    expect(done).toMatchObject({ label: 'Moved to Infra', listId: 'inf1' });
    expect(flint.task('cc11', NOW)).toMatchObject({
      title: 'Rotate the keys',
      priority: 'high',
      listName: 'Infra',
    });
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(text('Infra.md')).toBe(head('inf1'));
    await flint.editTitle('cc11', 'Rotate the storage keys ##Later', NOW);
    expect(text('Later.md')).toContain('Rotate the storage keys');
    await flint.undo(NOW);
    expect(text('Later.md')).toBeUndefined();
    // Its own list: only the name goes from the title.
    expect(await flint.editTitle('cc11', 'Rotate the storage keys ##unicorn', NOW)).toBeNull();
  });

  it('edits a title from its source: links and formatting stay (LIST-02, MOB-14)', async () => {
    const line = 'Review [the PR](https://example.com/pr/42) **today**, \\[a::b]';
    const { flint, text } = await open({
      'Work.md': `${head('wrk1')}- [ ] ${line} [id:: ww11]\n`,
    });
    const task = flint.task('ww11', NOW);
    expect(task).toMatchObject({ title: 'Review the PR today, [a::b]', source: line });
    expect(await flint.editTitle('ww11', task?.source ?? '', NOW)).toBeNull();
    await flint.editTitle('ww11', `${task?.source ?? ''}!`, NOW);
    expect(text('Work.md')).toContain(`- [ ] ${line}! [id:: ww11]`);
  });

  it('moves a subtask among its own, never out of its task (TASK-01, MOB-14)', async () => {
    const { flint, text } = await open();
    await flint.place('aa13', 'before', 'aa12', NOW);
    expect(titles(flint.task('aa11', NOW)?.subtasks ?? [])).toEqual([
      'Check the cookie domain',
      'Reproduce it',
    ]);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(await flint.place('aa13', 'before', 'bb11', NOW)).toBeNull();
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

  it('moves overdue reminders to the next time their hour comes, in one undo (D-220)', async () => {
    const { flint } = await open();
    const before = flint.todayView(NOW).overdue.map(({ key, reminder }) => [key, reminder?.at]);
    expect(before.length).toBeGreaterThan(0);
    const early = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 0, 1);
    const first = String(before[0]?.[0]);
    expect((await flint.moveOverdue(NOW, first))?.label).toMatch(
      /^Rolled over to (today|tomorrow) \d\d:\d\d$/,
    );
    expect(flint.todayView(NOW).overdue.map(({ key }) => key)).not.toContain(first);
    expect(flint.todayView(NOW).overdue).toHaveLength(before.length - 1);
    await flint.undo(NOW);
    await flint.moveOverdue(NOW);
    expect(flint.todayView(NOW).overdue).toEqual([]);
    for (const [key, at] of before) {
      const was = new Date(Number(at));
      const now = new Date(flint.task(String(key), NOW)?.reminder?.at ?? 0);
      expect([now.getHours(), now.getMinutes()]).toEqual([was.getHours(), was.getMinutes()]);
      expect(now.getTime()).toBeGreaterThan(NOW.getTime());
      expect(now.getTime() - NOW.getTime()).toBeLessThanOrEqual(24 * 60 * 60_000);
    }
    await flint.undo(NOW);
    expect(flint.todayView(NOW).overdue.map(({ key, reminder }) => [key, reminder?.at])).toEqual(
      before,
    );
    expect(await flint.moveOverdue(early)).toBeNull();
  });

  it('has today’s other reminders after the next one, soonest first (MOB-14)', async () => {
    const { flint } = await open();
    await flint.capture('Second @18:00', INBOX, NOW);
    await flint.capture('First @17:00', INBOX, NOW);
    await flint.capture('Another day @tomorrow 9', INBOX, NOW);
    const today = flint.todayView(NOW);
    expect(today.next?.key).toBe('bb11');
    expect(titles(today.later)).toEqual(['First', 'Second']);
    expect(today.remindersLeft).toBe(3);
    // The timeline has the ones that passed too (MOB-20).
    expect(titles(today.reminders)).toEqual([
      'Rotate the storage keys',
      'Review the pull request',
      'First',
      'Second',
    ]);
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

describe('several tasks at once (TASK-07, MOB-17)', () => {
  const open3 = ['cc11', 'aa11', 'bb11'];
  /** One more open task, which stays: a list left empty gets a blank line elsewhere (docs/06 §0). */
  const LIST = UNICORN.replace('\n\n## Completed', '\n- [ ] Stays [id:: ee11]\n\n## Completed');
  const openList = (more: Record<string, string> = {}): ReturnType<typeof open> =>
    open({ 'Unicorn.md': LIST, ...more });

  it('undo puts a list’s only open task back as it was, its blank lines too (docs/06 §0)', async () => {
    const only = `${head('onl1')}Some words.\n\n- [ ] The one [id:: on11]\n\n## Completed\n- [x] Old [completion:: 2026-03-09T10:00] [id:: on12]\n`;
    const { flint, text } = await open({ 'Only.md': only });
    await flint.deleteTask('on11', NOW);
    expect(text('Only.md')).not.toContain('The one');
    await flint.undo(NOW);
    expect(text('Only.md')).toBe(only);
    await flint.setDone('on11', true, NOW);
    await flint.undo(NOW);
    expect(text('Only.md')).toBe(only);
  });

  it('moves them together, in their order, subtasks with them; one undo', async () => {
    const { flint, text } = await openList({
      'Infra.md': `${head('inf1')}- [ ] Old one [id:: ii11]\n`,
    });
    const infra = text('Infra.md');
    const done = await flint.moveTasks([...open3, 'aa13'], 'inf1', NOW);
    expect(done).toEqual({ label: '3 tasks moved to Infra', listId: 'inf1', key: null });
    const list = flint.list('inf1', NOW);
    expect(
      titles(list?.items.flatMap((item) => (item.kind === 'task' ? [item.task] : [])) ?? []),
    ).toEqual([
      'Fix the login loop',
      'Review the pull request',
      'Rotate the storage keys',
      'Old one',
    ]);
    expect(flint.task('aa11', NOW)?.subtasks).toHaveLength(2);
    expect(flint.list('uni1', NOW)?.open).toBe(1);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(LIST);
    expect(text('Infra.md')).toBe(infra);
    expect(await flint.moveTasks(open3, 'uni1', NOW)).toBeNull();
  });

  it('moves them into a new list; undo takes the list away too, unless it is in use', async () => {
    const { flint, text } = await openList();
    const done = await flint.moveTasks(open3, { newList: 'Later' }, NOW);
    expect(done?.label).toBe('3 tasks moved to Later');
    expect(flint.list(done?.listId ?? '', NOW)?.open).toBe(3);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(LIST);
    expect(text('Later.md')).toBeUndefined();
    await expect(flint.moveTo('aa11', { newList: 'unicorn' }, NOW)).rejects.toThrow(NameProblem);
    expect(text('Unicorn.md')).toBe(LIST);
  });

  it('says whether Undo is still for the same change', async () => {
    const { flint } = await openList();
    await flint.setPinned('aa11', true, NOW);
    const after = flint.ownChanges;
    flint.todayView(NOW);
    expect(flint.ownChanges).toBe(after);
    await flint.editTitle('aa11', 'Something else', NOW);
    expect(flint.ownChanges).toBeGreaterThan(after);
  });

  it('deletes them, each into the Trash, and brings all back with one undo', async () => {
    const { files, flint, text } = await openList();
    expect(await flint.deleteTasks(open3, NOW)).toMatchObject({ label: '3 tasks deleted' });
    expect(trashFiles(files)).toHaveLength(3);
    expect(flint.listsView().trash).toBe(3);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(LIST);
    expect(trashFiles(files)).toEqual([]);
    expect(flint.listsView().trash).toBe(0);
  });

  it('leaves the list and the Trash as they were when the phone is full', async () => {
    const { files, flint, text } = await openList();
    files.failing.add('Unicorn.md');
    await expect(flint.deleteTasks(open3, NOW)).rejects.toThrow();
    files.failing.clear();
    expect(trashFiles(files)).toEqual([]);
    expect(text('Unicorn.md')).toBe(LIST);
    expect(flint.listsView().trash).toBe(0);
  });

  it('completes the open ones, or reopens all when none is open', async () => {
    const { flint, text } = await openList();
    expect(await flint.toggleTasks([...open3, 'dd11'], NOW)).toMatchObject({
      label: '3 tasks completed',
    });
    expect(flint.list('uni1', NOW)?.completed).toHaveLength(4);
    expect(flint.task('aa13', NOW)?.done).toBe(true);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(LIST);
    await flint.toggleTasks(open3, NOW);
    expect(await flint.toggleTasks(open3, NOW)).toMatchObject({ label: '3 tasks reopened' });
    expect(flint.list('uni1', NOW)?.open).toBe(4);
  });

  it('decides when its turn comes, after a change still waiting', async () => {
    const { flint } = await openList();
    const [, second] = await Promise.all([
      flint.toggleTasks(open3, NOW),
      flint.toggleTasks(open3, NOW),
    ]);
    expect(second).toMatchObject({ label: '3 tasks reopened' });
  });

  it('sets the priority of the open ones it changes, and pins on top in the list’s order', async () => {
    const { flint, text } = await openList();
    expect(await flint.prioritiseTasks([...open3, 'dd11'], 'high', NOW)).toMatchObject({
      label: '2 tasks set to high priority',
    });
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(LIST);
    expect(await flint.prioritiseTasks(['aa11'], 'high', NOW)).toBeNull();
    expect(await flint.pinTasks(open3, true, NOW)).toMatchObject({
      label: '2 tasks pinned to Today',
    });
    expect(titles(flint.todayView(NOW).pinned).slice(0, 2)).toEqual([
      'Fix the login loop',
      'Rotate the storage keys',
    ]);
    expect(await flint.pinTasks(open3, false, NOW)).toMatchObject({ label: '3 tasks unpinned' });
    expect(await flint.pinTasks(['gone'], true, NOW)).toBeNull();
  });
});

describe('tasks of several lists at once, for Today (MOB-19)', () => {
  const INFRA = `${head('inf1')}- [ ] Renew it [pinned:: true] [id:: ii11]\n- [ ] Stays too [id:: ii12]\n`;
  const HOME = `${head('hom1')}- [ ] Old one [id:: hh11]\n`;
  const LIST = UNICORN.replace('\n\n## Completed', '\n- [ ] Stays [id:: ee11]\n\n## Completed');
  const both = ['ii11', 'bb11'];
  const start = (): ReturnType<typeof open> =>
    open({ 'Unicorn.md': LIST, 'Infra.md': INFRA, 'Home.md': HOME });
  const asBefore = (text: (path: string) => string | undefined): void => {
    expect(text('Unicorn.md')).toBe(LIST);
    expect(text('Infra.md')).toBe(INFRA);
    expect(text('Home.md')).toBe(HOME);
  };

  it('moves them into one list, and each back into its own with one undo', async () => {
    const { flint, text } = await start();
    const done = await flint.moveTasks(both, 'hom1', NOW);
    expect(done).toEqual({ label: '2 tasks moved to Home', listId: 'hom1', key: null });
    expect(flint.list('hom1', NOW)?.open).toBe(3);
    expect(text('Home.md')).toContain('Old one');
    await flint.undo(NOW);
    asBefore(text);
    // One of them is there already: only the other moves.
    expect(await flint.moveTasks(both, 'inf1', NOW)).toMatchObject({ label: 'Moved to Infra' });
    await flint.undo(NOW);
    asBefore(text);
    await flint.moveTasks(both, { newList: 'Later' }, NOW);
    await flint.undo(NOW);
    asBefore(text);
    expect(text('Later.md')).toBeUndefined();
  });

  it('completes, unpins, prioritises and deletes them, each with one undo', async () => {
    const { flint } = await start();
    expect(await flint.toggleTasks(both, NOW)).toMatchObject({ label: '2 tasks completed' });
    expect(await flint.toggleTasks(both, NOW)).toMatchObject({ label: '2 tasks reopened' });
    await flint.toggleTasks(['bb11'], NOW);
    // One is open, so the done one stays done.
    expect(await flint.toggleTasks(both, NOW)).toMatchObject({ label: 'Task completed' });
    const again = await start();
    const { flint: other } = again;
    expect(await other.pinTasks(both, false, NOW)).toMatchObject({ label: '2 tasks unpinned' });
    await other.undo(NOW);
    asBefore(again.text);
    await other.prioritiseTasks(both, 'high', NOW);
    await other.undo(NOW);
    asBefore(again.text);
    expect(await other.deleteTasks(both, NOW)).toMatchObject({ label: '2 tasks deleted' });
    expect(trashFiles(again.files)).toHaveLength(2);
    await other.undo(NOW);
    asBefore(again.text);
    expect(trashFiles(again.files)).toEqual([]);
  });

  it('changes no list when one of them can’t be written', async () => {
    for (const full of ['Unicorn.md', 'Infra.md']) {
      const { files, flint, text } = await start();
      files.failing.add(full);
      await expect(flint.toggleTasks(both, NOW)).rejects.toThrow();
      await expect(flint.deleteTasks(both, NOW)).rejects.toThrow();
      files.failing.clear();
      asBefore(text);
      expect(trashFiles(files)).toEqual([]);
      expect(flint.listsView().trash).toBe(0);
    }
  });

  it('loses nothing when a move stops half way', async () => {
    for (const full of ['Unicorn.md', 'Infra.md', 'Home.md']) {
      const { files, flint, text } = await start();
      files.failing.add(full);
      await expect(flint.moveTasks(both, 'hom1', NOW)).rejects.toThrow();
      const all = [...files.texts.values()].join('');
      expect(all).toContain('Renew it');
      expect(all).toContain('Review the pull request');
      files.failing.clear();
      expect(text(full)).toBe({ 'Unicorn.md': LIST, 'Infra.md': INFRA, 'Home.md': HOME }[full]);
    }
  });
});

describe('several lists and notes at once (MOB-19)', () => {
  const start = async (): Promise<
    Awaited<ReturnType<typeof open>> & { readonly shown: () => unknown }
  > => {
    const opened = await open({
      'Trip.md': `${head('trp1', 'note')}Pack\n`,
      'Ideas.md': `${head('ide1', 'note')}One\n`,
      'Zoo.md': head('zoo1'),
      '.flint/sidebar.json': JSON.stringify({
        flint: 1,
        items: [
          { list: 'zoo1' },
          { group: 'g-1', name: 'Work', lists: ['uni1'] },
          { list: 'trp1' },
          { list: 'ide1' },
        ],
      }),
    });
    const shown = (): unknown =>
      opened.flint
        .listsView()
        .items.map((item) =>
          item.kind === 'group'
            ? [item.name, ...item.lists.map(({ name }) => name)]
            : item.list.name,
        );
    return { ...opened, shown };
  };
  const BEFORE = ['Zoo', ['Work', 'Unicorn'], 'Trip', 'Ideas'];

  it('moves them to the end of a group, in the order they have; one undo', async () => {
    const { flint, shown } = await start();
    expect(shown()).toEqual(BEFORE);
    expect(await flint.moveLists(['ide1', 'trp1', 'uni1', INBOX], 'g-1')).toMatchObject({
      label: '2 notes moved to Work',
    });
    expect(shown()).toEqual(['Zoo', ['Work', 'Unicorn', 'Trip', 'Ideas']]);
    expect(await flint.moveLists(['ide1', 'trp1'], 'g-1')).toBeNull();
    expect(await flint.moveLists(['ide1', 'uni1', 'zoo1'], null)).toMatchObject({
      label: '2 lists moved out of the group',
    });
    expect(shown()).toEqual(['Unicorn', 'Ideas', 'Zoo', ['Work', 'Trip']]);
    await flint.undo(NOW);
    expect(shown()).toEqual(['Zoo', ['Work', 'Unicorn', 'Trip', 'Ideas']]);
    expect(await flint.moveLists(['zoo1'], 'gone')).toBeNull();
  });

  it('makes a group for them; undo takes it away too', async () => {
    const { flint, shown } = await start();
    expect(await flint.moveLists(['trp1', 'uni1'], { newGroup: ' Summer ' })).toMatchObject({
      label: '2 lists moved to Summer',
    });
    expect(shown()).toEqual([['Summer', 'Unicorn', 'Trip'], 'Zoo', ['Work'], 'Ideas']);
    await flint.undo(NOW);
    expect(shown()).toEqual(BEFORE);
    await expect(flint.moveLists(['trp1'], { newGroup: 'work' })).rejects.toThrow(NameProblem);
    expect(shown()).toEqual(BEFORE);
  });

  it('deletes them into the Trash and brings all back where they were; Inbox stays', async () => {
    const { files, flint, shown } = await start();
    const before = new Map(files.texts);
    expect(await flint.deleteLists(['trp1', 'ide1', INBOX], NOW)).toMatchObject({
      label: '2 notes deleted',
    });
    expect(shown()).toEqual(['Zoo', ['Work', 'Unicorn']]);
    expect(flint.listsView().trash).toBe(2);
    await flint.undo(NOW);
    expect(shown()).toEqual(BEFORE);
    expect(flint.listsView().trash).toBe(0);
    for (const path of ['Trip.md', 'Ideas.md'])
      expect(files.texts.get(path)).toBe(before.get(path));
    expect(await flint.deleteLists([INBOX], NOW)).toBeNull();
    expect(await flint.deleteLists(['trp1'], NOW)).toMatchObject({ label: 'Deleted Trip' });
  });

  it('duplicates each below its own; undo takes the copies away', async () => {
    const { files, flint, shown } = await start();
    expect(await flint.duplicateLists(['trp1', 'uni1'], NOW)).toMatchObject({
      label: '2 lists duplicated',
    });
    expect(shown()).toEqual([
      'Zoo',
      ['Work', 'Unicorn', 'Unicorn copy'],
      'Trip',
      'Trip copy',
      'Ideas',
    ]);
    await flint.undo(NOW);
    expect(shown()).toEqual(BEFORE);
    files.failing.add('Trip copy.md');
    await expect(flint.duplicateLists(['uni1', 'trp1'], NOW)).rejects.toThrow();
    expect(shown()).toEqual(BEFORE);
  });
});

describe('capture from Today and into a quick note (MOB-14, CAP-12)', () => {
  it('pins what is added on Today, on top, also in another list; undo takes it away', async () => {
    const { flint, text } = await open();
    const before = text('Unicorn.md');
    await flint.capture('Call Alex', INBOX, NOW, [], '', true);
    await flint.capture('Ship it ##unicorn', INBOX, NOW, [], '', true);
    expect(titles(flint.todayView(NOW).pinned).slice(0, 2)).toEqual(['Ship it', 'Call Alex']);
    expect(text('Inbox.md')).toMatch(/Call Alex \[pinned:: true\]/);
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(before);
    expect(titles(flint.todayView(NOW).pinned)[0]).toBe('Call Alex');
  });

  it('goes to the end of today’s latest quick note, as it was typed', async () => {
    const { flint, text } = await open();
    const old = await flint.newQuickNote(later(-24 * 60));
    await flint.saveNote(old.listId, 'Yesterday', later(-24 * 60));
    const first = await flint.captureToNote('One !h @15:00 ##unicorn', null, NOW);
    expect(first).toMatchObject({ label: 'Added to a new quick note', key: null });
    const id = first?.listId ?? '';
    const file = 'Quick note 2026-03-10 1120.md';
    const start = `---\nflint: 1\nid: ${id}\nmode: note\nquick: true\n---\n`;
    expect(text(file)).toBe(`${start}One !h @15:00 ##unicorn\n`);
    const second = await flint.captureToNote('\nTwo\n\nmore\n', null, later(9), [
      'attachments/a.jpg',
    ]);
    expect(second).toMatchObject({ label: 'Added to Quick note, 11:20', listId: id });
    expect(text(file)).toBe(
      `${start}One !h @15:00 ##unicorn\n\nTwo\n\nmore\n\n![](attachments/a.jpg)\n`,
    );
    await flint.undo(later(9));
    expect(text(file)).toBe(`${start}One !h @15:00 ##unicorn\n`);
    expect(await flint.captureToNote(' \n ', null, NOW)).toBeNull();
  });

  it('makes a new one when asked, or when the note is gone; undo removes it', async () => {
    const { flint, files } = await open({ 'Plan.md': `${head('pln1', 'note')}Old` });
    await flint.captureToNote('To the plan', 'pln1', NOW);
    expect(files.texts.get('Plan.md')).toBe(`${head('pln1', 'note')}Old\n\nTo the plan\n`);
    await flint.captureToNote('One', null, NOW);
    await flint.captureToNote('Two', '+', NOW);
    expect(flint.listsView().quick).toHaveLength(2);
    expect(await flint.captureToNote('Three', 'gone', NOW)).toMatchObject({
      label: 'Added to a new quick note',
    });
    expect(flint.listsView().quick).toHaveLength(3);
    await flint.undo(NOW);
    expect(flint.listsView().quick).toHaveLength(2);
  });

  it('keeps a note’s Windows line endings', async () => {
    const { flint, text } = await open({
      'Win.md': head('win1', 'note').replace(/\n/g, '\r\n') + 'Old\r\n',
    });
    await flint.captureToNote('one\ntwo', 'win1', NOW);
    expect(text('Win.md')).toMatch(/Old\r\n\r\none\r\ntwo\r\n$/);
  });
});

describe('what is added, shared and looked for (MOB-03, MOB-09, MOB-11)', () => {
  it('puts files and a shared text into the notes of a capture', async () => {
    const { flint } = await open();
    const done = await flint.capture(
      'Look at this',
      INBOX,
      NOW,
      ['attachments/a.jpg'],
      'https://acme.example/x',
    );
    expect(flint.task(done?.key ?? '', NOW)).toMatchObject({
      title: 'Look at this',
      body: 'https://acme.example/x\n![](attachments/a.jpg)',
      images: 1,
    });
    expect(await flint.capture('', INBOX, NOW, ['attachments/b.jpg'])).not.toBeNull();
  });

  it('adds a shared text to the end of a note, under its time, in the note’s line endings', async () => {
    const { flint, text } = await open({
      'Plan.md': `${head('pln1', 'note')}Old`,
      'Win.md': head('win1', 'note').replace(/\n/g, '\r\n') + 'Old\r\n',
      'New.md': head('new1', 'note'),
    });
    await flint.appendToNote('pln1', 'one\ntwo', NOW);
    expect(text('Plan.md')).toBe(
      `${head('pln1', 'note')}Old\n\n**10 Mar 2026, 11:20**\n\none\ntwo\n`,
    );
    await flint.undo(NOW);
    expect(text('Plan.md')).toBe(`${head('pln1', 'note')}Old`);
    await flint.appendToNote('win1', 'one', NOW);
    expect(text('Win.md')).not.toMatch(/[^\r]\n/);
    await flint.appendToNote('new1', 'one', NOW);
    expect(text('New.md')).toBe(`${head('new1', 'note')}**10 Mar 2026, 11:20**\n\none\n`);
    expect(await flint.appendToNote('uni1', 'one', NOW)).toBeNull();
  });

  it('makes quick notes, drops an empty one, and a name makes it a note (NOTE-08)', async () => {
    const { flint, text } = await open();
    const { listId } = await flint.newQuickNote(NOW);
    const second = await flint.newQuickNote(NOW);
    expect(flint.listsView().quick.map(({ name }) => name)).toEqual([
      'Quick note 2026-03-10 1120 (2)',
      'Quick note 2026-03-10 1120',
    ]);
    await flint.dropEmptyQuick(second.listId);
    await flint.saveNote(listId, 'Something\n', NOW);
    await flint.dropEmptyQuick(listId);
    expect(flint.listsView().quick).toHaveLength(1);
    await flint.renameList(listId, 'Ideas');
    expect(text('Ideas.md')).toBe(`${head(listId, 'note')}Something\n`);
    await flint.undo(NOW);
    expect(flint.listsView().quick).toHaveLength(1);
  });

  it('shows a found line as it reads, or as it is written when only that matches', async () => {
    const { flint } = await open({
      'Plan.md': `${head('pln1', 'note')}- [ ] Ship the **billing page** to [all](https://acme.example/x)\n`,
    });
    const shown = (query: string): string | undefined =>
      flint
        .search(query)
        .notes[0]?.detail.map(({ text }) => text)
        .join('');
    expect(shown('billing')).toBe('Ship the billing page to all');
    expect(shown('acme.example')).toContain('](https://acme.example/x)');
  });

  it('says which line of a note matched, the one with most of the words (MOB-14)', async () => {
    const { flint } = await open({
      'Plan.md': `${head('pln1', 'note')}# Login\n\nAlex asks\nThe login page for Alex\n`,
    });
    const [found] = flint.search('alex login').notes;
    expect(found?.line).toBe(3);
    expect(found?.detail.map(({ text }) => text).join('')).toBe('The login page for Alex');
    expect(flint.search('login').notes[0]?.line).toBe(0);
    expect(flint.search('login').tasks[0]?.line).toBeNull();
  });

  it('finds lists, tasks and notes by every word, with the words marked', async () => {
    const { flint } = await open({
      'Plan.md': `${head('pln1', 'note')}# Q2\n\nThe LOGIN page for Alex\n`,
    });
    const found = flint.search('login');
    expect(found.tasks).toMatchObject([
      { id: 'aa11', title: [{}, { text: 'login', hit: true }, {}] },
    ]);
    expect(found.notes).toMatchObject([
      { id: 'pln1', detail: [{ text: 'The ' }, { text: 'LOGIN', hit: true }, {}] },
    ]);
    expect(flint.search('alex login').tasks).toEqual([]);
    expect(flint.search('bounces').tasks).toMatchObject([{ id: 'aa11' }]);
    expect(flint.search('UNI').lists).toMatchObject([{ id: 'uni1' }]);
    expect(flint.search('  ')).toMatchObject({ lists: [], tasks: [], notes: [] });
  });

  it('cleans up a space’s attachments too, by what that space mentions (D-229)', async () => {
    const space = (file: string): string => `Spaces/Home/${file}`;
    const { files, flint } = await open({
      [space('.flint/space.json')]: '{"flint":1,"id":"s-home1","name":"Home"}',
      [space('Plan.md')]: `${head('pln2', 'note')}![](attachments/tiles.png)\n`,
      [space('attachments/tiles.png')]: 'x',
      [space('attachments/old.png')]: 'x',
      // Named only in your own note: that is another folder's.
      'Mine.md': `${head('min1', 'note')}![](attachments/old.png)\n`,
    });
    expect(await flint.cleanAttachments(NOW, [])).toEqual(['old.png']);
    expect(files.texts.has(space('attachments/tiles.png'))).toBe(true);
  });

  it('deletes only attachments nothing mentions, over a day old (MEDIA-04)', async () => {
    const { files, flint } = await open({
      'attachments/used one.jpg': 'x',
      'attachments/in-trash.jpg': 'x',
      'attachments/draft.jpg': 'x',
      'attachments/orphan.jpg': 'x',
      'Plan.md': `${head('pln1', 'note')}![](attachments/used%20one.jpg)\n`,
      '.flint/trash/2026-03-09-100000-Old.md': `${head('old1', 'note')}![](attachments/in-trash.jpg)\n`,
    });
    expect(await flint.cleanAttachments(new Date(1_000), ['attachments/draft.jpg'])).toEqual([]);
    expect(await flint.cleanAttachments(NOW, ['attachments/draft.jpg'])).toEqual(['orphan.jpg']);
    files.notText.add('.flint/trash/2026-03-09-100000-Old.md');
    files.set('attachments/other.jpg', 'x');
    expect(await flint.cleanAttachments(NOW, [])).toEqual([]);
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
    expect(item).toMatchObject({
      kind: 'task',
      title: 'Check the cookie domain',
      from: 'Unicorn',
      tasks: null,
    });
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
    expect(item).toMatchObject({ kind: 'list', title: 'Unicorn', from: null });
    expect(item?.tasks).toBeGreaterThan(0);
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

  it('turns a task into a note named after it; undo brings the task back (TASK-17)', async () => {
    const { flint, text } = await open();
    const done = await flint.taskToNote('aa11', NOW);
    expect(done).toMatchObject({ label: 'Converted to note Fix the login loop', key: null });
    expect(text('Fix the login loop.md')).toBe(
      head(done?.listId ?? '', 'note') +
        'It bounces back to `/login`.\n\n- [x] Reproduce it\n- [ ] Check the cookie domain\n',
    );
    expect(text('Unicorn.md')).not.toContain('login');
    await flint.undo(NOW);
    expect(text('Unicorn.md')).toBe(UNICORN);
    expect(text('Fix the login loop.md')).toBeUndefined();
  });

  it('names the note as a file can be named, with a number when it is taken (TASK-17)', async () => {
    const { flint, text } = await open({ 'Unicorn what next.md': head('uni2', 'note') });
    const added = await flint.capture('Unicorn: what/next?', INBOX, NOW);
    const done = await flint.taskToNote(added?.key ?? '', NOW);
    expect(text('Unicorn what next 2.md')).toBe(head(done?.listId ?? '', 'note'));
    expect(await flint.taskToNote('nothing', NOW)).toBeNull();
  });

  it('keeps what a sync wrote while a note or a task’s notes were open in the editor (MOB-13)', async () => {
    const { flint, text } = await open({ 'Trip.md': `${head('trp1', 'note')}Sea\nCity\n` });
    let merged = 0;
    const over = (base: string) => ({ base, merged: () => void merged++ });
    await flint.saveNote('trp1', 'Sea\nCity\nLake\n', NOW, over('Sea\nCity\n'));
    expect([text('Trip.md'), merged]).toEqual([`${head('trp1', 'note')}Sea\nCity\nLake\n`, 0]);
    // Another device added a line; the editor still has the text from before it.
    const now = text('Trip.md') ?? '';
    await flint.syncWrite('trp1', now.replace('Sea', 'Mountains\nSea'), 'Trip', now);
    await flint.saveNote('trp1', 'Sea\nCity\nLake\nHut\n', NOW, over('Sea\nCity\nLake\n'));
    expect(text('Trip.md')).toBe(`${head('trp1', 'note')}Mountains\nSea\nCity\nLake\nHut\n`);
    // Both changed one line: both are there.
    const then = text('Trip.md') ?? '';
    await flint.syncWrite('trp1', then.replace('Hut', 'Hut in May'), 'Trip', then);
    const mine = 'Mountains\nSea\nCity\nLake\nHut in June\n';
    await flint.saveNote('trp1', mine, NOW, over('Mountains\nSea\nCity\nLake\nHut\n'));
    expect(text('Trip.md')).toMatch(
      /Hut in June\n> \[!conflict\] Also changed on another device.*\n> Hut in May/,
    );
    expect(merged).toBe(2);

    await flint.setBody('bb11', 'One\nTwo\n', NOW, over(''));
    const list = text('Unicorn.md') ?? '';
    await flint.syncWrite('uni1', list.replace('    One', '    Zero\n    One'), 'Unicorn', list);
    await flint.setBody('bb11', 'One\nTwo\nThree\n', NOW, over('One\nTwo\n'));
    expect(flint.task('bb11', NOW)?.body).toBe('Zero\nOne\nTwo\nThree');
    expect(merged).toBe(3);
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

describe('a note renamed while it is open (MOB-07, D-218)', () => {
  it('is still found by its ID after Undo when it had none before', async () => {
    const { flint, text } = await open({ 'Hand.md': 'Text\n' });
    // What the note's screen does: an ID first, then the name.
    const id = await flint.saveNote('file:Hand', 'Text\n', NOW);
    await flint.renameList(id, 'By the sea');
    expect(flint.list(id, NOW)).toMatchObject({ name: 'By the sea', noteText: 'Text\n' });
    await flint.undo(NOW);
    expect(flint.list(id, NOW)).toMatchObject({ name: 'Hand', noteText: 'Text\n' });
    expect(await flint.saveNote(id, 'Text, longer\n', NOW)).toBe(id);
    expect(text('Hand.md')).toContain('Text, longer');
    expect(text('By the sea.md')).toBeUndefined();
  });
});
