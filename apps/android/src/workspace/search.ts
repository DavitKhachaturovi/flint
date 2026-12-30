import { allTasks, getBody, type FlintDocument } from '@flint/core';
import { titlePlain } from '@flint/core/markdown';
import { taskLabel } from '@flint/core/shorthand';

/**
 * MOB-11: one search over list and note names, tasks (titles and notes) and note texts. Every word
 * typed must be there, in any order and case; it finds, it doesn't run commands (D-165 Q8).
 */
export interface Found {
  readonly id: string;
  readonly listId: string;
  readonly mode: 'tasks' | 'note';
  /** The space's name, when it isn't your own (SPACE-04). */
  readonly space?: string;
  /** What matched, split so the matching parts can be shown bright. */
  readonly title: readonly Part[];
  readonly detail: readonly Part[];
  readonly done: boolean;
  /** In a note's text: the line that matched, from 0; the note opens there. */
  readonly line: number | null;
}

export interface Part {
  readonly text: string;
  readonly hit: boolean;
}

export interface SearchResult {
  readonly lists: readonly Found[];
  readonly tasks: readonly Found[];
  readonly notes: readonly Found[];
  /** More were found than are given. */
  readonly more: boolean;
}

export interface Searchable {
  readonly id: string;
  readonly name: string;
  readonly mode: 'tasks' | 'note';
  readonly space?: string;
  /** What tells its tasks from those of a list with the same ones (`Home`). */
  readonly prefix?: string;
  readonly document: FlintDocument;
  readonly noteText: string;
}

const LIMIT = 40;
const fold = (text: string): string => text.normalize('NFC').toLowerCase();

/** The text with every occurrence of the words marked. */
export function marked(text: string, words: readonly string[]): Part[] {
  const low = fold(text);
  // Folding that changes the length would put the marks elsewhere: then none.
  if (low.length !== text.length) return [{ text, hit: false }];
  const hits = new Array<boolean>(text.length).fill(false);
  for (const word of words)
    for (let at = low.indexOf(word); at >= 0; at = low.indexOf(word, at + word.length))
      hits.fill(true, at, at + word.length);
  const parts: Part[] = [];
  let start = 0;
  for (let at = 1; at <= text.length; at++)
    if (at === text.length || hits[at] !== hits[start]) {
      parts.push({ text: text.slice(start, at), hit: hits[start] ?? false });
      start = at;
    }
  return parts;
}

/** The line that has the most of the words, the first of those; -1 when none has any. */
function matchingLine(text: string, words: readonly string[]): number {
  let best = -1;
  let most = 0;
  text.split('\n').forEach((line, index) => {
    const low = fold(line);
    const count = words.filter((word) => low.includes(word)).length;
    if (count > most) [best, most] = [index, count];
  });
  return best;
}

/** One line around the first word that matches, short enough for a row. */
function excerpt(text: string, words: readonly string[]): string {
  const lines = text.split('\n').map((line) => line.trim());
  const written = lines[matchingLine(text, words)] ?? lines.find((each) => each !== '') ?? '';
  // As it reads; a word found only in its markdown (a link's address) shows it as written.
  const read = titlePlain(written.replace(/^(?:[-*+]|\d+[.)]|#{1,6}|>)\s+(?:\[[ xX]\]\s+)?/, ''));
  const has = (each: string): number => words.filter((word) => fold(each).includes(word)).length;
  const line = has(read) < has(written) ? written : read;
  const at = Math.max(
    0,
    Math.min(...words.map((word) => fold(line).indexOf(word)).filter((n) => n >= 0)),
  );
  const from = Number.isFinite(at) && at > 40 ? at - 30 : 0;
  const cut = line.slice(from, from + 120);
  return `${from > 0 ? '…' : ''}${cut}${from + 120 < line.length ? '…' : ''}`;
}

export function search(lists: readonly Searchable[], query: string): SearchResult {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const result = { lists: [] as Found[], tasks: [] as Found[], notes: [] as Found[] };
  if (words.length === 0) return { ...result, more: false };
  const all = (text: string): boolean => {
    const low = fold(text);
    return words.every((word) => low.includes(word));
  };
  for (const { id, name, mode, space, prefix = '', document, noteText } of lists) {
    const base = {
      listId: id,
      mode,
      done: false,
      line: null,
      ...(space !== undefined && { space }),
    };
    if (all(name)) result.lists.push({ ...base, id, title: marked(name, words), detail: [] });
    if (mode === 'note') {
      if (all(noteText))
        result.notes.push({
          ...base,
          id,
          title: [{ text: name, hit: false }],
          detail: marked(excerpt(noteText, words), words),
          line: matchingLine(noteText, words),
        });
      continue;
    }
    for (const { task } of allTasks(document)) {
      const body = getBody(task);
      const title = taskLabel(titlePlain(task.line.title.trim()), body, 200);
      if (!all(`${title}\n${body}`)) continue;
      const inBody = words.some((word) => !fold(title).includes(word));
      result.tasks.push({
        ...base,
        id: prefix + task.key,
        title: marked(title, words),
        detail: inBody ? marked(excerpt(body, words), words) : [{ text: name, hit: false }],
        done: task.line.status !== ' ',
      });
    }
  }
  // Open tasks before done ones, each as in their lists.
  result.tasks.sort((a, b) => Number(a.done) - Number(b.done));
  return {
    lists: result.lists.slice(0, LIMIT),
    tasks: result.tasks.slice(0, LIMIT),
    notes: result.notes.slice(0, LIMIT),
    more: Object.values(result).some((found) => found.length > LIMIT),
  };
}
