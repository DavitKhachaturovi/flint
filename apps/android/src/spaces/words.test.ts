import { describe, expect, it } from 'vitest';
import type { SpaceView } from './spaces';
import { leaveLabel, leaveWords, spaceLetter, spaceLine, switcherLine, withPeople } from './words';

const space = (change: Partial<SpaceView> = {}): SpaceView => ({
  id: 'home',
  name: 'Home',
  account: 'google:alex@example.com',
  people: ['Sam'],
  members: [],
  owned: false,
  ended: null,
  conflicts: 0,
  status: { space: 'home', phase: 'synced', problem: null, lastSync: 1_000 },
  ...change,
});

describe('spaces in words (SPACE-11)', () => {
  it('says who is in it', () => {
    expect(withPeople([])).toBe('Only you');
    expect(withPeople(['Sam'])).toBe('With Sam');
    expect(withPeople(['Alex', 'Nino'])).toBe('With Alex and Nino');
  });

  it('gives a space its letter', () => {
    expect(spaceLetter(' unicorn')).toBe('U');
    expect(spaceLetter('სახლი')).toBe('ს');
    expect(spaceLetter('')).toBe('?');
  });

  it('says how its sync is', () => {
    expect(spaceLine(space(), 2_000)).toBe('With Sam · synced just now');
    expect(spaceLine(space({ status: null }), 2_000)).toBe('With Sam · not syncing');
    expect(spaceLine(space({ account: null, people: [] }), 2_000)).toBe(
      'Only you · only on this phone',
    );
  });

  it('says where it is, or that something is wrong', () => {
    expect(switcherLine(space())).toBe('With Sam · Google Drive');
    expect(
      switcherLine(
        space({ status: { space: 'home', phase: 'attention', problem: 'x', lastSync: null } }),
      ),
    ).toBe('With Sam · needs attention');
  });
});

describe('leaving in words (SPACE-08, D-227)', () => {
  const keeps = (view: SpaceView): string[] => leaveWords(view).choices.map(({ keep }) => keep);
  const all = (view: SpaceView): string => JSON.stringify(leaveWords(view));

  it('of someone else’s space, touches only this phone', () => {
    const view = space({ members: [{ name: 'Sam', address: 'sam@example.com', owner: true }] });
    expect(leaveLabel(view)).toBe('Leave Home…');
    expect(keeps(view)).toEqual(['space', 'personal', 'remove']);
    expect(all(view)).toContain('Sam keeps it as it is; its files stay in Sam’s Google Drive.');
    expect(all(view)).not.toMatch(/for everyone/);
  });

  it('of one you made, offers this phone only first, and says who loses it otherwise', () => {
    const view = space({ owned: true, people: ['Nino', 'Sam'] });
    expect(keeps(view)).toEqual(['here', 'space', 'personal', 'remove']);
    expect(leaveWords(view).choices[3]).toMatchObject({ action: 'End Home for everyone' });
    expect(all(view)).toContain('Nino, Sam and your other devices keep copies');
    expect(all(space({ owned: true, people: [] }))).not.toMatch(/for everyone/);
  });

  it('of one that is only here, or ended, asks about this copy alone', () => {
    for (const view of [
      space({ account: null, status: null }),
      space({ ended: { at: '2026-03-10T09:00:00.000Z', by: 'Sam' }, status: null }),
    ]) {
      expect(leaveLabel(view)).toBe('Remove Home…');
      // Keeping it is never called removing it.
      expect(leaveWords(view).choices.find(({ keep }) => keep === 'space')?.action).toBe(
        view.account === null ? undefined : 'Keep Home',
      );
      expect(keeps(view)).toEqual([
        ...(view.account === null ? [] : ['space']),
        'personal',
        'remove',
      ]);
    }
  });
});
