import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { applyOutbox, type OutboxEntry } from './outbox';
import { readQuick, type QuickAsk } from './quick-read';
import { widgetSnapshot } from './widget-view';
import { Workspace } from './workspace';

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const list = (id: string, task = ''): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${task}`;
const SPACE = JSON.stringify({ flint: 1, id: 's-home1', name: 'Home' });
const files = (): MemoryFiles =>
  new MemoryFiles({
    'Inbox.md': list('inbox'),
    'Groceries.md': list('gro1'),
    'Trip ideas.md': list('tri1'),
    'Spaces/Home/Groceries.md': list('gro2'),
    'Spaces/Home/.flint/space.json': SPACE,
  });
const ask = (text: string, more: Partial<QuickAsk> = {}): QuickAsk => ({
  text,
  note: false,
  picked: '',
  locked: false,
  ...more,
});

describe('The small window says what Flint will make of the text (MOB-23)', () => {
  it('reads priority, list and reminder as the app does', async () => {
    const flint = await Workspace.open(files(), NOW);
    const text = 'Lemons !h ##groceries @15:00';
    expect(readQuick(flint, ask(text), NOW)).toEqual({
      text,
      priority: 'high',
      reminder: 'Today 15:00',
      list: { name: 'Groceries', letter: '', space: '', kind: 'there' },
      tokens: [
        { kind: 'priority', start: 7, end: 9 },
        { kind: 'list', start: 10, end: 21 },
        { kind: 'reminder', start: 22, end: 28 },
      ],
    });
  });

  it('says that a list will be new, and nothing of plain text', async () => {
    const flint = await Workspace.open(files(), NOW);
    expect(readQuick(flint, ask('White ##paint'), NOW).list).toMatchObject({ kind: 'new' });
    expect(readQuick(flint, ask('Call now! a@b.c'), NOW)).toMatchObject({
      priority: null,
      reminder: '',
      list: null,
      tokens: [],
    });
    expect(readQuick(flint, ask('One !h', { note: true }), NOW).priority).toBeNull();
  });

  it('never says on a locked phone whether there is such a list', async () => {
    const flint = await Workspace.open(files(), NOW);
    for (const name of ['groceries', 'gro', 'nothing'])
      expect(readQuick(flint, ask(`x ##${name} !l`, { locked: true }), NOW)).toMatchObject({
        list: { name, letter: '', space: '', kind: 'typed' },
        priority: 'low',
      });
  });

  it('means the list that was picked, of two with one name, also when it is saved', async () => {
    const disk = files();
    const flint = await Workspace.open(disk, NOW);
    expect(flint.spaces()).toHaveLength(2);
    const picked = ask('Eggs ##groceries', { picked: 'gro2' });
    expect(readQuick(flint, picked, NOW).list).toMatchObject({ space: 'Home', letter: 'H' });
    const entry = (name: string, chosen?: string): OutboxEntry => ({
      kind: 'task',
      entry: name,
      at: NOW.getTime(),
      begun: null,
      text: `${name} ##groceries`,
      list: '',
      pinned: false,
      ...(chosen !== undefined && { picked: chosen }),
    });
    const waiting = [entry('Eggs', 'gro2'), entry('Tea', ''), entry('Old')];
    await applyOutbox(flint, {
      waiting: () => waiting,
      begin: () => true,
      finish: () => undefined,
    });
    expect(disk.texts.get('Spaces/Home/Groceries.md')).toContain('Eggs');
    expect(disk.texts.get('Groceries.md')).toMatch(/Tea[^]*Old|Old[^]*Tea/);
  });

  it('gives the menu each list’s name as it is typed', async () => {
    const flint = await Workspace.open(files(), NOW);
    const { choices } = widgetSnapshot(flint, [], NOW);
    expect(choices.map(({ name, token, letter }) => [name, token, letter])).toEqual([
      ['Inbox', 'Inbox', ''],
      ['Groceries', 'Groceries', ''],
      ['Trip ideas', 'Trip-ideas', ''],
      ['Groceries', 'Groceries', 'H'],
    ]);
  });
});
