import { describe, expect, it } from 'vitest';
import type { SyncView } from './service';
import { ago, countsLine, explanation, pausedText, stateLine } from './words';

const NOW = new Date(2026, 2, 10, 11, 20).getTime();
const view = (change: Partial<SyncView>): SyncView => ({
  phase: 'synced',
  provider: 'google',
  signingAt: null,
  moving: null,
  switchError: null,
  switchOther: false,
  leftOther: false,
  email: 'alex@example.com',
  lastSync: NOW - 120_000,
  folderPath: 'My Drive › Flint',
  mode: 'chosen',
  synced: ['a', 'b', 'c'],
  syncedGroups: ['g-1'],
  chosen: [],
  notices: [],
  problem: null,
  conflicts: {},
  remoteOnly: [],
  remoteGroups: [],
  moved: null,
  devices: [],
  connectError: null,
  ...change,
});

describe('sync in words (MOB-13)', () => {
  it('says how long ago', () => {
    expect(ago(NOW - 20_000, NOW)).toBe('just now');
    expect(ago(NOW - 59 * 60_000, NOW)).toBe('59 min ago');
    expect(ago(NOW - 5 * 3_600_000, NOW)).toBe('5 h ago');
    expect(ago(NOW - 3 * 86_400_000, NOW)).toBe('on 7 Mar');
  });

  it('says the state in one line, calmly where asked', () => {
    expect(stateLine(view({}), NOW)).toBe('Synced 2 min ago');
    expect(stateLine(view({ phase: 'syncing' }), NOW)).toBe('Syncing…');
    expect(stateLine(view({ phase: 'syncing' }), NOW, true)).toBe('Synced 2 min ago');
    expect(stateLine(view({ phase: 'offline' }), NOW)).toContain('Offline');
  });

  it('names the place, and says how a move goes (D-223)', () => {
    const moving = { to: 'microsoft' as const, done: 0, total: 0, settled: false, waits: null };
    const move = view({ phase: 'moving', moving });
    expect(stateLine(move, NOW)).toBe('Moving to OneDrive…');
    expect(explanation(move)).toBe('Getting ready…');
    expect(explanation({ ...move, moving: { ...moving, done: 4, total: 9 } })).toBe(
      '4 of 9 files copied.',
    );
    expect(
      explanation({ ...move, moving: { ...moving, waits: 'OneDrive can’t be reached.' } }),
    ).toBe('OneDrive can’t be reached. Flint tries again by itself.');
    expect(stateLine(view({ phase: 'signing-in', signingAt: 'microsoft' }), NOW)).toBe(
      'Waiting for Microsoft…',
    );
    const gone = view({
      phase: 'moved',
      moved: {
        id: 'm',
        provider: 'microsoft',
        account: 'a',
        folder: 'f',
        device: 'DESKTOP',
        at: 1,
      },
    });
    expect(stateLine(gone, NOW)).toBe('Paused: your lists moved to OneDrive');
    expect(explanation(gone)).toContain('DESKTOP');
    expect(pausedText({ provider: 'microsoft', device: 'DESKTOP' })).toBe(
      'Your lists moved to OneDrive on DESKTOP. Sync is paused here.',
    );
    expect(pausedText({ provider: 'google', device: '' })).toBe(
      'Your lists moved to Google Drive. Sync is paused here.',
    );
  });

  it('counts what syncs, and names what waits in a full Drive', () => {
    const lists = [
      { id: 'a', mode: 'tasks' as const },
      { id: 'b', mode: 'note' as const },
      { id: 'c', mode: 'tasks' as const },
      { id: 'd', mode: 'note' as const },
    ];
    expect(countsLine(view({}), lists)).toBe('2 lists, 1 note and 1 group');
    expect(countsLine(view({ synced: [], syncedGroups: [] }), lists)).toBe('Nothing yet');
    const full = view({
      phase: 'attention',
      problem: {
        kind: 'quota',
        message: 'Google Drive is full',
        files: [{ name: 'a.png', size: 1 }],
        waiting: [
          { listId: 'a', name: 'Groceries' },
          { listId: 'b', name: 'Trip' },
        ],
      },
    });
    expect(explanation(full)).toMatch(/^Not syncing: Groceries, Trip and 1 attachment\./);
  });
});
