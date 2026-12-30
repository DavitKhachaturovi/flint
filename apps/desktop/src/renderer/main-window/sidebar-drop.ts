import type { SidebarItem } from '../../shared/ipc.js';
import type { Box } from '../ui/drag.js';

/**
 * LIST-05 (D-81, D-221): where a list dragged in the sidebar lands. Right under a group's last list
 * one place in the order is two places on screen: the group's end, and just below its card. Which one
 * is told by the dragged row's leading edge against the card's; a list that starts from one of the
 * two only has to be pulled a little way over that edge.
 */

/** A row the dragged list moves among: a list, or a group's header. */
export interface Spot {
  readonly key: string;
  readonly kind: 'head' | 'list';
  /** The group it is in, or whose header it is. */
  readonly group: string | null;
  /** Its group is unfolded. */
  readonly open: boolean;
}

/** How the dragged row lies, in the list's own coordinates (the others where they were). */
export interface Hold {
  /** Its place among the others, and whether it is the one it came from. */
  readonly index: number;
  readonly home: boolean;
  /** How far it is from where it was picked up; down is more. */
  readonly by: number;
  /** Its leading edge: its bottom on the way down, its top on the way up. */
  readonly edge: number;
  /** The row above that place. */
  readonly above?: Box | undefined;
}

export interface Landing {
  readonly group: string | null;
  readonly index: number;
  /** From the slot the order alone gives to where it will lie: over a group's edge, or back. */
  readonly shift: number;
}

/** Pulled this far, a list goes over the edge it lies at (a press that shakes doesn't). */
export const OVER = 8;
/** Under a group's last list: 3 px to the next list in it, 10 px to what follows its card. */
const NEXT = 3;
const BELOW = 10;

export function sidebarDrop(
  items: readonly SidebarItem[],
  /** The dragged list, and the group it is in. */
  self: { readonly id: string; readonly group: string | null },
  /** The others, in the order shown. */
  others: readonly Spot[],
  hold: Hold,
): Landing {
  const previous = others[hold.index - 1];
  const next = others[hold.index];
  const listsOf = (group: string): string[] => {
    const found = items.find((item) => item.kind === 'group' && item.id === group);
    return found?.kind === 'group' ? found.lists.filter((list) => list !== self.id) : [];
  };
  if (next?.kind === 'list' && next.group)
    return { group: next.group, index: listsOf(next.group).indexOf(next.key), shift: 0 };
  const tops = items.filter((item) => item.id !== self.id);
  const at = next ? tops.findIndex((item) => item.id === next.key) : -1;
  const outside = { group: null, index: at < 0 ? tops.length : at };
  // Not at the end of an open group: there is only one place.
  if (!previous?.group || !previous.open) return { ...outside, shift: 0 };
  const inside = { group: previous.group, index: listsOf(previous.group).length };
  const step = BELOW - NEXT;
  if (hold.home)
    return self.group === null
      ? hold.by < -OVER
        ? { ...inside, shift: -step }
        : { ...outside, shift: 0 }
      : hold.by > OVER
        ? { ...outside, shift: step }
        : { ...inside, shift: 0 };
  const joins = hold.edge < (hold.above?.bottom ?? 0) + BELOW / 2;
  // On the way down it follows the last list; on the way up it takes the place of what follows.
  return hold.by > 0
    ? { ...(joins ? inside : outside), shift: joins ? 0 : step }
    : { ...(joins ? inside : outside), shift: joins ? -step : 0 };
}
