import { describe, expect, it } from 'vitest';
import { settledPhase, shownPhase } from './steady.js';

type Phase = 'setup' | 'synced' | 'syncing' | 'offline' | 'attention' | 'moving';

/** What is shown through a row of phases, none of them slow. */
function shown(phases: readonly Phase[]): Phase[] {
  let settled: Phase | null = null;
  return phases.map((phase) => {
    settled = settledPhase(phase, settled);
    return shownPhase(phase, settled, false);
  });
}

describe('the sync cloud keeps still through short runs (SYNC-01, D-215)', () => {
  it('stays synced while the user types and every change goes up', () => {
    expect(shown(['synced', 'syncing', 'synced', 'syncing', 'synced'])).toEqual(
      Array<Phase>(5).fill('synced'),
    );
  });

  it('says at once what is wrong, and keeps saying it while it tries again', () => {
    expect(shown(['synced', 'syncing', 'offline', 'syncing', 'attention', 'syncing'])).toEqual([
      'synced',
      'synced',
      'offline',
      'offline',
      'attention',
      'attention',
    ]);
  });

  it('shows the first run, one after connecting, and a move at once', () => {
    expect(shown(['syncing', 'synced', 'setup', 'syncing', 'synced', 'moving'])).toEqual([
      'syncing',
      'synced',
      'setup',
      'syncing',
      'synced',
      'moving',
    ]);
  });

  it('shows a run that is slow', () => {
    expect(shownPhase<Phase>('syncing', 'synced', true)).toBe('syncing');
  });
});
