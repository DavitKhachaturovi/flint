import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareFlintFolder } from '../storage/flint-folder.js';
import { SnapshotStore } from '../storage/snapshots.js';
import { Workspace } from './workspace.js';

/** NOTE-11 (D-216): what the workspace says of a locked note, in a throwaway folder. */
const now = new Date(2026, 2, 10, 14, 30);
const SECRET = 'The cake is at five.';
let base: string;
let folder: string;
const opened: Workspace[] = [];

const open = async (): Promise<Workspace> => {
  const workspace = await Workspace.open(folder, join(base, 'ui-state.json'));
  opened.push(workspace);
  return workspace;
};
const note = (id: string, more = ''): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n${more}---\n${SECRET}\n`;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'flint-locked-'));
  folder = join(base, 'Flint');
  await prepareFlintFolder(folder, {});
  await writeFile(join(folder, 'Birthday surprise.md'), note('party'));
  await writeFile(join(folder, 'Quick note 2026-03-10 1405.md'), note('quick', 'quick: true\n'));
  await writeFile(
    join(folder, 'Work.md'),
    '---\nflint: 1\nid: work\nmode: tasks\n---\n- [ ] one [id:: w001]\n',
  );
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((workspace) => workspace.settled()));
  await rm(base, { recursive: true, force: true });
});

describe('locked notes in the workspace', () => {
  it('locks notes and quick notes, never a task list, and keeps it over a restart', async () => {
    const workspace = await open();
    expect(await workspace.lockNote('party', true, now)).toBe('party');
    expect(await workspace.lockNote('work', true, now)).toBeNull();
    expect(await workspace.lockNote('nothing', true, now)).toBeNull();
    expect(['party', 'quick', 'work'].map((id) => workspace.isLocked(id))).toEqual([
      true,
      false,
      false,
    ]);
    const again = await open();
    expect(
      again
        .summaries(now)
        .filter((list) => list.locked)
        .map((list) => list.id),
    ).toEqual(['party']);
    // The note's own file is as it was.
    expect(await readFile(join(folder, 'Birthday surprise.md'), 'utf8')).toBe(note('party'));
  });

  it('a quick note without a title is called by its time, not by its text', async () => {
    const workspace = await open();
    const label = (): string | undefined =>
      workspace.summaries(now).find((list) => list.id === 'quick')?.quick?.label;
    expect(label()).toBe(SECRET);
    await workspace.lockNote('quick', true, now);
    expect(label()).toBe('Quick note · 14:05');
    // And nothing is captured into it.
    expect(workspace.latestQuickNote(now)).toBeNull();
    await workspace.lockNote('quick', false, now);
    expect([label(), workspace.latestQuickNote(now)]).toEqual([SECRET, 'quick']);
  });

  it('its copy is locked; in Trash it stays so, and restored too', async () => {
    const workspace = await open();
    await workspace.lockNote('party', true, now);
    const copy = await workspace.duplicateList('party', now);
    expect(copy.ok && workspace.isLocked(copy.listId)).toBe(true);
    await workspace.deleteList('party', now);
    const [item] = (await workspace.trashView()).deleted;
    const preview = await workspace.trashPreview(item?.id ?? '');
    expect(preview).toMatchObject({ kind: 'note', body: '', locked: true });
    const back = await workspace.restoreFromTrash(item?.id ?? '', now);
    expect(workspace.isLocked(back?.listId ?? '')).toBe(true);
  });

  it('an old snapshot neither opens it nor shows its text, whatever has its name now', async () => {
    const workspace = await open();
    const store = new SnapshotStore(folder, join(base, 'snapshots'));
    const old = (await store.take(now))?.id ?? '';
    await workspace.lockNote('party', true, now);
    const diff = (): Promise<string> =>
      workspace
        .snapshotDiff(store, old, 'Birthday surprise.md')
        .then((each) => JSON.stringify(each));
    expect(await diff()).not.toContain('cake');
    await workspace.renameList('party', 'Party', now);
    expect(await diff()).not.toContain('cake');
    await workspace.newList('Birthday surprise', 'note', now);
    expect(await diff()).not.toContain('cake');
    await workspace.restoreSnapshot(store, old, null, now);
    expect(workspace.isLocked('party')).toBe(true);
    expect((await open()).isLocked('party')).toBe(true);
  });

  it('converted to a task list it isn’t locked; undone, it is again', async () => {
    const workspace = await open();
    await workspace.lockNote('party', true, now);
    await workspace.convertList('party', 'tasks', now);
    expect(workspace.isLocked('party')).toBe(false);
    await workspace.undoLast(now);
    expect(workspace.isLocked('party')).toBe(true);
    // Redo would show its text without asking.
    expect(await workspace.redoLast(now)).toBeNull();
    expect(workspace.isLocked('party')).toBe(true);
  });

  it('while the locks can’t be read, every note is locked and the file stays as it is', async () => {
    const path = join(folder, '.flint', 'locks.json');
    await writeFile(path, '{"locked":');
    const workspace = await open();
    expect(['party', 'quick', 'work'].map((id) => workspace.isLocked(id))).toEqual([
      true,
      true,
      false,
    ]);
    expect(await workspace.lockNote('party', false, now)).toBeNull();
    expect((await workspace.duplicateList('party', now)).ok).toBe(false);
    expect(await readdir(folder)).not.toContain('Birthday surprise copy.md');
    expect(await readFile(path, 'utf8')).toBe('{"locked":');
  });

  it('a file without Flint’s header gets its ID with the lock', async () => {
    await writeFile(join(folder, 'Plain.md'), `${SECRET}\n`);
    const workspace = await open();
    const id = await workspace.lockNote('file:Plain', true, now);
    expect(id).toMatch(/^[a-z0-9]{4,6}$/);
    expect(workspace.isLocked(id ?? '')).toBe(true);
    expect(await readFile(join(folder, 'Plain.md'), 'utf8')).toContain(`id: ${id ?? ''}`);
  });

  it('takes another device’s later change', async () => {
    const workspace = await open();
    const at = (hour: number): string => new Date(2026, 2, 10, hour).toISOString();
    expect(await workspace.adoptLocks({ party: { locked: true, at: at(9) } })).toBe(true);
    expect(workspace.isLocked('party')).toBe(true);
    await workspace.adoptLocks({ party: { locked: false, at: at(8) } });
    expect(workspace.isLocked('party')).toBe(true);
    await workspace.adoptLocks({ party: { locked: false, at: at(10) } });
    expect(workspace.isLocked('party')).toBe(false);
  });
});
