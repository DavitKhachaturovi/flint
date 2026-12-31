import { readAccountKey } from '@flint/core/space-sync';
import { DRIVE_NAMES } from '../sync/service';
import { ago, join } from '../sync/words';
import type { LeaveKeep, SpaceView } from './spaces';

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
export function spaceState({ account, status, ended }: SpaceView, now: number): string {
  if (ended !== null) return ended.by === null ? 'its files are gone' : 'no longer shared with you';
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

const conflictsOf = ({ conflicts }: SpaceView): string =>
  conflicts === 1 ? '1 conflict' : `${conflicts} conflicts`;

/** In the switcher: who is in it, and where it is, or that something is wrong. */
export const switcherLine = (space: SpaceView): string =>
  `${withPeople(space.people)} · ${
    space.status?.phase === 'attention'
      ? 'needs attention'
      : space.conflicts > 0
        ? conflictsOf(space)
        : space.ended !== null
          ? 'no longer syncs'
          : space.account === null
            ? 'only on this phone'
            : driveOf(space.account)
  }`;

/** Whether it is only here now: never synced, or ended. */
const onlyHere = ({ account, ended }: SpaceView): boolean => account === null || ended !== null;

export const leaveLabel = (space: SpaceView): string =>
  onlyHere(space) ? `Remove ${space.name}…` : `Leave ${space.name}…`;

export interface LeaveWords {
  readonly title: string;
  readonly facts: readonly {
    readonly icon: 'person' | 'folder' | 'cloud';
    readonly text: string;
  }[];
  readonly choices: readonly {
    readonly keep: LeaveKeep;
    readonly name: string;
    readonly detail: string;
    /** The button that does it. */
    readonly action: string;
  }[];
}

/** What leaving a space means, for whom, and what can become of the copy here (SPACE-08, D-227). */
export function leaveWords(space: SpaceView): LeaveWords {
  const { name, people, owned, account } = space;
  const drive = account === null ? '' : driveOf(account);
  const trash = drive === 'OneDrive' ? 'OneDrive’s recycle bin' : 'Drive’s trash';
  const holder = space.members.find((member) => member.owner)?.name;
  const mine = 'Its lists and notes move to Personal.';
  const bin = 'Its lists and notes go to Trash here, for 30 days.';
  const own = 'Only on this phone, with all its lists and notes. You can sync or share it later.';
  const both = (action: string): LeaveWords['choices'] => [
    ...(account === null
      ? []
      : [
          {
            keep: 'space',
            name: 'Keep it as my own space',
            detail: own,
            action: onlyHere(space) ? `Keep ${name}` : action,
          } as const,
        ]),
    { keep: 'personal', name: 'Move its lists to Personal', detail: mine, action },
    { keep: 'remove', name: 'Remove it from this phone', detail: bin, action },
  ];
  if (onlyHere(space))
    return {
      title:
        space.ended === null
          ? `Remove “${name}” from this phone?`
          : `What about your copy of “${name}”?`,
      facts: [
        {
          icon: 'folder',
          text:
            space.ended === null
              ? `${name} is only on this phone.`
              : `${name} no longer syncs, so this touches only your copy.`,
        },
      ],
      choices: both(`Remove ${name}`),
    };
  if (owned) {
    const alone = people.length === 0;
    const others = alone ? 'Your other devices' : join([...people, 'your other devices']);
    const copies = `${others} keep copies that no longer sync.`;
    const end = alone ? `End ${name}` : `End ${name} for everyone`;
    return {
      title: `Leave “${name}”?`,
      facts: [
        {
          icon: alone ? 'cloud' : 'person',
          text: alone
            ? `${name} is on your devices, through your ${drive}.`
            : `You made it, so its files are in your ${drive}. ${join(people)} ${people.length === 1 ? 'is' : 'are'} in it.`,
        },
      ],
      choices: [
        {
          keep: 'here',
          name: 'Only from this phone',
          detail: `It goes on everywhere else, and you can add it here again. ${bin}`,
          action: 'Remove it from this phone',
        },
        {
          keep: 'space',
          name: alone ? 'End it, and keep it only here' : 'End it for everyone, and keep it',
          detail: `It stays as a space of your own, only on this phone. Its files go to ${trash}. ${copies}`,
          action: end,
        },
        {
          keep: 'personal',
          name: alone ? 'End it, and keep its lists' : 'End it for everyone, and keep its lists',
          detail: `They move to Personal. Its files go to ${trash}. ${copies}`,
          action: end,
        },
        {
          keep: 'remove',
          name: alone ? 'End it on all my devices' : 'End it for everyone',
          detail: `Its files go to ${trash}, and its lists to Trash here. ${copies}`,
          action: end,
        },
      ],
    };
  }
  return {
    title: `Leave “${name}”?`,
    facts: [
      {
        icon: 'person',
        text: `It stops syncing on this phone. ${people.length > 0 ? join(people) : 'The others'} ${people.length === 1 ? 'keeps' : 'keep'} it as it is; its files stay in ${holder === undefined ? 'its owner’s' : `${holder}’s`} ${drive}.`,
      },
    ],
    choices: both(`Leave ${name}`),
  };
}
