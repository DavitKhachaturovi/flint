import type { TokenKind } from '@flint/core/shorthand';
import { parseCapture } from '@flint/core/shorthand';
import { describe, expect, it } from 'vitest';
import { withToken } from './capture-text';

const NOW = new Date(2026, 2, 10, 11, 20);
const pick = (text: string, kind: TokenKind, token: string | null): string =>
  withToken(text, parseCapture(text, { now: NOW, lists: [] }).tokens, kind, token);

describe('a picker’s choice in a capture (CAP-11, MOB-14)', () => {
  it('ends the first line, with one space around it, the notes untouched', () => {
    expect(pick('', 'priority', '!h')).toBe('!h ');
    expect(pick('Call Alex', 'priority', '!h')).toBe('Call Alex !h ');
    expect(pick('Call Alex  \nabout !l', 'priority', '!h')).toBe('Call Alex !h \nabout !l');
  });

  it('replaces every one of its kind, and only those', () => {
    expect(pick('Call !l Alex @16:00 !m', 'priority', '!h')).toBe('Call Alex @16:00 !h ');
    expect(pick('Call Alex @tomorrow 10 ##Unicorn', 'reminder', '@2026-03-12 09:00')).toBe(
      'Call Alex ##Unicorn @2026-03-12 09:00 ',
    );
  });

  it('takes it away', () => {
    expect(pick('Call !h Alex', 'priority', null)).toBe('Call Alex');
    expect(pick('Call Alex', 'priority', null)).toBe('Call Alex');
  });

  it('gives a reminder the parser reads back', () => {
    const text = pick('Call Alex', 'reminder', '@2026-03-12 09:05');
    const parsed = parseCapture(text, { now: NOW, lists: [] });
    expect(parsed.title.trim()).toBe('Call Alex');
    expect(parsed.reminder).toMatchObject({ month: 3, day: 12, hour: 9, minute: 5 });
  });
});
