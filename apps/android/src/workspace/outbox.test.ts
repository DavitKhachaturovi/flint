import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { applyOutbox, type Outbox, type OutboxEntry } from './outbox';
import { ROWS, widgetSnapshot } from './widget-view';
import { Workspace } from './workspace';

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const AT = NOW.getTime();
const INBOX = `---
flint: 1
id: inbox
mode: tasks
---
- [ ] Review the plan [reminder:: 2026-03-10T15:00] [priority:: high] [id:: aa11]
- [ ] Call Alex [reminder:: 2026-03-11T09:00] [pinned:: true] [id:: bb22]
- [ ] Written by hand
`;
const GROCERIES = `---
flint: 1
id: gro1
mode: tasks
---
- [ ] Coffee [id:: cc33]
- [x] Tea [completion:: 2026-03-09T10:00] [id:: dd44]
`;
const SECRET = `---
flint: 1
id: sec1
mode: note
---
The door code is 1234
`;

type Entry = OutboxEntry extends infer Each
  ? Each extends OutboxEntry
    ? Omit<Each, 'at' | 'begun'>
    : never
  : never;

/** Android's queue, in memory. */
class Queue implements Outbox {
  entries: OutboxEntry[];
  constructor(...entries: Entry[]) {
    this.entries = entries.map((entry) => ({ ...entry, at: AT, begun: null }));
  }
  waiting = (): readonly OutboxEntry[] => [...this.entries];
  begin(entry: string, id: string): boolean {
    this.entries = this.entries.map((each) =>
      each.entry === entry ? { ...each, begun: id } : each,
    );
    return this.entries.some((each) => each.entry === entry);
  }
  finish(entry: string): void {
    this.entries = this.entries.filter((each) => each.entry !== entry);
  }
}

const task = (entry: string, text: string, list = '', pinned = false): Entry => ({
  kind: 'task',
  entry,
  text,
  list,
  pinned,
});
const files = (): MemoryFiles => new MemoryFiles({ 'Inbox.md': INBOX, 'Groceries.md': GROCERIES });
const count = (text: string | undefined, part: string): number =>
  (text ?? '').split(part).length - 1;

describe('What was done on the home screen is applied by Flint (MOB-22, MOB-23)', () => {
  it('ticks a task, once the widgets show it', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue({ kind: 'done', entry: '1', key: 'cc33', done: true });
    let waiting = 0;
    expect(await applyOutbox(flint, queue, () => (waiting = queue.entries.length))).toBe(0);
    expect(disk.texts.get('Groceries.md')).toMatch(/- \[x\] Coffee .*completion:: 2026-03-10/);
    expect(waiting).toBe(1);
    expect(queue.entries).toEqual([]);
  });

  it('leaves a tick alone that was taken back in the same moment', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue({ kind: 'done', entry: '1', key: 'cc33', done: true });
    const { waiting } = queue;
    queue.waiting = () => {
      const all = waiting();
      queue.finish('1');
      return all;
    };
    await applyOutbox(flint, queue);
    expect(disk.texts.get('Groceries.md')).toContain('- [ ] Coffee');
  });

  it('leaves a task that is done or gone meanwhile as it is', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const before = disk.texts.get('Groceries.md');
    const queue = new Queue(
      { kind: 'done', entry: '1', key: 'dd44', done: true },
      { kind: 'done', entry: '2', key: 'none', done: true },
    );
    expect(await applyOutbox(flint, queue)).toBe(0);
    expect(disk.texts.get('Groceries.md')).toBe(before);
    expect(queue.entries).toEqual([]);
  });

  it('writes a task with its shorthand, by the time it was written', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue(
      task('1', 'Call the bank @15:00 !h'),
      task('2', 'Lemons', 'gro1'),
      task('3', 'Water the plants', '', true),
      task('4', 'Its list is gone', 'none'),
    );
    await applyOutbox(flint, queue);
    const inbox = disk.texts.get('Inbox.md');
    expect(inbox).toMatch(/Call the bank .*priority:: high/);
    expect(inbox).toContain('2026-03-10T15:00');
    expect(inbox).toMatch(/Water the plants .*pinned::/);
    expect(inbox).toContain('Its list is gone');
    expect(disk.texts.get('Groceries.md')).toContain('Lemons');
  });

  it('adds a note to today’s latest quick note, or to a new one', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    await applyOutbox(flint, new Queue({ kind: 'note', entry: '1', text: 'First !h' }));
    await applyOutbox(flint, new Queue({ kind: 'note', entry: '2', text: 'Second' }));
    const notes = [...disk.texts].filter(([name]) => name.startsWith('Quick note'));
    expect(notes).toHaveLength(1);
    expect(notes[0]?.[1]).toMatch(/First !h\n\nSecond\n$/);
  });

  it('writes nothing twice when Flint was stopped after saving', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue(task('1', 'Buy a lamp'), {
      kind: 'note',
      entry: '2',
      text: 'A thought',
    });
    // Stopped before the queue knew: the entries stay, begun.
    queue.finish = () => undefined;
    await applyOutbox(flint, queue);
    expect(queue.entries.every(({ begun }) => begun !== null)).toBe(true);
    const again = await Workspace.open(disk, NOW);
    await applyOutbox(again, queue);
    expect(count(disk.texts.get('Inbox.md'), 'Buy a lamp')).toBe(1);
    const note = [...disk.texts].find(([name]) => name.startsWith('Quick note'))?.[1];
    expect(count(note, 'A thought')).toBe(1);
  });

  it('writes nothing twice when it is asked for twice at once', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue(task('1', 'Buy a lamp'));
    await Promise.all([applyOutbox(flint, queue), applyOutbox(flint, queue)]);
    expect(count(disk.texts.get('Inbox.md'), 'Buy a lamp')).toBe(1);
  });

  it('knows a note it saved from one that only ends the same', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    await applyOutbox(flint, new Queue({ kind: 'note', entry: '1', text: 'Buy milk' }));
    const name = [...disk.texts.keys()].find((each) => each.startsWith('Quick note')) ?? '';
    disk.failing.add(name);
    const queue = new Queue({ kind: 'note', entry: '2', text: 'milk' });
    expect(await applyOutbox(flint, queue)).toBe(1);
    disk.failing.clear();
    expect(await applyOutbox(flint, queue)).toBe(0);
    expect(disk.texts.get(name)).toMatch(/Buy milk\n\nmilk\n$/);
  });

  it('writes a note once, though something was added after it', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    await applyOutbox(flint, new Queue({ kind: 'note', entry: '1', text: 'First' }));
    const queue = new Queue({ kind: 'note', entry: '2', text: 'Second' });
    queue.finish = () => undefined;
    await applyOutbox(flint, queue);
    await flint.captureToNote('Third', null, NOW);
    await applyOutbox(flint, queue);
    const note = [...disk.texts].find(([name]) => name.startsWith('Quick note'))?.[1];
    expect(count(note, 'Second')).toBe(1);
  });

  it('leaves a young tick for later, with no screen', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    const queue = new Queue(
      { kind: 'done', entry: '1', key: 'cc33', done: true },
      task('2', 'Buy a lamp'),
    );
    queue.entries = queue.entries.map((each) => ({ ...each, at: Date.now() - 1_000 }));
    expect(await applyOutbox(flint, queue, undefined, 4_500)).toBe(0);
    expect(queue.entries.map(({ entry }) => entry)).toEqual(['1']);
    expect(disk.texts.get('Inbox.md')).toContain('Buy a lamp');
  });

  it('saves a tick once, though the widgets couldn’t be drawn', async () => {
    const flint = await Workspace.open(files(), NOW);
    const queue = new Queue({ kind: 'done', entry: '1', key: 'cc33', done: true });
    const broken = (): never => {
      throw new Error('full');
    };
    expect(await applyOutbox(flint, queue, broken)).toBe(0);
    expect(queue.entries).toEqual([]);
  });

  it('keeps a text as it was typed when it would be lost otherwise', async () => {
    const disk = files();
    disk.set('Newer.md', '---\nflint: 99\nid: new1\nmode: tasks\n---\n- [ ] Old [id:: ee55]\n');
    const flint = await Workspace.open(disk, NOW);
    expect(flint.list('new1', NOW)?.readOnly).not.toBeNull();
    const queue = new Queue(task('1', '@15:00'), task('2', 'Buy milk ##Newer'), task('3', '!h'));
    expect(await applyOutbox(flint, queue)).toBe(0);
    const inbox = disk.texts.get('Inbox.md') ?? '';
    for (const text of ['@15:00', 'Buy milk ##Newer', '!h']) expect(count(inbox, text)).toBe(1);
  });

  it('keeps what can’t be saved, and saves the rest', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    disk.failing.add('Groceries.md');
    const queue = new Queue(task('1', 'Lemons', 'gro1'), task('2', 'Buy a lamp'));
    expect(await applyOutbox(flint, queue)).toBe(1);
    expect(queue.entries.map(({ entry }) => entry)).toEqual(['1']);
    expect(disk.texts.get('Inbox.md')).toContain('Buy a lamp');
    disk.failing.clear();
    expect(await applyOutbox(flint, queue)).toBe(0);
    expect(count(disk.texts.get('Groceries.md'), 'Lemons')).toBe(1);
  });
});

describe('What the widgets show (MOB-22)', () => {
  it('has Today, the chosen list, and two days of reminders', async () => {
    const flint = await Workspace.open(files(), NOW);
    const shown = widgetSnapshot(flint, ['gro1', 'none'], NOW);
    expect(shown.today.rows.map(({ title }) => title)).toEqual(['Call Alex']);
    expect(shown.lists).toEqual({ gro1: [expect.objectContaining({ key: 'cc33', list: '' })] });
    const titles = Object.entries(shown.days).map(([day, rows]) => [day, rows.map((r) => r.title)]);
    expect(titles).toEqual([
      ['2026-03-10', ['Review the plan']],
      ['2026-03-11', ['Call Alex']],
    ]);
    expect(shown.choices.map(({ name, open }) => [name, open])).toEqual([
      ['Inbox', 3],
      ['Groceries', 1],
    ]);
  });

  it('knows whether an empty Today is done, or has nothing pinned', async () => {
    const flint = await Workspace.open(files(), NOW);
    await flint.setDone('bb22', true, NOW);
    expect(widgetSnapshot(flint, [], NOW).today).toEqual({ open: 0, done: 1, rows: [] });
    const tomorrow = new Date(2026, 2, 11, 8);
    expect(widgetSnapshot(flint, [], tomorrow).today).toEqual({ open: 0, done: 0, rows: [] });
  });

  it('shows a task without an ID, but it can’t be ticked there', async () => {
    const flint = await Workspace.open(files(), NOW);
    const rows = widgetSnapshot(flint, ['inbox'], NOW).lists['inbox'];
    const written = rows?.find(({ title }) => title === 'Written by hand');
    // (Flint may have given it one as it opened the list.)
    expect(written).toBeDefined();
    expect(written?.key.startsWith('~')).toBe(false);
  });

  it('never has a note’s text, locked or not (D-216)', async () => {
    const disk = files();
    disk.set('Secret.md', SECRET);
    const flint = await Workspace.open(disk, NOW);
    await flint.lockNote('sec1', true, NOW);
    const text = JSON.stringify(widgetSnapshot(flint, ['sec1'], NOW));
    expect(text).not.toContain('door code');
    expect(text).not.toContain('Secret');
  });

  it('has no task’s text when it is hidden (REM-10)', async () => {
    const flint = await Workspace.open(files(), NOW);
    const text = JSON.stringify(widgetSnapshot(flint, ['gro1'], NOW, true));
    for (const title of ['Review the plan', 'Call Alex', 'Coffee'])
      expect(text).not.toContain(title);
    expect(widgetSnapshot(flint, ['gro1'], NOW, true).today.open).toBe(1);
  });

  it('sends Android no more rows than it takes in one message', async () => {
    const disk = files();
    const many = Array.from(
      { length: 200 },
      (_, i) => `- [ ] ${'Long '.repeat(80)}[id:: q${i}x]\n`,
    );
    disk.set('Many.md', `---\nflint: 1\nid: man1\nmode: tasks\n---\n${many.join('')}`);
    const flint = await Workspace.open(disk, NOW);
    const shown = widgetSnapshot(flint, ['man1'], NOW);
    expect(shown.lists['man1']).toHaveLength(ROWS);
    expect(JSON.stringify(shown).length).toBeLessThan(20_000);
  });
});
