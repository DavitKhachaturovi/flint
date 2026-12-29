import { describe, expect, it } from 'vitest';
import { present, reordered, type Shown } from './presence';

const of = (...ids: string[]): { id: string }[] => ids.map((id) => ({ id }));
const look = (shown: readonly Shown<{ id: string }>[]): string =>
  shown.map(({ item, on, fresh }) => `${on ? '' : '-'}${item.id}${fresh ? '+' : ''}`).join(' ');

describe('what shows while a list changes (D-89, D-218)', () => {
  it('shows a list as it is at first, nothing moving in', () => {
    expect(look(present(null, of('a', 'b')))).toBe('a b');
  });

  it('keeps what is gone where it was until it has left', () => {
    const first = present(null, of('a', 'b', 'c', 'd'));
    const second = present(first, of('a', 'd'));
    expect(look(second)).toBe('a -b -c d');
    // Another change meanwhile leaves them in their places.
    expect(look(present(second, of('a', 'e', 'd')))).toBe('a -b -c e+ d');
    expect(look(present(first, of('b', 'c', 'd')))).toBe('-a b c d');
    expect(look(present(first, of()))).toBe('-a -b -c -d');
  });

  it('turns round what comes back while it leaves (Undo)', () => {
    const left = present(present(null, of('a', 'b', 'c')), of('a', 'c'));
    expect(look(present(left, of('a', 'b', 'c')))).toBe('a b c');
  });

  it('moves in only what is new', () => {
    expect(look(present(present(null, of('a')), of('n', 'a')))).toBe('n+ a');
  });

  it('shows another list, or a very long change, without moving every row', () => {
    const many = Array.from({ length: 30 }, (_, index) => `x${index}`);
    expect(look(present(present(null, of('a')), of('a', ...many)))).not.toContain('+');
    expect(look(present(present(null, of('a', ...many)), of('a')))).toBe('a');
  });

  it('knows when rows changed places, not when some came or went', () => {
    expect(reordered(['a', 'b', 'c'], ['a', 'c'])).toBe(false);
    expect(reordered(['a', 'c'], ['a', 'b', 'c'])).toBe(false);
    expect(reordered(['a', 'b', 'c'], ['b', 'a', 'c'])).toBe(true);
  });
});
