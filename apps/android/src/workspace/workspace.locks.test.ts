import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { INBOX, Workspace } from './workspace';

/** NOTE-11, MOB-21 (D-216): what the phone's workspace says of a locked note. */
const NOW = new Date(2026, 2, 10, 14, 30, 5);
const SECRET = 'The cake is at five.';
const head = (id: string, mode = 'note', more = ''): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n${more}---\n`;
const PARTY = `${head('party')}${SECRET}\n`;

async function open(more: Record<string, string> = {}, files?: MemoryFiles) {
  const on =
    files ??
    new MemoryFiles({
      'Inbox.md': head('inbox', 'tasks'),
      'Birthday surprise.md': PARTY,
      'Quick note 2026-03-10 1405.md': `${head('quick', 'note', 'quick: true\n')}${SECRET}\n`,
      ...more,
    });
  return { files: on, flint: await Workspace.open(on, NOW) };
}
/** Everything the screens can ask for, as one text. */
const shown = (flint: Workspace): string =>
  JSON.stringify([
    flint.list('party', NOW),
    flint.noteStart('party'),
    flint.search('cake', NOW),
    flint.listsView(),
    flint.summaries(),
  ]);

describe('locked notes on the phone', () => {
  it('nothing gives a locked note’s text, only its name; open, only its own page does', async () => {
    const { flint, files } = await open({ 'Quick note 2026-03-10 1405.md': head('quick') });
    expect(shown(flint)).toContain('cake');
    expect((await flint.lockNote('party', true, NOW))?.label).toBe('Locked');
    expect(shown(flint)).not.toContain('cake');
    expect(flint.list('party', NOW)).toMatchObject({ noteText: null, locked: 'closed' });
    expect(flint.search('birthday', NOW).lists).toHaveLength(1);
    flint.openLocked('party');
    expect(flint.list('party', NOW)).toMatchObject({ noteText: `${SECRET}\n`, locked: 'open' });
    expect(flint.noteStart('party').text).toBe('');
    expect(flint.search('cake', NOW).notes).toEqual([]);
    flint.closeLocked();
    expect(shown(flint)).not.toContain('cake');
    expect(files.texts.get('Birthday surprise.md')).toBe(PARTY);
  });

  it('is locked after a restart; Undo takes it back', async () => {
    const { flint, files } = await open();
    await flint.lockNote('party', true, NOW);
    const again = (await open({}, files)).flint;
    expect(again.isLocked('party')).toBe(true);
    await flint.undo(NOW);
    expect(flint.isLocked('party')).toBe(false);
    expect((await open({}, files)).flint.isLocked('party')).toBe(false);
  });

  it('what was typed last is saved, also once it is closed', async () => {
    const { flint, files } = await open();
    await flint.lockNote('party', true, NOW);
    flint.openLocked('party');
    flint.closeLocked();
    await flint.saveNote('party', 'Eight guests\n', NOW);
    expect(files.texts.get('Birthday surprise.md')).toBe(`${head('party')}Eight guests\n`);
  });

  it('nothing is captured or shared into one', async () => {
    const { flint, files } = await open();
    expect(flint.latestQuickNote(NOW)).toBe('quick');
    await flint.lockNote('quick', true, NOW);
    expect(flint.latestQuickNote(NOW)).toBeNull();
    const before = files.texts.get('Quick note 2026-03-10 1405.md');
    await flint.captureToNote('more', 'quick', NOW);
    await flint.appendToNote('quick', 'more', NOW);
    expect(files.texts.get('Quick note 2026-03-10 1405.md')).toBe(before);
    expect([...files.texts.values()].filter((text) => text.includes('more'))).toHaveLength(1);
  });

  it('its copy is locked, alone and among several; a task list never is', async () => {
    const { flint } = await open();
    await flint.lockNote('party', true, NOW);
    const one = await flint.duplicateList('party', NOW);
    expect(flint.isLocked(one.listId)).toBe(true);
    await flint.duplicateLists(['party'], NOW);
    const copies = flint.summaries().filter(({ name }) => name.includes('copy'));
    expect(copies.map(({ name, locked = false }) => [name, locked])).toEqual(
      expect.arrayContaining([
        ['Birthday surprise copy', true],
        ['Birthday surprise copy 2', true],
      ]),
    );
    expect(await flint.lockNote(INBOX, true, NOW)).toBeNull();
  });

  it('while the locks can’t be read, every note is locked and the file stays as it is', async () => {
    for (const damage of ['text', 'unreadable'] as const) {
      const path = '.flint/locks.json';
      const { flint, files } = await open(
        damage === 'text' ? { [path]: '{"locked":' } : { [path]: '{}' },
        undefined,
      );
      if (damage === 'unreadable') {
        files.notText.add(path);
        const { flint: other } = await open({}, files);
        expect(other.isLocked('party')).toBe(true);
        expect(await other.lockChanges()).toBeNull();
        continue;
      }
      expect([flint.isLocked('party'), flint.isLocked('quick')]).toEqual([true, true]);
      expect(await flint.lockNote('party', false, NOW)).toBeNull();
      await expect(flint.duplicateList('party', NOW)).rejects.toThrow('which notes are locked');
      expect(files.texts.get(path)).toBe('{"locked":');
      files.set(path, '{"locked":{}}');
      expect(await flint.lockChanges()).toEqual({});
      expect(flint.isLocked('party')).toBe(false);
    }
  });

  it('takes another device’s later change; one that can’t be written here says so', async () => {
    const { flint, files } = await open();
    const at = (hour: number): string => new Date(2026, 2, 10, hour).toISOString();
    files.failing.add('.flint/locks.json');
    expect(await flint.adoptLocks({ party: { locked: true, at: at(9) } }, NOW)).toBe(false);
    expect(flint.isLocked('party')).toBe(true);
    files.failing.clear();
    expect(await flint.adoptLocks({ party: { locked: true, at: at(10) } }, NOW)).toBe(true);
    expect((await open({}, files)).flint.isLocked('party')).toBe(true);
    await flint.adoptLocks({ party: { locked: false, at: at(9) } }, NOW);
    expect(flint.isLocked('party')).toBe(true);
  });
});
