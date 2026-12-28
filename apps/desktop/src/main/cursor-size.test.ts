import { describe, expect, it, vi } from 'vitest';
import { cursorSize, keepLargeCursor } from './cursor-size.js';

describe('a larger Windows cursor stays (D-205)', () => {
  it('reads the size as Windows says it', () => {
    const answer = (value: string): string =>
      `\r\nHKEY_CURRENT_USER\\Control Panel\\Cursors\r\n    CursorBaseSize    REG_DWORD    ${value}\r\n\r\n`;
    expect(cursorSize(answer('0x20'))).toBe(32);
    expect(cursorSize(answer('0x60'))).toBe(96);
    expect(cursorSize('')).toBe(32);
  });

  it('puts the system’s zoom cursor back only when it is larger, in windows open and to come', async () => {
    const contents = () => {
      const ready: (() => void)[] = [];
      return {
        insertCSS: vi.fn(() => Promise.resolve('')),
        isLoading: () => false,
        on: (_event: string, listener: () => void) => ready.push(listener),
        load: () => ready.forEach((each) => each()),
      };
    };
    for (const [size, times] of [
      [32, 0],
      [96, 1],
    ] as const) {
      const [now, later] = [contents(), contents()];
      const created: ((event: unknown, made: unknown) => void)[] = [];
      const app = { on: (_name: string, listener: never) => created.push(listener) };
      await keepLargeCursor(
        app as never,
        () => [now as never],
        () => Promise.resolve(size),
      );
      for (const listener of created) listener({}, later);
      later.load();
      expect(now.insertCSS).toHaveBeenCalledTimes(times);
      expect(later.insertCSS).toHaveBeenCalledTimes(times);
    }
  });
});
