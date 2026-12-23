/**
 * What Settings → Sync & accounts and its questions say (SYNC-01, SPACE-10; mockup 19), apart from
 * the components so it is tested on its own.
 */
import type { AccountView, ListSummary, SpaceView } from '../../shared/ipc.js';
import { providerOf } from '../../shared/providers.js';
import type { SyncStatusView } from '../../shared/sync.js';

/** "Google · you@example.com". */
export const accountLabel = (account: Pick<AccountView, 'provider' | 'email'>): string =>
  `${providerOf(account).account} · ${account.email}`;

/** "Home", "Home and Work", "Home, Work and Trip"; past `most`: "Home, Work, Trip and 2 more". */
export function nameList(names: readonly string[], most = 3): string {
  const shown =
    names.length > most ? [...names.slice(0, most), `${names.length - most} more`] : names;
  return shown.length < 2
    ? shown.join('')
    : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`;
}

/** The spaces that sync with an account (one address can be a Google and a Microsoft account). */
export function spacesWith(account: AccountView, spaces: readonly SpaceView[]): SpaceView[] {
  const email = account.email.toLowerCase();
  return spaces.filter(
    (space) =>
      !space.ended &&
      space.account?.toLowerCase() === email &&
      (space.provider ?? 'google') === account.provider,
  );
}

/** An account's one line: "Syncs your own lists and the space Home." */
export function usedFor(personal: boolean, spaces: readonly string[], most = 3): string {
  const parts = [
    ...(personal ? ['your own lists'] : []),
    ...(spaces.length > 0
      ? [`the ${spaces.length === 1 ? 'space' : 'spaces'} ${nameList(spaces, most)}`]
      : []),
  ];
  return parts.length > 0 ? `Syncs ${parts.join(' and ')}.` : 'Not used yet.';
}

/** "6 lists and notes", "1 list", "2 notes". */
export function countText(lists: number, notes: number): string {
  const all = lists + notes;
  if (lists > 0 && notes > 0) return `${all} lists and notes`;
  if (notes > 0) return `${notes} ${notes === 1 ? 'note' : 'notes'}`;
  return `${lists} ${lists === 1 ? 'list' : 'lists'}`;
}

/** Your own lists and notes (Personal's) that sync, and those that stay on this PC. */
export function ownLists(
  sync: SyncStatusView,
  lists: readonly ListSummary[],
): { readonly synced: string; readonly syncing: number; readonly staying: number } {
  const own = lists.filter((list) => list.space === undefined);
  const synced = own.filter((list) => sync.synced.includes(list.id));
  const tasks = synced.filter((list) => list.mode === 'tasks').length;
  return {
    synced: countText(tasks, synced.length - tasks),
    syncing: synced.length,
    staying: own.length - synced.length,
  };
}

/** Whether Google asks for your own lists' account to be signed in again. */
export const isPaused = (sync: SyncStatusView): boolean => sync.problem?.kind === 'auth';

/** Settings → Spaces' line for Personal. */
export function personalNote(
  sync: SyncStatusView,
  own: ReturnType<typeof ownLists>,
  connected: boolean,
): string {
  if (isPaused(sync)) return 'Only you. Sync is paused.';
  if (!connected) return 'Only you, on this PC.';
  if (own.syncing === 0) return 'Only you. Nothing syncs to your devices yet.';
  const verb = own.syncing === 1 ? 'syncs' : 'sync';
  const rest = own.staying;
  return `Only you. ${own.synced} ${verb} to your devices${
    rest > 0 ? `; ${rest} ${rest === 1 ? 'stays' : 'stay'} on this PC` : ''
  }.`;
}

/** "Home with Sam, Unicorn with Alex and Nino" (the shared spaces, in Share lists with people). */
export function sharedNow(
  shared: readonly { readonly name: string; readonly with: readonly string[] }[],
  most = 3,
): string {
  const parts = shared
    .slice(0, most)
    .map((space) =>
      space.with.length > 0 ? `${space.name} with ${nameList(space.with, 3)}` : space.name,
    );
  if (shared.length > most) parts.push(`and ${shared.length - most} more`);
  return parts.join(', ');
}

/** An address connected with both Google and Microsoft: said once, above the accounts. */
export function sameAddress(accounts: readonly AccountView[]): boolean {
  const seen = new Set<string>();
  return accounts.some((account) => {
    const email = account.email.toLowerCase();
    if (seen.has(email)) return true;
    seen.add(email);
    return false;
  });
}

/** "Home goes on syncing.", "Home and Work go on syncing." */
export const goesOn = (spaces: readonly string[]): string =>
  `${nameList(spaces)} ${spaces.length === 1 ? 'goes' : 'go'} on syncing.`;

/** Your own lists' account first, then by address; one address with both providers: Google's first. */
export const inOrder = (accounts: readonly AccountView[]): AccountView[] =>
  [...accounts].sort(
    (a, b) =>
      Number(b.personal) - Number(a.personal) ||
      a.email.localeCompare(b.email) ||
      a.provider.localeCompare(b.provider),
  );
