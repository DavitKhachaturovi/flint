/**
 * People working in several task lists and a note at once, for the tests of syncs that are cut off
 * (SYNC-01, SPACE-02): every word typed is its own, so what became of it is known at the end.
 */
import { expect } from 'vitest';

/** One device's lists, by ID. */
export interface Lists {
  get(id: string): string | undefined;
  set(id: string, text: string): void;
}

const head = (id: string, mode: string): string => `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const HEAD_LINES = 5;
export const TASKS = ['k1', 'k2'];
export const START: Readonly<Record<string, string>> = {
  k1: `${head('k1', 'tasks')}- [ ] alpha [id:: aaaa1]\n- [ ] beta [id:: bbbb1]\n    s1 text\n`,
  k2: `${head('k2', 'tasks')}- [ ] gamma [id:: cccc1]\n`,
  n1: `${head('n1', 'note')}# s1 trip\n\n- s2 tents\n- s3 food\n\ns4 end\n`,
};
export const taskList = (id: string, ...lines: string[]): string =>
  head(id, 'tasks') + lines.map((line) => `${line}\n`).join('');
export const noteOf = (id: string, ...lines: string[]): string =>
  head(id, 'note') + lines.map((line) => `${line}\n`).join('');
/** A list without its frontmatter. */
export const bodyOf = (text: string | undefined): string[] =>
  (text ?? '').split('\n').slice(HEAD_LINES, -1);

/** Numbers from 0 to 1, the same for the same seed. */
export function numbers(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Outcome {
  /** Words and ticks nobody took away that are gone; `trashed`: in Trash only. */
  readonly lost: readonly string[];
  readonly trashed: readonly string[];
  /** Words and tasks there twice, without a callout that says so. */
  readonly doubled: readonly string[];
  readonly callouts: number;
}

export class People {
  private readonly next: () => number;
  private count = 0;
  /** Each word typed: the task it is in, null in the note. */
  private readonly words = new Map<string, string | null>();
  /** Each task ticked: its title's first word. */
  private readonly ticked = new Map<string, string>();
  private readonly deleted = new Set<string>();

  constructor(next: () => number) {
    this.next = next;
  }

  below(count: number): number {
    return Math.floor(this.next() * count);
  }

  private word(task: string | null): string {
    const word = `w${++this.count}q`;
    this.words.set(word, task);
    return word;
  }

  /** Someone adds, changes, moves, ticks or deletes something. */
  act(lists: Lists): void {
    if (this.below(10) < 4) this.write(lists);
    else this.organize(lists);
  }

  private write(lists: Lists): void {
    if (lists.get('n1') === undefined) return;
    const lines = bodyOf(lists.get('n1'));
    const at = this.below(lines.length + 1);
    const line = lines[at] ?? '';
    const kind = this.below(10);
    if (kind < 4) lines.push(`${this.word(null)} end`);
    else if (line.startsWith('>')) return;
    else if (kind < 6) lines.splice(at, 0, `- ${this.word(null)} item`);
    else if (kind < 7) lines.splice(at, 0, ['', '---', '- milk'][this.below(3)] ?? '');
    else if (/\d/.test(line)) lines[at] = `${line} ${this.word(null)}`;
    lists.set('n1', noteOf('n1', ...lines));
  }

  private organize(lists: Lists): void {
    if (TASKS.some((each) => lists.get(each) === undefined)) return;
    const id = TASKS[this.below(TASKS.length)] ?? 'k1';
    const blocks: string[][] = [];
    for (const line of bodyOf(lists.get(id)))
      if (line.startsWith('- [')) blocks.push([line]);
      else blocks.at(-1)?.push(line);
    const place = this.below(blocks.length + 1);
    const block = blocks[this.below(Math.max(1, blocks.length))];
    const key = /\[id:: (\w+)\]/.exec(block?.[0] ?? '')?.[1] ?? '';
    const kind = this.below(20);
    const first = block?.[0] ?? '';
    if (!block || kind < 5) {
      const added = `t${String(++this.count).padStart(5, '0')}`;
      blocks.splice(place, 0, [`- [ ] ${this.word(added)} [id:: ${added}]`]);
    } else if (kind < 9)
      block[0] = first.replace(/^- \[.\] \S+/, (title) => `${title} ${this.word(key)}`);
    else if (kind < 12) block.splice(1 + this.below(block.length), 0, `    ${this.word(key)} line`);
    else if (kind < 15) {
      // (Ticked already: nothing changes, so nothing has to survive a delete elsewhere.)
      if (first.startsWith('- [ ]')) this.ticked.set(key, /^- \[.\] (\S+)/.exec(first)?.[1] ?? '');
      block[0] = first.replace(/^- \[ \](.*) \[id::/, '- [x]$1 [completion:: 2026-03-10] [id::');
    } else {
      blocks.splice(blocks.indexOf(block), 1);
      const other = TASKS[this.below(TASKS.length)] ?? 'k1';
      // (By its text too: a copy may have got a new ID.)
      if (kind === 19) {
        this.deleted.add(key);
        this.leftInTrash(block.join('\n'));
      }
      if (kind !== 19 && other === id) blocks.splice(this.below(blocks.length + 1), 0, block);
      else if (kind !== 19)
        lists.set(other, taskList(other, ...bodyOf(lists.get(other)), ...block));
    }
    lists.set(id, taskList(id, ...blocks.flat()));
  }

  /** A copy that stays in Trash: deleted, or its list is back with what the others had. */
  leftInTrash(text: string | null): void {
    if (text === null) return;
    for (const word of this.words.keys())
      if (new RegExp(`\\b${word}\\b`).test(text)) this.words.delete(word);
    for (const [task, title] of this.ticked)
      if (text.includes(`- [x] ${title}`)) this.ticked.delete(task);
  }

  /** What became of it all, in the lists every device has at the end. */
  outcome(texts: readonly string[], trash: readonly string[]): Outcome {
    const all = texts.join('\n');
    const lines = all.split('\n');
    const callouts = all.split('[!conflict]').length + all.split('Other version').length - 2;
    const lost: string[] = [];
    const trashed: string[] = [];
    const doubled: string[] = [];
    for (const [word, task] of this.words) {
      if (task !== null && this.deleted.has(task)) continue;
      const count = lines.filter((line) => new RegExp(`\\b${word}\\b`).test(line)).length;
      if (count === 0) (trash.some((text) => text.includes(word)) ? trashed : lost).push(word);
      if (count > 1 && callouts === 0) doubled.push(word);
    }
    // By the title's first word, never changed: one of two copies may have got a new ID.
    const copies = new Map<string, string[]>();
    for (const [, status = '', title = ''] of all.matchAll(/^- \[(.)\] (\S+)/gm))
      copies.set(title, [...(copies.get(title) ?? []), status]);
    for (const [title, statuses] of copies) if (statuses.length > 1) doubled.push(title);
    for (const [task, title] of this.ticked)
      if (!this.deleted.has(task) && !copies.get(title)?.includes('x')) lost.push(`tick ${title}`);
    return { lost, trashed, doubled, callouts };
  }
}

/** Nothing typed or ticked is gone. */
export function expectKept({ lost, trashed }: Outcome): void {
  expect({ lost, trashed }).toEqual({ lost: [], trashed: [] });
}
