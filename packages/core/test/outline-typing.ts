/**
 * People typing in one outline note, for the property tests of merging and syncing (SYNC-01,
 * SPACE-02): every line typed holds its own word, so what became of it is known at the end.
 */
import fc from 'fast-check';
import { expect } from 'vitest';

export type Edit =
  /** A line at the end; an item between others; one under an item; a line notes repeat. */
  | { readonly kind: 'append' | 'item' | 'child' | 'repeat'; readonly at: number }
  /** A line changed; one taken out with what is under it; an item with nothing under it moved. */
  | { readonly kind: 'edit' | 'remove'; readonly at: number }
  | { readonly kind: 'move'; readonly at: number; readonly to: number };

const at = fc.nat({ max: 40 });
const adding = [
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('append' as const), at }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('item' as const), at }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('child' as const), at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('repeat' as const), at }) },
];
export const additions: fc.Arbitrary<Edit> = fc.oneof(...adding);
export const edits: fc.Arbitrary<Edit> = fc.oneof(
  ...adding,
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('edit' as const), at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('remove' as const), at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('move' as const), at, to: at }) },
);

export const START = [
  '# s1 Kazbegi',
  '',
  '- s2 tents',
  '- s3 cooking',
  '  - s4 stove',
  '',
  'Stay in s5',
];
const RULE = '---';

const wordOf = (line: string): string | null => /\b[sw]\d+\b/.exec(line)?.[0] ?? null;
const indentOf = (line: string): number => line.length - line.trimStart().length;
const isQuote = (line: string): boolean => line.trimStart().startsWith('>');

/** The end of the lines under the one at `index`. */
function under(lines: readonly string[], index: number): number {
  const indent = indentOf(lines[index] ?? '');
  let end = index + 1;
  while (end < lines.length && lines[end] !== '' && indentOf(lines[end] ?? '') > indent) end++;
  return end;
}

/** The word of the nearest line above that a line is indented under. */
function parentOf(lines: readonly string[], index: number): string | null {
  const indent = indentOf(lines[index] ?? '');
  for (let above = index - 1; above >= 0 && indent > 0; above--) {
    const line = lines[above] ?? '';
    if (line !== '' && !isQuote(line) && indentOf(line) < indent) return wordOf(line);
  }
  return null;
}

/** What was typed, by whom, and what was done to it since. */
export class Typing {
  private count = 0;
  private readonly parents = new Map<string, string | null>(
    START.flatMap((line, index) => {
      const word = wordOf(line);
      return word === null ? [] : [[word, parentOf(START, index)] as const];
    }),
  );
  private readonly removed = new Set<string>();
  private readonly edited = new Set<string>();
  private readonly moves = new Map<string, number>();
  private readonly rules = new Map<number, number>();

  /** Does one edit in the lines a person has. */
  apply(lines: readonly string[], edit: Edit, who: number): string[] {
    const out = [...lines];
    const typed = (parent: string | null): string => {
      const word = `w${++this.count}`;
      this.parents.set(word, parent);
      // Text of its own, as people type: an edited line is still recognisable as that line.
      const text = ((this.count * 2654435761) >>> 0)
        .toString(26)
        .replace(/\d/g, (digit) => 'qrstuvwxyz'[Number(digit)] ?? '');
      return `${word} ${text}`;
    };
    const pick = (places: readonly number[], n: number): number | undefined =>
      places[n % Math.max(1, places.length)];
    const every = out.map((_, index) => index);
    // Between two blocks: never between an item and the lines under it, nor into a callout.
    const gaps = [...every, out.length].filter((index) => {
      const line = out[index];
      return line === undefined || (indentOf(line) === 0 && !isQuote(line));
    });
    const words = every.filter((index) => !isQuote(out[index] ?? '') && wordOf(out[index] ?? ''));
    if (edit.kind === 'append') out.push(typed(null));
    else if (edit.kind === 'item') {
      const place = pick(gaps, edit.at);
      if (place !== undefined) out.splice(place, 0, `- ${typed(null)}`);
    } else if (edit.kind === 'repeat') {
      const place = pick(gaps, edit.at);
      if (place !== undefined) out.splice(place, 0, RULE);
      this.rules.set(who, (this.rules.get(who) ?? 0) + 1);
    } else if (edit.kind === 'child') {
      const items = words.filter((index) => /^ {0,4}- /.test(out[index] ?? ''));
      const parent = pick(items, edit.at);
      if (parent === undefined) return out;
      const line = out[parent] ?? '';
      const indent = ' '.repeat(indentOf(line) + 2);
      out.splice(under(out, parent), 0, `${indent}- ${typed(wordOf(line))}`);
    } else {
      const index = pick(words, edit.at);
      if (index === undefined) return out;
      const end = under(out, index);
      if (edit.kind === 'edit') {
        this.edited.add(wordOf(out[index] ?? '') ?? '');
        out[index] = `${out[index] ?? ''}!`;
      } else if (edit.kind === 'remove') {
        for (const line of out.splice(index, end - index)) {
          const word = wordOf(line);
          if (word !== null) this.removed.add(word);
        }
      } else if (edit.kind === 'move' && end === index + 1 && indentOf(out[index] ?? '') === 0) {
        const place = pick(gaps, edit.to) ?? index;
        const [line = ''] = out.splice(index, 1);
        out.splice(place > index ? place - 1 : place, 0, line);
        const word = wordOf(line);
        if (word !== null) this.moves.set(word, (this.moves.get(word) ?? 0) + 1);
      }
    }
    return out;
  }

  /**
   * Nothing typed is lost, nothing is doubled, and nested lines are under what they were. `stops`:
   * syncs that stopped, after each of which a line that arrived may be there once more (§7, §9).
   */
  check(note: readonly string[], conflicts: number, stops = 0): void {
    const plain = note.filter((line) => !isQuote(line));
    // Moving one line past another may as well be the other one moved: any may be there again.
    const most = [...this.moves.values()].reduce((sum, each) => sum + each, 1 + stops);
    const count = (word: string): number => plain.filter((line) => wordOf(line) === word).length;
    for (const [word, parent] of this.parents) {
      if (this.removed.has(word)) continue;
      expect([word, note.some((line) => new RegExp(`\\b${word}\\b`).test(line))]).toEqual([
        word,
        true,
      ]);
      // In a conflict both versions of a line may stand, more so among lines a note repeats.
      if (conflicts > 0 && (this.edited.has(word) || this.rules.size > 0)) continue;
      expect([word, count(word), count(word) <= most]).toEqual([word, count(word), true]);
      if (conflicts > 0 || parent === null) continue;
      // An item moved in between may have taken it over.
      if (this.removed.has(parent) || this.moves.size > 0) continue;
      const index = plain.findIndex((line) => wordOf(line) === word);
      expect([word, 'under', parentOf(plain, index)]).toEqual([word, 'under', parent]);
    }
    if (conflicts > 0) return;
    const rules = plain.filter((line) => line === RULE).length;
    const typed = [...this.rules.values()];
    expect(rules).toBeGreaterThanOrEqual(Math.max(0, ...typed));
    expect(rules).toBeLessThanOrEqual(typed.reduce((sum, each) => sum + each, 0) * (1 + stops));
  }
}
