/**
 * Which list is being typed in (docs/04 §7): a sync leaves it alone until a moment after the last
 * key, so a merge never lands under unsaved typing.
 */
const QUIET_MS = 3_000;
let last: { readonly listId: string; readonly at: number } | null = null;

export function typingIn(listId: string | null): void {
  if (listId !== null) last = { listId, at: Date.now() };
}

export const isTypedIn = (listId: string): boolean =>
  last?.listId === listId && Date.now() - last.at < QUIET_MS;
