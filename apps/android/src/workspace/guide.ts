/** Get started (MOB-12, D-233): what a new phone is shown once, in the order it is shown. */
export const GUIDE_POINTS = ['sync', 'write', 'typing', 'spaces'] as const;
export type GuidePoint = (typeof GUIDE_POINTS)[number];

/** Kept from the first-use screen on; a phone that had Flint before has none, and sees nothing. */
export interface Guide {
  readonly done: readonly GuidePoint[];
  readonly closed?: boolean;
}

export const NEW_GUIDE: Guide = { done: [] };

/** With what was done elsewhere in Flint: sync set up, the write bar or the tile added. */
export function guideNow(
  guide: Guide | null,
  now: { readonly synced: boolean; readonly placed: boolean },
): Guide | null {
  if (!guide) return null;
  const here = new Set(guide.done);
  if (now.synced) here.add('sync');
  if (now.placed) here.add('write');
  const done = GUIDE_POINTS.filter((point) => here.has(point));
  return done.length === guide.done.length ? guide : { ...guide, done };
}

export const withPoint = (guide: Guide, point: GuidePoint): Guide =>
  guide.done.includes(point)
    ? guide
    : {
        ...guide,
        done: GUIDE_POINTS.filter((each) => each === point || guide.done.includes(each)),
      };

/** Closed, or all of it done: it doesn't come back. */
export const isGuideOver = (guide: Guide | null): boolean =>
  !guide || guide.closed === true || guide.done.length >= GUIDE_POINTS.length;

/** The point that is open when nobody chose one: the first that isn't done. */
export const nextPoint = (guide: Guide): GuidePoint | null =>
  GUIDE_POINTS.find((point) => !guide.done.includes(point)) ?? null;
