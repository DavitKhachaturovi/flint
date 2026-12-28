/** AGENT-06 (D-204): `.flint/agents.json`, the lists, notes and groups hidden from AI agents. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HiddenFile } from './hidden.js';

const early = '2026-03-10T08:00:00.000Z';
const later = '2026-03-10T09:00:00.000Z';
let folder = '';
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flint-hidden-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const opened = async (): Promise<HiddenFile> => {
  const file = new HiddenFile(folder);
  await file.load();
  return file;
};
const save = async (text: string): Promise<void> => {
  const { path } = new HiddenFile(folder);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

it('a mark whose write failed is tried again, and is there after a restart', async () => {
  const file = await opened();
  // A folder where the file should be: nothing can be written there.
  await mkdir(file.path, { recursive: true });
  await file.adopt('aaaa', true, early);
  await file.set('bbbb', true, new Date(early));
  expect([file.isHidden('aaaa'), file.isHidden('bbbb')]).toEqual([true, true]);
  await rm(file.path, { recursive: true });
  await file.settled();
  const again = await opened();
  expect([again.isHidden('aaaa'), again.isHidden('bbbb')]).toEqual([true, true]);
});

it('a file that can’t be read is never written over; agents wait until it reads', async () => {
  const good = JSON.stringify({ flint: 1, hidden: { mine: early }, shown: {} });
  const damaged = good.slice(0, 20);
  await save(damaged);
  const file = await opened();
  expect(file.broken).toBe(true);
  await file.adopt('aaaa', true, early);
  await expect(file.set('bbbb', true, new Date(early))).rejects.toThrow('agents.json');
  await file.settled();
  expect(await readFile(file.path, 'utf8')).toBe(damaged);
  expect(file.broken).toBe(true);
  // Put right (another program was writing it, a backup): read again by the next use.
  await save(good);
  await file.adopt('aaaa', true, early);
  expect([file.broken, file.isHidden('mine'), file.isHidden('aaaa')]).toEqual([false, true, true]);
  await file.settled();
  const again = await opened();
  expect([again.isHidden('mine'), again.isHidden('aaaa')]).toEqual([true, true]);
});

it('a mark that comes while the file is still being read keeps what is in it', async () => {
  await save(JSON.stringify({ flint: 1, hidden: { mine: early }, shown: {}, other: 7 }));
  const file = new HiddenFile(folder);
  const reading = file.load();
  await Promise.all([reading, file.adopt('aaaa', true, early)]);
  await file.settled();
  expect(JSON.parse(await readFile(file.path, 'utf8'))).toMatchObject({
    hidden: { mine: early, aaaa: early },
    other: 7,
  });
});

it('a list whose hidden group isn’t here is hidden, kept so, and shown by hand', async () => {
  const file = await opened();
  await file.hideWithGroup(['aaaa', 'bbbb'], ['aaaa', 'bbbb']);
  expect([file.isHidden('aaaa'), file.ids().sort()]).toEqual([true, ['aaaa', 'bbbb']]);
  // No mark of its own: nothing of it goes to the other devices.
  expect([file.knownIds(), file.changedAt('aaaa')]).toEqual([[], undefined]);
  await file.settled();
  const again = await opened();
  expect(again.isHidden('aaaa')).toBe(true);
  // One not looked at stays; one looked at and not among them no longer is.
  await again.hideWithGroup([], ['aaaa']);
  expect([again.isHidden('aaaa'), again.isHidden('bbbb')]).toEqual([false, true]);
  await again.set('bbbb', false, new Date(later));
  // On this device alone: its group is hidden still.
  expect([again.isHidden('bbbb'), again.changedAt('bbbb')]).toEqual([false, undefined]);
  await again.settled();
  const last = await opened();
  await last.hideWithGroup(['bbbb'], ['bbbb']);
  expect(last.ids()).toEqual([]);
  // Its group shown and hidden again since: hidden anew.
  await last.hideWithGroup([], ['bbbb']);
  await last.hideWithGroup(['bbbb'], ['bbbb']);
  expect(last.ids()).toEqual(['bbbb']);
});

it('the later of two marks counts', async () => {
  const file = await opened();
  await file.adopt('aaaa', false, later);
  await file.adopt('aaaa', true, early);
  expect(file.isHidden('aaaa')).toBe(false);
  await file.adopt('bbbb', true, early);
  await file.adopt('bbbb', false, later);
  expect(file.changedAt('bbbb')).toEqual({ hidden: false, at: later });
});
