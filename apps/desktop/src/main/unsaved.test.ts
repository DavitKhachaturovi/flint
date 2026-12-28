import { describe, expect, it, vi } from 'vitest';
import type { UnsavedState } from '../shared/ipc.js';
import {
  beforeLosing,
  named,
  UnsavedNotice,
  type QuitAnswer,
  type WaitingList,
} from './unsaved.js';

const waiting = (name: string, since: number): WaitingList => ({
  listId: name.toLowerCase(),
  path: `C:/Flint/${name}.md`,
  id: name.toLowerCase(),
  name,
  mode: 'note',
  base: null,
  result: `---\nflint: 1\nmode: note\n---\nText of ${name}`,
  ops: [],
  since,
  reason: 'held',
});

describe('saying that something isn’t saved (D-201)', () => {
  it('only after a while, once for each change, and taken back when it is saved', () => {
    vi.useFakeTimers();
    try {
      const told: UnsavedState[] = [];
      const notice = new UnsavedNotice((state) => told.push(state), 1000);
      notice.update([waiting('Trip', Date.now())]);
      expect(told.at(-1)?.items ?? []).toEqual([]);
      vi.advanceTimersByTime(1100);
      expect(told.at(-1)?.items).toEqual([
        { listId: 'trip', name: 'Trip', kind: 'note', reason: 'held' },
      ]);
      const count = told.length;
      notice.update([waiting('Trip', Date.now() - 1100)]);
      expect(told).toHaveLength(count);
      expect(notice.text('trip')).toBe('Text of Trip');
      notice.update([]);
      expect(told.at(-1)?.items).toEqual([]);
      expect(notice.text('trip')).toBeNull();
      // Let go within the while: never said.
      notice.update([waiting('Work', Date.now())]);
      notice.update([]);
      vi.advanceTimersByTime(5000);
      expect(told.flatMap((state) => state.items.map((item) => item.name))).not.toContain('Work');
    } finally {
      vi.useRealTimers();
    }
  });

  it('another version of a note is said until it was seen', () => {
    const told: UnsavedState[] = [];
    const notice = new UnsavedNotice((state) => told.push(state));
    notice.other({ listId: 'x', name: 'Trip (other version)', of: 'Trip' });
    expect(told.at(-1)?.others).toHaveLength(1);
    notice.seen('x');
    expect(told.at(-1)?.others).toEqual([]);
  });

  it('before quitting: asks only while something is nowhere on disk, again after each answer but Quit', async () => {
    const answers: QuitAnswer[] = ['again', 'copy', 'quit'];
    let at = 0;
    const copy = vi.fn(() => Promise.resolve());
    const ask = vi.fn(() => Promise.resolve(answers[at++] ?? 'quit'));
    const three = (): Promise<string[]> => Promise.resolve(['Trip', 'Work', 'Home']);
    expect(await beforeLosing({ lost: three, ask, copy })).toBe(true);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(ask).toHaveBeenCalledWith('“Trip” and 2 others', false);
    expect(copy).toHaveBeenCalledTimes(1);
    // Room was made: the second look finds nothing.
    const lost = [['Trip'], []];
    ask.mockClear();
    at = 0;
    expect(await beforeLosing({ lost: () => Promise.resolve(lost.shift() ?? []), ask, copy })).toBe(
      true,
    );
    expect(ask).toHaveBeenCalledTimes(1);
    // The clipboard refused: said, and asked again; never taken for a yes.
    const failing: [string, boolean][] = [];
    const next: QuitAnswer[] = ['copy', 'copy', 'stay'];
    const refused = [true, false];
    expect(
      await beforeLosing({
        lost: three,
        ask: (names, copyFailed) => {
          failing.push([names, copyFailed]);
          return Promise.resolve(next.shift() ?? 'quit');
        },
        copy: () => (refused.shift() ? Promise.reject(new Error('busy')) : Promise.resolve()),
      }),
    ).toBe(false);
    expect(failing.map(([, copyFailed]) => copyFailed)).toEqual([false, true, false]);
    // Keep Flint open.
    expect(await beforeLosing({ lost: three, ask: () => Promise.resolve('stay'), copy })).toBe(
      false,
    );
    expect(named(['Trip', 'Work'])).toBe('“Trip” and “Work”');
  });
});
