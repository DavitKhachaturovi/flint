import { readAccountKey } from '@flint/core/space-sync';
import { DRIVE_NAMES } from '../sync/service';
import { ago, join } from '../sync/words';
import type { SpaceView } from './spaces';

/** Spaces in words (SPACE-11, mockup 24). */

/** The first letter of a space's name, as on the PC (SPACE-03); Georgian has no capitals in use. */
export function spaceLetter(name: string): string {
  const first = [...name.trim()][0] ?? '?';
  return /\p{Script=Georgian}/u.test(first) ? first : first.toLocaleUpperCase();
}

export const withPeople = (names: readonly string[]): string =>
  names.length === 0 ? 'Only you' : `With ${join(names)}`;

export const driveOf = (account: string): string => DRIVE_NAMES[readAccountKey(account).provider];

/** How its sync is, in a few words; what is wrong is said whole elsewhere. */
export function spaceState({ account, status }: SpaceView, now: number): string {
  if (account === null) return 'only on this phone';
  switch (status?.phase) {
    case 'attention':
      return 'needs attention';
    case 'offline':
      return 'offline';
    case 'syncing':
    case 'synced':
      return status.lastSync === null ? 'syncing…' : `synced ${ago(status.lastSync, now)}`;
    case undefined:
      return 'not syncing';
  }
}

/** Under the title of Lists and Notes: who is in it, and how its sync is. */
export const spaceLine = (space: SpaceView, now: number): string =>
  `${withPeople(space.people)} · ${spaceState(space, now)}`;

/** In the switcher: who is in it, and where it is, or that something is wrong. */
export const switcherLine = (space: SpaceView): string =>
  `${withPeople(space.people)} · ${
    space.status?.phase === 'attention'
      ? 'needs attention'
      : space.account === null
        ? 'only on this phone'
        : driveOf(space.account)
  }`;
