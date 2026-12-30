/**
 * MOB-09: how a picture lies while it is zoomed, as plain sums (the gestures run them on the UI
 * thread). `x` and `y` are how far its middle is from the screen's.
 */
export interface Lie {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export const MOST = 6;
/** The fingers may go a little past both ends; it comes back when they let go. */
export const LEAST_HELD = 0.8;
export const MOST_HELD = MOST * 1.25;

/** The picture as it fits the screen; the whole screen until its size is known. */
export function fitted(screen: Size, picture: Size | null): Size {
  'worklet';
  if (!picture || picture.width <= 0 || picture.height <= 0) return screen;
  const by = Math.min(screen.width / picture.width, screen.height / picture.height);
  return { width: picture.width * by, height: picture.height * by };
}

/** Inside its edges: where the picture is larger than the screen it fills it, else it is centred. */
export function inside(lie: Lie, screen: Size, fit: Size): Lie {
  'worklet';
  const farX = Math.max(0, (fit.width * lie.scale - screen.width) / 2);
  const farY = Math.max(0, (fit.height * lie.scale - screen.height) / 2);
  return {
    scale: lie.scale,
    x: Math.min(farX, Math.max(-farX, lie.x)),
    y: Math.min(farY, Math.max(-farY, lie.y)),
  };
}

/** Zoomed to `scale`, what was under `from` now under `to` (points of the screen). */
export function zoomed(lie: Lie, scale: number, from: Point, to: Point, screen: Size): Lie {
  'worklet';
  const by = scale / lie.scale;
  return {
    scale,
    x: to.x - screen.width / 2 - (from.x - screen.width / 2 - lie.x) * by,
    y: to.y - screen.height / 2 - (from.y - screen.height / 2 - lie.y) * by,
  };
}
