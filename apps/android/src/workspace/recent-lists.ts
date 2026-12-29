import type { ListInfo } from '@flint/core/shorthand';

/** How many are remembered: enough for the buttons of Triage when some are gone. */
const KEPT = 12;

/** CAP-05, MOB-16: the list something was just moved or captured to goes first. */
export const usedList = (recent: readonly string[], id: string): string[] =>
  [id, ...recent.filter((other) => other !== id)].slice(0, KEPT);

/** The task lists something in `from` can be moved to: last used first, the rest as on Lists. */
export function moveTargets(
  lists: readonly ListInfo[],
  recent: readonly string[],
  from: string,
): ListInfo[] {
  const rank = ({ id }: ListInfo): number => {
    const at = recent.indexOf(id);
    return at < 0 ? recent.length : at;
  };
  return lists
    .filter(({ id, mode }) => mode === 'tasks' && id !== from)
    .sort((a, b) => rank(a) - rank(b));
}
