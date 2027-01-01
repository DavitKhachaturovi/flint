import { describe, expect, it } from 'vitest';

import { guideNow, isGuideOver, NEW_GUIDE, nextPoint, withPoint } from './guide';

const nothing = { synced: false, placed: false };

describe('Get started (MOB-12, D-233)', () => {
  it('is only for a phone that is new to Flint', () => {
    expect(guideNow(null, { synced: true, placed: true })).toBeNull();
    expect(isGuideOver(null)).toBe(true);
    expect(isGuideOver(guideNow(NEW_GUIDE, nothing))).toBe(false);
  });

  it('ticks what was done elsewhere in Flint, and keeps it ticked', () => {
    const synced = guideNow(NEW_GUIDE, { synced: true, placed: false });
    expect(synced?.done).toEqual(['sync']);
    expect(guideNow(synced, nothing)?.done).toEqual(['sync']);
    expect(guideNow(synced, { synced: true, placed: true })?.done).toEqual(['sync', 'write']);
    // Nothing new: the same one, so nothing is saved or drawn again.
    expect(guideNow(synced, { synced: true, placed: false })).toBe(synced);
  });

  it('opens the first point that is left, and is over after the fourth', () => {
    expect(nextPoint(NEW_GUIDE)).toBe('sync');
    let guide = withPoint(withPoint(NEW_GUIDE, 'spaces'), 'sync');
    expect(guide.done).toEqual(['sync', 'spaces']);
    expect(nextPoint(guide)).toBe('write');
    expect(withPoint(guide, 'sync')).toBe(guide);
    guide = withPoint(withPoint(guide, 'typing'), 'write');
    expect(nextPoint(guide)).toBeNull();
    expect(isGuideOver(guide)).toBe(true);
  });

  it('stays closed', () => {
    expect(isGuideOver({ done: ['sync'], closed: true })).toBe(true);
    const later = guideNow({ done: [], closed: true }, { synced: true, placed: false });
    expect(isGuideOver(later)).toBe(true);
  });
});
