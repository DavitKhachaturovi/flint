import type { TaskRow } from './views';

/**
 * MOB-11: what search shows before anything is typed, as the PC's Ctrl+K does (NAV-01): the last
 * searches, and the lists, notes and tasks opened last. Kept on this phone only, beside the notes.
 */
export type Place = `list:${string}` | `task:${string}`;

const PLACES = 12;
const SEARCHES = 5;
/** How many places show. */
const SHOWN = 6;

export const openedPlace = (places: readonly string[], place: Place): string[] =>
  [place, ...places.filter((other) => other !== place)].slice(0, PLACES);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A search that led somewhere; the words of one being extended are not kept beside it. */
export function searched(searches: readonly string[], words: string): string[] {
  const text = words.trim().replace(/\s+/g, ' ');
  if (text === '') return [...searches];
  return [text, ...searches.filter((other) => !same(other, text))].slice(0, SEARCHES);
}

export const forgotten = (searches: readonly string[], words: string): string[] =>
  searches.filter((other) => !same(other, words));

export interface RecentPlace {
  readonly id: string;
  readonly kind: 'tasks' | 'note' | 'task';
  readonly name: string;
  /** A task's list. */
  readonly detail: string | null;
  /** The space's name, when it isn't your own (SPACE-04). */
  readonly space?: string;
}

interface Known {
  readonly id: string;
  readonly name: string;
  readonly mode: 'tasks' | 'note';
  /** Last changed, epoch ms. */
  readonly edited: number;
  readonly space?: string;
}

/**
 * The places opened last that are still there; until there are enough, the lists and notes changed
 * last fill them up, so a new phone's search isn't empty.
 */
export function recentPlaces(
  places: readonly string[],
  lists: readonly Known[],
  task: (key: string) => TaskRow | null,
): RecentPlace[] {
  const list = ({ id, name, mode, space }: Known): RecentPlace => ({
    id,
    kind: mode,
    name,
    detail: null,
    ...(space !== undefined && { space }),
  });
  const opened = places.flatMap((place): RecentPlace[] => {
    const id = place.slice(place.indexOf(':') + 1);
    if (place.startsWith('task:')) {
      const row = task(id);
      if (!row) return [];
      const at = row.space === undefined ? {} : { space: row.space };
      return [{ id, kind: 'task', name: row.title, detail: row.listName, ...at }];
    }
    const known = lists.find((each) => each.id === id);
    return known ? [list(known)] : [];
  });
  const rest = [...lists]
    .sort((a, b) => b.edited - a.edited)
    .filter(({ id }) => !opened.some((place) => place.kind !== 'task' && place.id === id))
    .map(list);
  return [...opened, ...rest].slice(0, SHOWN);
}
