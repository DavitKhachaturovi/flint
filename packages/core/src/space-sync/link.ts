import { readAccountKey } from './accounts.js';

/**
 * A space syncing with a provider on this device (`state.json`, docs/04 §9; Proposed fields): which
 * provider and account, the space's file there, and your `.flintmine` once found. A space without
 * one is on this device only. Keys this version doesn't know are kept.
 */
export interface SpaceLink {
  readonly space: string;
  readonly provider: string;
  /** The account's address. */
  readonly account: string;
  /** The `.flintspace` at the provider. */
  readonly fileId: string;
  /** Your `.flintmine` for it, in that account (SPACE-09). */
  readonly mineId?: string;
  /** The space's `.flintfiles` (its attachments), as `space.json` names it. */
  readonly filesId?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** A space's name for everyone, when it has another on this PC ("Home 2"); else null. */
export function sharedName(link: SpaceLink | null): string | null {
  const name = link?.extra?.['sharedName'];
  return typeof name === 'string' && name !== '' ? name : null;
}

/** Reads a link's file; null when it is none. */
export function readSpaceLink(space: string, text: string | null): SpaceLink | null {
  if (text === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const {
    flint: _flint,
    provider,
    account,
    fileId,
    mineId,
    filesId,
    ...extra
  } = data as Record<string, unknown>;
  void _flint;
  if (typeof provider !== 'string' || typeof account !== 'string' || typeof fileId !== 'string')
    return null;
  return {
    space,
    provider,
    account: readAccountKey(account).address,
    fileId,
    ...(typeof mineId === 'string' && { mineId }),
    ...(typeof filesId === 'string' && { filesId }),
    ...(Object.keys(extra).length > 0 && { extra }),
  };
}
