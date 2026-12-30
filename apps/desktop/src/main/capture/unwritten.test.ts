import { chmod, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LateWrite } from '../storage/late-write.js';
import { UnwrittenFile, type UnwrittenEntry } from '../storage/unwritten.js';
import { Workspace } from './workspace.js';

/** D-201: what a list's or note's file couldn't take is never lost, and is written as soon as it can be. */
const now = new Date(2026, 2, 10, 10, 0);
const later = new Date(2026, 2, 10, 11, 0);
const TRIP = '---\nflint: 1\nid: trip\nmode: note\n---\n';
const LIST = '---\nflint: 1\nid: gro1\nmode: tasks\n---\n- [ ] Milk [id:: mi01]\n';
const WORK = '---\nflint: 1\nid: wrk1\nmode: tasks\n---\n- [ ] Report [id:: re01]\n';

let base = '';
let folder = '';
const opened: Workspace[] = [];
const file = (name: string): string => join(folder, `${name}.md`);
const read = (name: string): Promise<string> => readFile(file(name), 'utf8');
// Windows refuses to replace a read-only file, as one held by another program.
const hold = (name: string): Promise<void> => chmod(file(name), 0o444);
const letGo = (name: string): Promise<void> => chmod(file(name), 0o666);

async function open(entries: readonly UnwrittenEntry[] = []): Promise<Workspace> {
  const workspace = await Workspace.open(folder, join(base, 'ui-state.json'));
  opened.push(workspace);
  await workspace.restoreUnwritten(entries, now);
  return workspace;
}

/** As it is kept for the next start: through JSON, as `unwritten.json` has it. */
const kept = (workspace: Workspace): UnwrittenEntry[] =>
  JSON.parse(JSON.stringify(workspace.unwrittenLists())) as UnwrittenEntry[];

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'flint-unwritten-'));
  folder = join(base, 'Flint');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(folder);
  await writeFile(file('Trip'), `${TRIP}Tickets`);
  await writeFile(file('Groceries'), LIST);
  await writeFile(file('Work'), WORK);
});

afterEach(async () => {
  for (const name of await readdir(folder))
    if (name.endsWith('.md')) await chmod(join(folder, name), 0o666);
  for (const workspace of opened.splice(0)) await workspace.settled();
  await rm(base, { recursive: true, force: true });
});

// A write that is refused is tried for about 1.6 s first.
describe('a file that can’t be written (D-201)', { timeout: 20_000 }, () => {
  it(
    'a note: kept, said, and written by itself once the file lets go; one undo step',
    { timeout: 45_000 },
    async () => {
      const workspace = await open();
      const told: number[] = [];
      workspace.onUnwritten((entries) => told.push(entries.length));
      await hold('Trip');
      expect(await workspace.saveNote('trip', 'Tickets for Alex', now, 'Tickets')).toMatchObject({
        ok: true,
      });
      expect(await read('Trip')).toBe(`${TRIP}Tickets`);
      expect(workspace.view('trip', now)?.noteText).toBe('Tickets for Alex');
      expect(workspace.unwrittenLists()).toMatchObject([
        { listId: 'trip', name: 'Trip', reason: 'protected' },
      ]);
      // Typed on meanwhile, and still held.
      await workspace.saveNote('trip', 'Tickets for Alex, hotel', now, 'Tickets for Alex');
      expect(await workspace.retryUnwritten(now)).toBe(false);
      await letGo('Trip');
      // The next try comes after 8 s, and 15 s later if something holds the file just then (seen twice on
      // CI). Told by Flint, not by reading the file meanwhile: a read can be what refuses a try (Windows).
      await vi.waitFor(() => expect(told.at(-1)).toBe(0), { timeout: 30_000, interval: 50 });
      expect(await read('Trip')).toBe(`${TRIP}Tickets for Alex, hotel`);
      expect(workspace.unwrittenLists()).toEqual([]);
      await workspace.undoLast(now);
      expect(await read('Trip')).toBe(`${TRIP}Tickets for Alex`);
    },
  );

  it('of a locked note, the other version is locked too (NOTE-11)', async () => {
    const workspace = await open();
    await workspace.lockNote('trip', true, now);
    let made = '';
    workspace.onOtherVersion((other) => (made = other.listId));
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await letGo('Trip');
    await writeFile(file('Trip'), `${TRIP}Written elsewhere`);
    await workspace.retryUnwritten(now);
    expect(made).not.toBe('');
    expect(workspace.isLocked(made)).toBe(true);
  });

  it('a note another program wrote meanwhile: its version becomes a note of its own, what was typed stays', async () => {
    const workspace = await open();
    const others: string[] = [];
    workspace.onOtherVersion((made) => others.push(`${made.of}: ${made.name}`));
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await letGo('Trip');
    await writeFile(file('Trip'), `${TRIP}Written elsewhere`);
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Trip')).toBe(`${TRIP}Typed here`);
    expect(await read('Trip (other version)')).toMatch(/\nmode: note\n---\nWritten elsewhere$/);
    expect(await read('Trip (other version)')).not.toContain('id: trip');
    expect(others).toEqual(['Trip: Trip (other version)']);
  });

  it('a task list: its changes go on top of what another program wrote', async () => {
    const workspace = await open();
    await hold('Groceries');
    await workspace.change('gro1', { kind: 'priority', key: 'mi01', priority: 'high' }, now);
    await letGo('Groceries');
    await writeFile(file('Groceries'), `${LIST}- [ ] Bread [id:: br01]\n`);
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Groceries')).toBe(
      `${LIST.replace('Milk ', 'Milk [priority:: high] ')}- [ ] Bread [id:: br01]\n`,
    );
  });

  it('kept for the next start: written then, or when the file lets go; never twice', async () => {
    const first = await open();
    await hold('Trip');
    await hold('Groceries');
    await first.saveNote('trip', 'Tickets for Alex', now, 'Tickets');
    await first.change('gro1', { kind: 'priority', key: 'mi01', priority: 'high' }, now);
    const entries = kept(first);
    expect(entries.map((entry) => entry.name)).toEqual(['Trip', 'Groceries']);
    // The next start finds one file still held, the other free.
    await letGo('Groceries');
    const second = await open(entries);
    expect(await read('Groceries')).toContain('Milk [priority:: high] [id:: mi01]');
    expect(second.view('trip', now)?.noteText).toBe('Tickets for Alex');
    expect(kept(second).map((entry) => entry.name)).toEqual(['Trip']);
    await letGo('Trip');
    expect(await second.retryUnwritten(now)).toBe(true);
    expect(await read('Trip')).toBe(`${TRIP}Tickets for Alex`);
    // Kept once more although written (the PC went off in between): nothing changes.
    const third = await open(entries);
    expect(third.unwrittenLists()).toEqual([]);
    expect((await readdir(folder)).filter((name) => name.endsWith('.md')).sort()).toEqual([
      'Groceries.md',
      'Trip.md',
      'Work.md',
    ]);
  });

  it('kept for the next start: the file renamed, deleted or changed meanwhile, another Flint folder', async () => {
    const first = await open();
    for (const name of ['Trip', 'Groceries', 'Work']) await hold(name);
    await first.saveNote('trip', 'Typed here', now, 'Tickets');
    await first.change('gro1', { kind: 'priority', key: 'mi01', priority: 'high' }, now);
    await first.change('wrk1', { kind: 'priority', key: 're01', priority: 'low' }, now);
    const entries = kept(first);
    for (const name of ['Trip', 'Groceries', 'Work']) await letGo(name);
    await rename(file('Groceries'), file('Shopping'));
    await rm(file('Work'));
    await writeFile(file('Trip'), `${TRIP}Written elsewhere`);
    const away = {
      ...(entries[0] as UnwrittenEntry),
      path: join(base, 'Other', 'Trip.md'),
      id: 'x',
    };
    const told: UnwrittenEntry[][] = [];
    const second = await Workspace.open(folder, join(base, 'ui-state.json'));
    opened.push(second);
    second.onUnwritten((all) => told.push([...all]));
    await second.restoreUnwritten([...entries, away], now);
    expect(await read('Shopping')).toContain('Milk [priority:: high] [id:: mi01]');
    expect(await read('Work')).toContain('Report [priority:: low] [id:: re01]');
    expect(await read('Trip')).toBe(`${TRIP}Typed here`);
    expect(await read('Trip (other version)')).toContain('Written elsewhere');
    // The other folder's waits for that folder.
    expect(told.at(-1)).toEqual([away]);
  });

  it('its file gone, or renamed in Explorer, while Flint runs: what was typed is still written', async () => {
    const workspace = await open();
    await hold('Trip');
    await hold('Groceries');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await workspace.change('gro1', { kind: 'priority', key: 'mi01', priority: 'high' }, now);
    await letGo('Trip');
    await letGo('Groceries');
    await rm(file('Trip'));
    await workspace.fileChanged(file('Trip'));
    await rename(file('Groceries'), file('Shopping'));
    await workspace.fileChanged(file('Groceries'));
    await workspace.fileChanged(file('Shopping'));
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Trip')).toBe(`${TRIP}Typed here`);
    expect(await read('Shopping')).toContain('Milk [priority:: high] [id:: mi01]');
    expect(await readdir(folder)).not.toContain('Groceries.md');
  });

  it('not renamed, deleted or moved with text its file hasn’t got', async () => {
    const workspace = await open();
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    for (const outcome of [
      await workspace.deleteList('trip', now),
      await workspace.renameList('trip', 'Journey', now),
    ])
      expect(outcome).toMatchObject({
        ok: false,
        problem: '“Trip” isn’t saved yet. Try again in a moment',
      });
    await letGo('Trip');
    expect(await workspace.renameList('trip', 'Journey', now)).toMatchObject({ ok: true });
    expect(await read('Journey')).toBe(`${TRIP}Typed here`);
  });

  it('a task moved to a list that can’t be written stays where it was; from one that can’t, it is there once', async () => {
    const workspace = await open();
    await hold('Work');
    await expect(
      workspace.change('gro1', { kind: 'moveTo', key: 'mi01', to: { list: 'wrk1' } }, now),
    ).rejects.toThrow();
    await letGo('Work');
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Work')).toBe(WORK);
    expect(await read('Groceries')).toBe(LIST);
    await hold('Groceries');
    await workspace.change('gro1', { kind: 'moveTo', key: 'mi01', to: { list: 'wrk1' } }, now);
    expect(await read('Work')).toContain('Milk');
    await letGo('Groceries');
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Groceries')).not.toContain('Milk');
    expect((await read('Work')).match(/Milk/g)).toHaveLength(1);
  });

  it('letters still on their way as the note is deleted are in Trash, and back with Undo', async () => {
    const workspace = await open();
    await workspace.deleteList('trip', now);
    expect(await workspace.saveNote('trip', 'Tickets for Alex', now, 'Tickets')).toMatchObject({
      ok: true,
    });
    expect(await readdir(folder)).not.toContain('Trip.md');
    await workspace.undoLast(now);
    expect(await read('Trip')).toBe(`${TRIP}Tickets for Alex`);
    // Back in its place, it is saved as ever.
    await workspace.saveNote('trip', 'Tickets for two', now, 'Tickets for Alex');
    expect(await read('Trip')).toBe(`${TRIP}Tickets for two`);
  });

  it('letters on their way to a note whose file is gone bring it back; with nothing typed it stays gone', async () => {
    const workspace = await open();
    await rm(file('Trip'));
    await workspace.fileChanged(file('Trip'));
    expect(await workspace.saveNote('trip', 'Tickets', now, 'Tickets')).toMatchObject({
      ok: false,
    });
    expect(await readdir(folder)).not.toContain('Trip.md');
    expect(await workspace.saveNote('trip', 'Tickets for Alex', now, 'Tickets')).toMatchObject({
      ok: true,
      listId: 'trip',
    });
    expect(await read('Trip')).toBe(`${TRIP}Tickets for Alex`);
  });

  it('the sidebar, Today’s order and the tasks’ dates: written once their files let go', async () => {
    const workspace = await open();
    await workspace.change('gro1', { kind: 'pin', key: 'mi01', pinned: true }, now);
    await workspace.sidebarAction({ kind: 'newGroup', name: 'Home' }, now);
    await workspace.settled();
    const flint = (name: string): string => join(folder, '.flint', name);
    const files = ['sidebar.json', 'today.json', 'meta.json'].map(flint);
    const texts = (): Promise<string[]> => Promise.all(files.map((path) => readFile(path, 'utf8')));
    const before = await texts();
    for (const path of files) await chmod(path, 0o444);
    await workspace.sidebarAction({ kind: 'newGroup', name: 'Garden' }, now);
    await workspace.change('wrk1', { kind: 'pin', key: 're01', pinned: true }, later);
    await workspace.settled();
    for (const path of files) await chmod(path, 0o666);
    expect(await texts()).toEqual(before);
    // As a quit does; while Flint runs they are tried again by themselves.
    await workspace.settled();
    const [sidebar, today, meta] = await texts();
    expect(sidebar).toContain('Garden');
    expect(today).toContain('re01');
    expect(meta).not.toBe(before[2]);
  });

  it('a capture that is saved is never said to have failed (Retry would save it twice)', async () => {
    const workspace = await open();
    await workspace.capture({ text: 'Bread ##Groceries', chooseNewList: false }, now);
    const recent = join(base, 'ui-state.json');
    await chmod(recent, 0o444);
    const saved = workspace.capture({ text: 'Jam ##Work', chooseNewList: false }, now);
    await saved.finally(() => chmod(recent, 0o666)).catch(() => undefined);
    await expect(saved).resolves.toMatchObject({ kind: 'saved' });
    expect((await read('Work')).match(/Jam/g)).toHaveLength(1);
  });

  // ── What the review found ──

  it('1: a list whose tasks have no IDs yet: every change stays, after a restart, a change elsewhere or a refused capture', async () => {
    const plain = '---\nflint: 1\nid: pla1\nmode: tasks\n---\n- [ ] One\n- [ ] Two\n';
    const expected = /- \[ \] One \[priority:: high\].*\n- \[ \] Second \[priority:: low\]/;
    for (const how of ['restart', 'elsewhere', 'capture'] as const) {
      await writeFile(file('Plain'), plain);
      const workspace = await open();
      const key = (title: string): string => {
        const items = (workspace.view('pla1', now)?.items ?? []) as unknown as Record<
          string,
          unknown
        >[];
        const rows = items.map(
          (item) => (item['task'] ?? item) as { title?: string; key?: string },
        );
        return rows.find((row) => row.title === title)?.key ?? '';
      };
      await hold('Plain');
      await workspace.change('pla1', { kind: 'priority', key: key('One'), priority: 'high' }, now);
      await workspace.change('pla1', { kind: 'edit', key: key('Two'), text: 'Second' }, now);
      await workspace.change(
        'pla1',
        { kind: 'priority', key: key('Second'), priority: 'low' },
        now,
      );
      if (how === 'capture')
        await expect(
          workspace.capture({ text: 'Third ##Plain', chooseNewList: false }, now),
        ).rejects.toThrow();
      const entries = kept(workspace);
      await letGo('Plain');
      if (how === 'elsewhere') await writeFile(file('Plain'), `${plain}- [ ] Three\n`);
      if (how === 'restart') await open(entries);
      else expect(await workspace.retryUnwritten(now)).toBe(true);
      expect(await read('Plain')).toMatch(expected);
      expect((await read('Plain')).match(/One|Second|Three/g)).toHaveLength(
        how === 'elsewhere' ? 3 : 2,
      );
      await rm(file('Plain'));
      await workspace.fileChanged(file('Plain'));
    }
  });

  it('3: a space with something unwritten isn’t removed; renamed on disk, it goes along; gone, it is kept in Personal', async () => {
    const workspace = await open();
    const made = await workspace.createSpace('Home');
    if (!made.ok) throw new Error(made.problem);
    const plan = (space: string): string => join(folder, 'Spaces', space, 'Plan.md');
    const PLAN = TRIP.replace('trip', 'plan');
    await writeFile(plan('Home'), `${PLAN}Before`);
    await workspace.fileChanged(plan('Home'));
    await chmod(plan('Home'), 0o444);
    await workspace.saveNote('plan', 'Typed', now, 'Before');
    expect(await workspace.removeSpace(made.space.id, now)).toMatchObject({ ok: false });
    await chmod(plan('Home'), 0o666);
    await rename(join(folder, 'Spaces', 'Home'), join(folder, 'Spaces', 'House'));
    await workspace.fileChanged(join(folder, 'Spaces'));
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await readFile(plan('House'), 'utf8')).toBe(`${PLAN}Typed`);
    expect(await readdir(join(folder, 'Spaces'))).toEqual(['House']);
    // Its folder deleted in Explorer while something waits.
    await chmod(plan('House'), 0o444);
    await workspace.saveNote('plan', 'Typed more', now, 'Typed');
    await chmod(plan('House'), 0o666);
    await rm(join(folder, 'Spaces', 'House'), { recursive: true });
    await workspace.fileChanged(join(folder, 'Spaces'));
    await workspace.retryUnwritten(now);
    expect(await read('Plan')).toContain('Typed more');
    expect(await readdir(join(folder, 'Spaces'))).toEqual([]);
  });

  it('4: a note without Flint’s header, and one made a list, keep what they are while they wait', async () => {
    await writeFile(file('Hand'), 'by hand');
    const workspace = await open();
    await hold('Hand');
    const saved = await workspace.saveNote('file:Hand', 'by hand, more', now, 'by hand');
    if (!saved.ok) throw new Error(saved.problem);
    await hold('Trip');
    await workspace.convertList('trip', 'tasks', now);
    // Any other file changes.
    await writeFile(file('Work'), `${WORK}- [ ] New [id:: ne01]\n`);
    await workspace.fileChanged(file('Work'));
    expect(workspace.view(saved.listId, now)?.noteText).toBe('by hand, more');
    expect(
      await workspace.saveNote(saved.listId, 'by hand, more yet', now, 'by hand, more'),
    ).toMatchObject({ ok: true });
    expect(workspace.view('trip', now)?.mode).toBe('tasks');
    expect(await workspace.saveNote('trip', 'late', now, 'Tickets')).toMatchObject({ ok: false });
    await letGo('Hand');
    await letGo('Trip');
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Hand')).toMatch(/^---\n[\s\S]*mode: note\n---\nby hand, more yet$/);
    expect(await read('Trip')).toContain('mode: tasks');
  });

  it('5: a note made a task list while another program writes it: that text is kept, too', async () => {
    const workspace = await open();
    await hold('Trip');
    await workspace.convertList('trip', 'tasks', now);
    await letGo('Trip');
    await writeFile(file('Trip'), `${TRIP}Tickets\nand a line from elsewhere`);
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Trip')).toContain('mode: tasks');
    expect(await read('Trip (other version)')).toContain('and a line from elsewhere');
  });

  it('6: the next start never puts changes into another list of that name, nor drops them for a newer format', async () => {
    const first = await open();
    await hold('Trip');
    await hold('Groceries');
    await hold('Work');
    await first.saveNote('trip', 'Typed here', now, 'Tickets');
    await first.change('gro1', { kind: 'priority', key: 'mi01', priority: 'high' }, now);
    await first.saveNote('trip', 'Typed here, more', now, 'Typed here');
    await first.change('wrk1', { kind: 'edit', key: 're01', text: 'Report for Alex' }, now);
    const entries = kept(first);
    for (const name of ['Trip', 'Groceries', 'Work']) await letGo(name);
    await writeFile(file('Trip'), `${TRIP.replace('trip', 'othr')}Another note`);
    await writeFile(file('Groceries'), LIST.replace('gro1', 'gro2').replace('mi01', 'mi02'));
    await writeFile(file('Work'), WORK.replace('flint: 1', 'flint: 99'));
    const second = await open(entries);
    expect(await read('Trip')).toBe(`${TRIP.replace('trip', 'othr')}Another note`);
    expect(await read('Groceries')).toBe(LIST.replace('gro1', 'gro2').replace('mi01', 'mi02'));
    expect(await read('Work')).toBe(WORK.replace('flint: 1', 'flint: 99'));
    const texts = await Promise.all(
      (await readdir(folder))
        .filter((name) => name.endsWith('.md'))
        .map((name) => readFile(join(folder, name), 'utf8')),
    );
    for (const text of ['Typed here, more', 'Milk [priority:: high]', 'Report for Alex'])
      expect(texts.filter((each) => each.includes(text))).toHaveLength(1);
    expect(second.unwrittenLists()).toEqual([]);
  });

  it('7: what is kept for the next start is taken away once written, also when that fails at first', async () => {
    const path = join(base, 'unwritten.json');
    // (Tried again every 50 ms here.)
    const store = new UnwrittenFile(path, () => undefined, 50);
    const workspace = await open();
    workspace.onUnwritten((entries) => store.set(entries));
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await store.settled();
    expect(await store.load()).toHaveLength(1);
    await chmod(path, 0o444);
    // Windows deletes no file another program has open; a folder in its place stands for that.
    await chmod(path, 0o666);
    const { mkdir } = await import('node:fs/promises');
    await rm(path);
    await mkdir(join(path, 'held'), { recursive: true });
    await letGo('Trip');
    await workspace.retryUnwritten(now);
    await store.settled();
    expect(store.safe).toBe(false);
    await rm(path, { recursive: true });
    await writeFile(path, '[]');
    await vi.waitFor(() => expect(store.safe).toBe(true), { timeout: 3000 });
    await expect(readFile(path, 'utf8')).rejects.toThrow();
  });

  it('8: undoing a rename or a delete waits for what its file hasn’t got, and can be tried again', async () => {
    const workspace = await open();
    await workspace.renameList('trip', 'Journey', now);
    await workspace.saveNote('trip', 'A', now, 'Tickets');
    await hold('Journey');
    await workspace.undoLast(now);
    expect(workspace.view('trip', now)?.noteText).toBe('Tickets');
    // The rename's undo: not while the file lacks the text.
    await workspace.undoLast(now);
    expect(await readdir(folder)).toContain('Journey.md');
    expect(workspace.view('trip', now)?.noteText).toBe('Tickets');
    await letGo('Journey');
    await workspace.undoLast(now);
    expect(await read('Trip')).toBe(`${TRIP}Tickets`);
    expect(await readdir(folder)).not.toContain('Journey.md');
  });

  it('9: no other version for line endings, a BOM, a header line or the very text typed; none is an agent’s', async () => {
    const crlf = (text: string): string => text.replace(/\n/g, '\r\n');
    for (const elsewhere of [
      crlf(`${TRIP}Tickets`),
      `\uFEFF${TRIP}Tickets`,
      `${TRIP.replace('mode: note', 'mode: note\ncolour: blue')}Tickets`,
      crlf(`${TRIP}Typed here`),
    ]) {
      await writeFile(file('Trip'), `${TRIP}Tickets`);
      const workspace = await open();
      await hold('Trip');
      await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
      await letGo('Trip');
      await writeFile(file('Trip'), elsewhere);
      expect(await workspace.retryUnwritten(now)).toBe(true);
      expect(await read('Trip')).toContain('Typed here');
      expect(await readdir(folder)).not.toContain('Trip (other version).md');
    }
  });

  it('10: a file emptied for good is written after a while; one just emptied isn’t', async () => {
    const workspace = await open();
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await letGo('Trip');
    await writeFile(file('Trip'), '');
    expect(await workspace.retryUnwritten(now)).toBe(false);
    expect(await read('Trip')).toBe('');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      expect(await workspace.retryUnwritten(now)).toBe(true);
    } finally {
      clock.mockRestore();
    }
    expect(await read('Trip')).toBe(`${TRIP}Typed here`);
  });

  it('11: two writes of a file at once: the later text is the one that stays', async () => {
    let text = 'old';
    const disk: string[] = [];
    const slow = [30, 0];
    const late = new LateWrite(async () => {
      const now = text;
      await new Promise((resolve) => setTimeout(resolve, slow.shift() ?? 0));
      disk.push(now);
    });
    const first = late.now();
    text = 'new';
    await Promise.all([first, late.now()]);
    expect(disk.at(-1)).toBe('new');
  });

  it('12: a list made and undone while its file is held doesn’t come back; a failed write leaves no temporary file', async () => {
    await writeFile(file('Inbox'), LIST.replace('gro1', 'inbox').replace('mi01', 'in01'));
    const workspace = await open();
    const outcome = await workspace.capture({ text: 'Task ##Fresh', chooseNewList: true }, now);
    if (outcome.kind !== 'saved' || !outcome.createdList) throw new Error('no list was made');
    await hold('Fresh');
    await workspace.undoCreatedList(outcome.createdList, now);
    await letGo('Fresh').catch(() => undefined);
    await workspace.retryUnwritten(now);
    expect(await readdir(folder)).not.toContain('Fresh.md');
    expect(await readdir(join(folder, '.flint', 'tmp')).catch(() => [])).toEqual([]);
  });

  /** The rows of a list, by title. */
  const keyOf = (workspace: Workspace, list: string, title: string): string => {
    const items = (workspace.view(list, now)?.items ?? []) as unknown as Record<string, unknown>[];
    const rows = items.map((item) => (item['task'] ?? item) as { title?: string; key?: string });
    return rows.find((row) => row.title === title)?.key ?? '';
  };

  it('B: tasks that got their IDs with the write: undone, pinned and edited by their old keys, too', async () => {
    const plain = '---\nflint: 1\nid: pla1\nmode: tasks\n---\n- [ ] One\n- [ ] Two\n';
    for (const held of [false, true]) {
      await writeFile(file('Plain'), plain);
      const workspace = await open();
      const [one, two] = ['One', 'Two'].map((title) => keyOf(workspace, 'pla1', title));
      if (held) await hold('Plain');
      await workspace.change('pla1', { kind: 'pin', key: one ?? '', pinned: true }, now);
      await workspace.change('pla1', { kind: 'priority', key: two ?? '', priority: 'high' }, now);
      if (held) await letGo('Plain');
      expect(await workspace.retryUnwritten(now)).toBe(true);
      // An editor still open under the old key.
      expect(
        await workspace.change('pla1', { kind: 'body', key: two ?? '', body: 'Late letters' }, now),
      ).not.toBeNull();
      expect(await read('Plain')).toMatch(/Two \[priority:: high\].*\n +Late letters/);
      await workspace.settled();
      const today = await readFile(join(folder, '.flint', 'today.json'), 'utf8');
      expect(today).not.toContain('~');
      expect(today).toContain(keyOf(workspace, 'pla1', 'One'));
      for (let step = 0; step < 3; step++) expect(await workspace.undoLast(now)).not.toBeNull();
      expect((await read('Plain')).replace(/ \[id:: \w+\]/g, '')).toBe(plain);
      await rm(file('Plain'));
      await workspace.fileChanged(file('Plain'));
    }
  });

  it('C: a list a newer Flint wrote meanwhile: what waited is in a list of its own', async () => {
    const workspace = await open();
    const said: string[] = [];
    workspace.onOtherVersion((made) =>
      said.push(`${made.of}: ${made.name} ${made.typed === true}`),
    );
    await hold('Groceries');
    await workspace.change('gro1', { kind: 'edit', key: 'mi01', text: 'Oat milk' }, now);
    await letGo('Groceries');
    const newer = LIST.replace('flint: 1', 'flint: 99');
    await writeFile(file('Groceries'), newer);
    await workspace.fileChanged(file('Groceries'));
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect(await read('Groceries')).toBe(newer);
    expect(await read('Groceries (unsaved text)')).toContain('Oat milk');
    expect(await read('Groceries (unsaved text)')).toContain('flint: 1\n');
    expect(said).toEqual(['Groceries: Groceries (unsaved text) true']);
  });

  it('D: another version kept during an agent’s change isn’t the agent’s: undoing that leaves it', async () => {
    const workspace = await open();
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    await letGo('Trip');
    await writeFile(file('Trip'), `${TRIP}Written elsewhere`);
    const run = await workspace.agentRun('Claude', () =>
      workspace.saveNote('trip', 'Typed here, and by Claude', now, 'Typed here'),
    );
    expect(await read('Trip (other version)')).toContain('Written elsewhere');
    await workspace.undoAgentSteps(run.steps, 'Edited note', now);
    expect(await read('Trip')).toBe(`${TRIP}Typed here`);
    expect(await read('Trip (other version)')).toContain('Written elsewhere');
  });

  it('E: another program writing again and again while the note waits: one other version, the latest', async () => {
    const workspace = await open();
    await hold('Trip');
    await workspace.saveNote('trip', 'Typed here', now, 'Tickets');
    for (const text of ['First', 'Second', 'Third']) {
      await letGo('Trip');
      await writeFile(file('Trip'), `${TRIP}${text}`);
      await hold('Trip');
      expect(await workspace.retryUnwritten(now)).toBe(false);
    }
    await letGo('Trip');
    expect(await workspace.retryUnwritten(now)).toBe(true);
    expect((await readdir(folder)).filter((name) => name.includes('other version'))).toEqual([
      'Trip (other version).md',
    ]);
    expect(await read('Trip (other version)')).toMatch(/\nThird$/);
  });

  it('F: what waits for another Flint folder is in what is kept, always', async () => {
    const away: UnwrittenEntry = {
      path: join(base, 'Other', 'Trip.md'),
      id: 'x',
      name: 'Trip',
      mode: 'note',
      base: null,
      result: 'x',
      ops: [],
      since: 1,
      reason: 'held',
    };
    const workspace = await open([away]);
    expect(workspace.unwrittenLists()).toEqual([]);
    expect(workspace.unwrittenAll()).toEqual([away]);
  });

  it('unwritten.json: the latest only, gone when all is written, broken read as nothing', async () => {
    const path = join(base, 'unwritten.json');
    const store = new UnwrittenFile(path);
    const entry = (name: string): UnwrittenEntry => ({
      path: file(name),
      id: null,
      name,
      mode: 'note',
      base: null,
      result: name,
      ops: [],
      since: 1,
      reason: 'full',
    });
    store.set([entry('A')]);
    store.set([entry('A'), entry('B')]);
    expect(store.safe).toBe(false);
    await store.settled();
    expect(store.safe).toBe(true);
    expect((await new UnwrittenFile(path).load()).map((each) => each.name)).toEqual(['A', 'B']);
    store.set([]);
    await store.settled();
    expect(await store.load()).toEqual([]);
    await expect(readFile(path, 'utf8')).rejects.toThrow();
    await writeFile(path, '[{"path": 3}, 1');
    expect(await store.load()).toEqual([]);
  });
});
