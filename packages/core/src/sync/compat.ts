/**
 * `compat.json` in a place's bookkeeping (SYNC-02, D-166, docs/04 §7): what the place needs from a
 * Flint, who syncs with it, and (D-197) whether your lists have moved elsewhere or are on their way.
 */

/**
 * The highest sync version (the layout of a place's folder) this code handles. 2: a place your lists
 * moved away from. It is written only there, to stop a Flint from before D-197, which would go on
 * alone; a place in use stays at 1.
 */
export const SYNC_VERSION = 2;

/** The app a device runs, as recorded in `compat.json`. */
export interface SyncApp {
  /** `Flint` (Windows) or `Flint for Android`. */
  readonly name: string;
  readonly version: string;
}

/** Where your own lists can live: one place at a time. */
export interface MovePlace {
  readonly provider: 'google' | 'microsoft';
  /** The account's address. */
  readonly account: string;
}

/** Your lists moved from here. */
export interface Moved extends MovePlace {
  /** Their folder there. */
  readonly folder: string;
  readonly at: number;
  /** The device that moved them. */
  readonly device: string;
}

export interface CompatFile {
  flint: 1;
  sync: number;
  raisedBy?: { device: string; app: string; version: string } | null;
  devices: Record<string, { app: string; version: string; sync: number; seen: string }>;
  moved?: Moved | null;
  /** Lists are being copied here: no device uses the place yet. `was`: its mark until then. */
  filling?: { readonly device: string; readonly at: number; readonly was?: Moved | null } | null;
}

/** The mark of a place your lists moved away from; null when there is none (or it isn't one). */
export function readMoved(compat: Partial<CompatFile> | null): Moved | null {
  const value = compat?.moved as Partial<Moved> | null | undefined;
  if (!value || typeof value !== 'object') return null;
  const { provider, account, folder, at, device } = value;
  if (provider !== 'google' && provider !== 'microsoft') return null;
  if (typeof account !== 'string' || typeof folder !== 'string') return null;
  return {
    provider,
    account,
    folder,
    at: typeof at === 'number' ? at : 0,
    device: typeof device === 'string' ? device : '',
  };
}
