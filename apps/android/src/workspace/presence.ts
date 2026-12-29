/** One of a list's things on screen, or one that is on its way out (D-89, D-218). */
export interface Shown<T> {
  readonly item: T;
  /** False: gone from the list, still on screen until its movement ends. */
  readonly on: boolean;
  /** It came just now, so it moves in; not what was there when the list was first shown. */
  readonly fresh: boolean;
}

/** More than this at once is another list, not a change to follow: it shows without moving. */
const FOLLOW = 12;

/**
 * What to show for `items` after `before`: what is gone stays where it was, after what stood before
 * it, until its movement ends; what comes back while leaving turns round.
 */
export function present<T extends { readonly id: string }>(
  before: readonly Shown<T>[] | null,
  items: readonly T[],
): readonly Shown<T>[] {
  if (before === null) return items.map((item) => ({ item, on: true, fresh: false }));
  const old = new Map(before.map((each) => [each.item.id, each]));
  const now = new Set(items.map(({ id }) => id));
  const come = items.filter(({ id }) => !old.has(id));
  const left = before.filter(({ item }) => !now.has(item.id));
  const follow = come.length <= FOLLOW;
  const shown: Shown<T>[] = items.map((item) => ({
    item,
    on: true,
    fresh: old.get(item.id)?.fresh ?? follow,
  }));
  if (left.filter(({ on }) => on).length > FOLLOW) return shown;
  for (const each of left) {
    const at = before.indexOf(each);
    const above = before
      .slice(0, at)
      .findLast(({ item }) => shown.some((other) => other.item.id === item.id));
    const place = above ? shown.findIndex(({ item }) => item.id === above.item.id) + 1 : 0;
    shown.splice(place, 0, each.on ? { ...each, on: false } : each);
  }
  return shown;
}

/** Whether what stayed is in another order than before: only then do rows travel past each other. */
export function reordered(before: readonly string[], now: readonly string[]): boolean {
  const kept = new Set(now);
  const was = new Set(before);
  const old = before.filter((id) => kept.has(id));
  return now.filter((id) => was.has(id)).some((id, index) => id !== old[index]);
}
