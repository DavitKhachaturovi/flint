import { describe, expect, it } from 'vitest';
import type { SyncView } from './service';
import { ago, countsLine, explanation, stateLine } from './words';

const NOW = new Date(2026, 2, 10, 11, 20).getTime();
const view = (change: Partial<SyncView>): SyncView => ({
  phase: 'synced',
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
