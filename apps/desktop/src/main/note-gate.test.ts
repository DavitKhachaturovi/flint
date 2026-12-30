import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListView } from '../shared/ipc.js';
import { LocksFile } from './locks-file.js';
import { LEFT_ALONE_MS, NoteGate } from './note-gate.js';
import type { HelloResult } from './windows-hello.js';

const note = (id: string): ListView => ({
  id,
  name: 'Birthday surprise',
  mode: 'note',
  open: 0,
  items: [],
  completed: [],
  readOnly: null,
  noteText: 'The cake is at five.',
});

describe('who may see a locked note (NOTE-11, D-216)', () => {
  let answer: HelloResult;
  let asked: string[];
  let changes: number;
  let gate: NoteGate;
  beforeEach(() => {
    vi.useFakeTimers();
    answer = 'verified';
    asked = [];
    changes = 0;
    gate = new NoteGate({
      isLocked: (id) => id !== 'plain',
      ask: async (name) => {
        asked.push(name);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return answer;
      },
      changed: () => changes++,
    });
  });
  afterEach(() => vi.useRealTimers());
  const text = (id: string, window: 'main' | 'mini' = 'main'): string | null | undefined =>
    gate.seal(note(id), window)?.noteText;
  const unlock = async (id: string): Promise<HelloResult> => {
    const result = gate.unlock(id, 'Birthday surprise');
    await vi.advanceTimersByTimeAsync(100);
    return result;
  };

  it('its text leaves only once Windows Hello said so, and only to the main window', async () => {
    expect([text('plain'), text('plain', 'mini')]).toEqual([
      'The cake is at five.',
      'The cake is at five.',
    ]);
    expect(gate.seal(note('aaaa'), 'main')).toMatchObject({ noteText: null, locked: 'closed' });
    expect(await unlock('aaaa')).toBe('verified');
    expect([text('aaaa'), text('aaaa', 'mini'), text('bbbb')]).toEqual([
      'The cake is at five.',
      null,
      null,
    ]);
    expect([asked, changes]).toEqual([['Birthday surprise'], 1]);
  });

  it('cancelled, refused or failed: closed', async () => {
    for (answer of ['cancelled', 'none', 'failed'] as const) {
      expect(await unlock('aaaa')).toBe(answer);
      expect(text('aaaa')).toBeNull();
    }
  });

  it('closes when it is left, also while Windows asks', async () => {
    await unlock('aaaa');
    gate.leave('bbbb');
    expect(text('aaaa')).not.toBeNull();
    gate.leave('aaaa');
    expect(text('aaaa')).toBeNull();
    for (const id of ['aaaa', undefined]) {
      const asking = gate.unlock('aaaa', 'x');
      gate.leave(id);
      await vi.advanceTimersByTimeAsync(100);
      expect([await asking, text('aaaa')]).toEqual(['cancelled', null]);
    }
  });

  it('opening another closes the first; one question at a time', async () => {
    await unlock('aaaa');
    await unlock('bbbb');
    expect([text('aaaa'), text('bbbb')]).toEqual([null, 'The cake is at five.']);
    const first = gate.unlock('aaaa', 'x');
    expect(await gate.unlock('cccc', 'y')).toBe('cancelled');
    expect(await gate.allow('cccc', 'y')).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(100);
    expect([await first, text('aaaa')]).toEqual(['verified', 'The cake is at five.']);
  });

  it('left alone for five minutes, it closes; every touch starts them anew', async () => {
    await unlock('aaaa');
    await vi.advanceTimersByTimeAsync(LEFT_ALONE_MS - 1000);
    gate.touch();
    await vi.advanceTimersByTimeAsync(LEFT_ALONE_MS - 1000);
    expect(text('aaaa')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(text('aaaa')).toBeNull();
  });

  it('says that a note was left, also one that isn’t open yet', () => {
    const { leaves } = gate;
    gate.leave('aaaa');
    expect(gate.leaves).not.toBe(leaves);
  });

  it('an action that asks doesn’t open the note', async () => {
    const allowed = gate.allow('aaaa', 'x');
    await vi.advanceTimersByTimeAsync(100);
    expect([await allowed, text('aaaa')]).toEqual(['verified', null]);
    expect(await gate.allow('plain', 'x')).toBe('verified');
    expect(asked).toHaveLength(1);
  });
});

describe('.flint/locks.json on the PC', () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'flint-locks-'));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));
  const now = new Date('2026-03-10T10:00:00.000Z');

  it('a lock is there after a restart', async () => {
    const file = new LocksFile(folder);
    expect(file.isLocked('aaaa')).toBe(true);
    await file.load();
    expect(file.isLocked('aaaa')).toBe(false);
    expect(await file.set('aaaa', true, now)).toBe(true);
    expect(file.kept).toBe(true);
    const again = new LocksFile(folder);
    await again.load();
    expect([again.isLocked('aaaa'), again.isLocked('bbbb')]).toEqual([true, false]);
    await again.adopt({ aaaa: { locked: false, at: '2026-03-10T11:00:00.000Z' } });
    expect(again.isLocked('aaaa')).toBe(false);
  });

  it('a damaged file locks every note, is left as it is, and read again once it is fixed', async () => {
    await mkdir(join(folder, '.flint'));
    const path = join(folder, '.flint', 'locks.json');
    await writeFile(path, '{"locked": {');
    const file = new LocksFile(folder);
    await file.load();
    expect([file.broken, file.isLocked('any'), await file.set('any', false, now)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(await readFile(path, 'utf8')).toBe('{"locked": {');
    await writeFile(path, '{"locked": {}}');
    expect([await file.ready(), file.isLocked('any')]).toEqual([true, false]);
  });
});
