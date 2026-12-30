import { describe, expect, it } from 'vitest';
import type { SpaceView } from './spaces';
import { spaceLetter, spaceLine, switcherLine, withPeople } from './words';

const space = (change: Partial<SpaceView> = {}): SpaceView => ({
  id: 'home',
  name: 'Home',
  account: 'google:alex@example.com',
  people: ['Sam'],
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
