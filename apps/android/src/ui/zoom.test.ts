import { describe, expect, it } from 'vitest';
import { fitted, inside, MOST, zoomed, type Lie, type Point } from './zoom';

const screen = { width: 400, height: 800 };
/** A wide picture: 400 × 300 on this screen, black above and below it. */
const fit = fitted(screen, { width: 4000, height: 3000 });
const rest: Lie = { scale: 1, x: 0, y: 0 };
/** What of the picture is under a point of the screen, from its middle, in its own size. */
const under = (lie: Lie, at: Point): Point => ({
  x: (at.x - screen.width / 2 - lie.x) / lie.scale,
  y: (at.y - screen.height / 2 - lie.y) / lie.scale,
});
const near = (one: Point, other: Point): void => {
  expect(one.x).toBeCloseTo(other.x, 6);
  expect(one.y).toBeCloseTo(other.y, 6);
};

describe('a picture under the fingers (MOB-09)', () => {
  it('fits the screen, or fills it until its size is known', () => {
    expect(fit).toEqual({ width: 400, height: 300 });
    expect(fitted(screen, null)).toEqual(screen);
    expect(fitted(screen, { width: 0, height: 0 })).toEqual(screen);
  });

  it('what is between the fingers stays there, also when they move while they pinch', () => {
    let lie = rest;
    let at: Point = { x: 260, y: 420 };
    const held = under(lie, at);
    for (let step = 1; step <= 20; step++) {
      const next = { x: at.x + 3, y: at.y - 2 };
      lie = zoomed(lie, 1 + step * 0.15, at, next, screen);
      at = next;
      near(under(lie, at), held);
    }
    // And back out again to where it began.
    for (let step = 19; step >= 0; step--) lie = zoomed(lie, 1 + step * 0.15, at, at, screen);
    near(under(lie, at), held);
  });

  it('it never shows more of the ground than it must: nothing is left to jump at the end', () => {
    // 2 × 300 is less than the screen's 800: in the middle, whatever the fingers do.
    expect(inside({ scale: 2, x: 500, y: 90 }, screen, fit)).toEqual({ scale: 2, x: 200, y: 0 });
    // 4 × 300 is more: its edge at the screen's edge.
    expect(inside({ scale: 4, x: -900, y: 900 }, screen, fit)).toEqual({
      scale: 4,
      x: -600,
      y: 200,
    });
    const lie = inside({ scale: MOST, x: 40, y: -30 }, screen, fit);
    expect(inside(lie, screen, fit)).toEqual(lie);
    expect(inside({ scale: 0.8, x: 30, y: 30 }, screen, fit)).toEqual({ scale: 0.8, x: 0, y: 0 });
  });
});
