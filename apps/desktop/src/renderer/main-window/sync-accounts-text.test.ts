import { describe, expect, it } from 'vitest';
import type { AccountView, ListSummary, SpaceView } from '../../shared/ipc.js';
import type { SyncStatusView } from '../../shared/sync.js';
import {
  accountsAt,
  movingText,
  whenMoved,
  goesOn,
  inOrder,
  nameList,
  ownLists,
  pausedText,
  personalNote,
  sameAddress,
  sharedNow,
  spacesWith,
  usedFor,
} from './sync-accounts-text.js';

const account = (patch: Partial<AccountView> = {}): AccountView => ({
  key: 'you@example.com',
  email: 'you@example.com',
  provider: 'google',
  personal: false,
  signedOut: false,
  folderOnly: false,
  spaces: [],
  ...patch,
});
const space = (name: string, patch: Partial<SpaceView> = {}): SpaceView => ({
  id: name,
  name,
  kind: 'people',
  account: 'you@example.com',
  ...patch,
});
const list = (id: string, patch: Partial<ListSummary> = {}): ListSummary => ({
  id,
  name: id,
  mode: 'tasks',
  open: 0,
  inbox: false,
  ...patch,
});
const sync = (patch: Partial<SyncStatusView> = {}): SyncStatusView => ({
  phase: 'synced',
  provider: 'google',
  moving: null,
  moved: null,
  switchError: null,
  switchOther: false,
  signing: null,
  left: null,
  email: 'you@example.com',
  lastSync: null,
  folderId: null,
  folderPath: null,
  mode: 'chosen',
  synced: [],
  syncedGroups: [],
  notices: [],
  problem: null,
  conflicts: [],
  remoteOnly: [],
  remoteGroups: [],
  linked: {},
  device: 'PC',
  connectError: null,
  devices: [],
  newer: [],
  ...patch,
});

describe('Sync & accounts: what an account is used for (SPACE-10)', () => {
  it('names your own lists and the spaces, the long list cut off', () => {
    expect(usedFor(true, ['Home'])).toBe('Syncs your own lists and the space Home.');
    expect(usedFor(true, [])).toBe('Syncs your own lists.');
    expect(usedFor(false, ['Home', 'Unicorn'])).toBe('Syncs the spaces Home and Unicorn.');
    expect(usedFor(false, ['A', 'B', 'C', 'D', 'E'])).toBe('Syncs the spaces A, B, C and 2 more.');
    expect(usedFor(false, [])).toBe('Not used yet.');
    expect(nameList(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('one address with both providers: each has its own spaces; an ended one counts for neither', () => {
    const spaces = [
      space('Home'),
      space('Unicorn', { provider: 'microsoft', account: 'You@Example.com' }),
      space('Old', { ended: { at: '2026-03-09', by: 'Alex' } }),
      { id: 'personal', name: 'Personal', kind: 'personal' } as const,
    ];
    const microsoft = account({ key: 'microsoft:you@example.com', provider: 'microsoft' });
    expect(spacesWith(account(), spaces).map((each) => each.name)).toEqual(['Home']);
    expect(spacesWith(microsoft, spaces).map((each) => each.name)).toEqual(['Unicorn']);
    expect(sameAddress([account(), microsoft])).toBe(true);
    const own = account({ key: 'z', email: 'z@example.com', personal: true });
    expect(inOrder([microsoft, account(), own])).toEqual([own, account(), microsoft]);
    expect(sameAddress([account(), account({ email: 'alex@example.com' })])).toBe(false);
  });
});

describe('Sync & accounts: your own lists (SYNC-01)', () => {
  const lists = [
    list('inbox'),
    list('backend'),
    list('ideas', { mode: 'note' }),
    list('chores', { space: 'home' }),
  ];

  it('counts Personal’s lists and notes only', () => {
    const own = ownLists(sync({ synced: ['inbox', 'ideas', 'chores'] }), lists);
    expect(own).toEqual({ synced: '2 lists and notes', syncing: 2, staying: 1 });
    expect(personalNote(sync(), own, true)).toBe(
      'Only you. 2 lists and notes sync to your devices; 1 stays on this PC.',
    );
  });

  it('says one, none, all, off and paused', () => {
    const says = (synced: string[], patch: Partial<SyncStatusView> = {}, on = true): string => {
      const status = sync({ synced, ...patch });
      return personalNote(status, ownLists(status, lists), on);
    };
    expect(says(['ideas'])).toBe('Only you. 1 note syncs to your devices; 2 stay on this PC.');
    expect(says([])).toBe('Only you. Nothing syncs to your devices yet.');
    expect(says(['inbox', 'backend', 'ideas'])).toBe(
      'Only you. 3 lists and notes sync to your devices.',
    );
    expect(says([], {}, false)).toBe('Only you, on this PC.');
    expect(says([], { problem: { kind: 'auth', message: 'Sign in again' } })).toBe(
      'Only you. Sync is paused.',
    );
  });

  it('names who the shared spaces are with, and what goes on without your own lists', () => {
    expect(sharedNow([{ name: 'Home', with: ['Sam'] }])).toBe('Home with Sam');
    expect(
      sharedNow([
        { name: 'Home', with: [] },
        { name: 'Unicorn', with: ['Alex', 'Nino'] },
        { name: 'Trip', with: ['Sam'] },
        { name: 'Band', with: ['Sam'] },
      ]),
    ).toBe('Home, Unicorn with Alex and Nino, Trip with Sam, and 1 more');
    expect(goesOn(['Home'])).toBe('Home goes on syncing.');
    expect(goesOn(['Home', 'Work'])).toBe('Home and Work go on syncing.');
  });
});

describe('from one place to the other (D-197)', () => {
  it('says that this PC pauses, and who moved your lists when it is known (D-222)', () => {
    expect(pausedText({ provider: 'microsoft', device: 'LAPTOP' })).toBe(
      'Your lists moved to OneDrive on LAPTOP. This PC is paused.',
    );
    expect(pausedText({ provider: 'google', device: '' })).toBe(
      'Your lists moved to Google Drive. This PC is paused.',
    );
  });

  const at = (day: number, hour: number, minute = 0, year = 2026): number =>
    new Date(year, 2, day, hour, minute).getTime();

  it('when your lists moved: today by the clock, else by the day', () => {
    expect(whenMoved(at(10, 9, 5), at(10, 18))).toBe('today at 09:05');
    expect(whenMoved(at(3, 23), at(10, 18))).toBe('on 3 March');
    expect(whenMoved(at(3, 23, 0, 2025), at(10, 18))).toBe('on 3 March 2025');
  });

  it('how far a move is, and why it waits', () => {
    const moving = { to: 'microsoft' as const, done: 0, total: 0, settled: false, waits: null };
    expect(movingText(moving)).toBe('Moving to OneDrive…');
    expect(movingText({ ...moving, done: 4, total: 9 })).toBe(
      'Moving to OneDrive: 4 of 9 files copied.',
    );
    expect(movingText({ ...moving, to: 'google', waits: 'Google Drive can’t be reached.' })).toBe(
      'Moving to Google Drive waits: Google Drive can’t be reached.',
    );
  });

  it('offers a place’s accounts that work, the one your lists have first', () => {
    const accounts = [
      account({ key: 'microsoft:b@example.com', email: 'b@example.com', provider: 'microsoft' }),
      account({ key: 'microsoft:a@example.com', email: 'a@example.com', provider: 'microsoft' }),
      account({
        key: 'microsoft:c@example.com',
        email: 'c@example.com',
        provider: 'microsoft',
        signedOut: true,
      }),
      account({ key: 'g@example.com', email: 'g@example.com' }),
    ];
    expect(accountsAt(accounts, 'microsoft').map((each) => each.email)).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
    expect(accountsAt(accounts, 'google')).toHaveLength(1);
  });
});
