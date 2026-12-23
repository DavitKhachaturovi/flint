import { describe, expect, it } from 'vitest';
import { comesFrom } from './landing.js';

describe('which text a list comes from after a crash (SYNC-01)', () => {
  const text = (...lines: string[]): string => lines.map((line) => `${line}\n`).join('');
  const before = text('one', 'apple');
  const written = text('one', 'zebra crossing', 'milk', 'apple');

  it('the text as written, typed in or edited since', () => {
    expect(comesFrom(written, written, before)).toBe(true);
    expect(comesFrom(text('one', 'zebra crossing', 'milk', 'apple pie'), written, before)).toBe(
      true,
    );
    expect(comesFrom(text('one', 'zebra crossings', 'milk', 'apple'), written, before)).toBe(true);
    // One arrived line, edited.
    const one = text('one', 'zebra crossing', 'apple');
    expect(comesFrom(text('one', 'zebra crossing!', 'apple'), one, before)).toBe(true);
    expect(comesFrom(text('one!', 'zebra crossing!', 'apple!'), one, before)).toBe(true);
  });

  it('the text as it was, also when a line that came was typed here too: nothing is lost', () => {
    expect(comesFrom(before, written, before)).toBe(false);
    expect(comesFrom(text('one', 'milk', 'apple'), written, before)).toBe(false);
    expect(comesFrom(text('two', 'x'), written, before)).toBe(false);
    // Another line typed where one had been about to arrive.
    const [one, other] = [text('- w2 txyimya', 'apple'), text('- w5 rwfcamr', 'apple')];
    expect(comesFrom(other, one, text('apple'))).toBe(false);
  });
});
