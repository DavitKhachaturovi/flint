import type { Moved } from '@flint/core/sync';
import { DRIVE_NAMES, type SyncProvider, type SyncView } from './service';

/** Sync in words (SYNC-01, MOB-13), for every screen that says how it is. */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const date = new Date(at);
  return `on ${date.getDate()} ${MONTHS[date.getMonth()] ?? ''}`;
}

/** Whose sign-in it is. */
export const COMPANY: Readonly<Record<SyncProvider, string>> = {
  google: 'Google',
  microsoft: 'Microsoft',
};

export const otherPlace = (provider: SyncProvider): SyncProvider =>
  provider === 'google' ? 'microsoft' : 'google';

export type SyncMark = 'ok' | 'busy' | 'offline' | 'alert' | 'none' | 'wait';

/** `waits`: for Wi-Fi (D-224 Q3); what is wrong is said before that. */
export const markOf = ({ phase }: Pick<SyncView, 'phase'>, waits = false): SyncMark =>
  waits && (phase === 'synced' || phase === 'offline' || phase === 'syncing')
    ? 'wait'
    : phase === 'synced'
      ? 'ok'
      : phase === 'syncing' || phase === 'signing-in' || phase === 'moving'
        ? 'busy'
        : phase === 'offline'
          ? 'offline'
          : phase === 'disconnected'
            ? 'none'
            : 'alert';

/** One line; `calm`: without "Syncing…", where a word that comes and goes would only distract. */
export function stateLine(view: SyncView, now: number, calm = false): string {
  const last = view.lastSync === null ? 'Not synced yet' : `Synced ${ago(view.lastSync, now)}`;
  switch (view.phase) {
    case 'disconnected':
      return 'Not syncing';
    case 'signing-in':
      return `Waiting for ${COMPANY[view.signingAt ?? view.provider]}…`;
    case 'setup':
      return 'Choose what syncs';
    case 'synced':
      return last;
    case 'syncing':
      return calm && view.lastSync !== null ? last : 'Syncing…';
    case 'moving':
      return `Moving to ${DRIVE_NAMES[view.moving?.to ?? otherPlace(view.provider)]}…`;
    case 'offline':
      return 'Offline · changes sync when you’re back';
    case 'moved':
      return `Paused: your lists moved to ${DRIVE_NAMES[view.moved?.provider ?? otherPlace(view.provider)]}`;
    case 'attention':
      return view.problem?.message ?? 'Needs attention';
  }
}

const some = (count: number, one: string): string[] =>
  count === 0 ? [] : [`${count} ${one}${count === 1 ? '' : 's'}`];

export function join(parts: readonly string[]): string {
  return parts.length < 2
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
}

/** "4 lists, 2 notes and 1 group". */
export function countsLine(
  view: Pick<SyncView, 'synced' | 'syncedGroups'>,
  lists: readonly { readonly id: string; readonly mode: 'tasks' | 'note' }[],
): string {
  const synced = lists.filter(({ id }) => view.synced.includes(id));
  const notes = synced.filter(({ mode }) => mode === 'note').length;
  const words = [
    ...some(synced.length - notes, 'list'),
    ...some(notes, 'note'),
    ...some(view.syncedGroups.length, 'group'),
  ];
  return words.length === 0 ? 'Nothing yet' : join(words);
}

/** The message as this phone pauses because another device moved your lists (D-222). */
export function pausedText({ provider, device }: Pick<Moved, 'provider' | 'device'>): string {
  const by = device === '' ? '' : ` on ${device}`;
  return `Your lists moved to ${DRIVE_NAMES[provider]}${by}. Sync is paused here.`;
}

/** What to do about it, in a sentence; null when the line says it all. */
export function explanation(view: SyncView): string | null {
  const { problem, moved } = view;
  if (view.switchError !== null) return view.switchError;
  if (view.moving) {
    const { done, total, waits } = view.moving;
    if (waits !== null) return `${waits} Flint tries again by itself.`;
    return total === 0 ? 'Getting ready…' : `${done} of ${total} files copied.`;
  }
  if (view.phase === 'moved' && moved)
    return `They moved on ${moved.device}. What you change here waits, and goes along when you switch this phone too.`;
  switch (problem?.kind) {
    case 'auth':
      return `${COMPANY[view.provider]} needs you to sign in again. What you change until then syncs afterwards.`;
    case 'folder-gone':
      return `Restore it in ${DRIVE_NAMES[view.provider]}, or start a new folder with what syncs on this phone. Nothing here was changed.`;
    case 'quota': {
      const names = problem.waiting.map(({ name }) => name);
      const files = some(problem.files.length, 'attachment');
      return `Not syncing: ${join([...names.slice(0, 4), ...some(Math.max(0, names.length - 4), 'other'), ...files]) || 'new files'}. They’re safe on this phone and will sync by themselves once there’s room.`;
    }
    case 'update':
      return 'Another device uses a newer Flint. Your lists are safe on both; they sync again once Flint is updated here.';
    case 'filling':
      return 'Sync goes on by itself when it is done.';
    case 'error':
      return 'Flint tries again by itself. Nothing here was changed.';
    case undefined:
      return null;
  }
}
