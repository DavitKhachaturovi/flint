/**
 * Google Drive sync's per-PC state (`%APPDATA%\Flint\sync\state.json`, docs/04 §7, D-161). Plain
 * JSON; a missing or unreadable file is a new connection.
 */

import type { Drive, RemoteFile } from './drive.js';
import { readMoved, type Moved, type MovePlace } from './compat.js';
import type { Replaced, WriteMark } from './replaced.js';

export type SyncMode = 'everything' | 'chosen';

/**
 * The revision of a list whose place was changed and that wasn't synced there yet (D-197): its merge
 * base is from before anything written there.
 */
export const JUST_MOVED = 'moved';

export interface SyncedItem {
  readonly fileId: string;
  /**
   * The Drive file's revision when this PC last synced it. Empty: this PC's last write wasn't among
   * the file's versions yet. `JUST_MOVED`: not synced at this place yet.
   */
  readonly revision: string;
  /** Its name in Drive then (`Groceries.md` without `.md`). */
  readonly name: string;
  /** Its name on this PC then. */
  readonly localName: string;
  /** Deleted here, and its file is being put into Drive's trash: noted before, for a stop there. */
  readonly trashing?: boolean;
  /** Deleted on another device, and being put into Trash here: noted before, likewise. */
  readonly leaving?: boolean;
}

export interface LinkedFile {
  /** The PC whose Windows computer name had the file. */
  readonly device: string;
  readonly size: number;
}

export interface SyncedGroup {
  readonly id: string;
  readonly name: string;
  readonly lists: readonly string[];
}

/** A merged list being written here, noted until all lists of its merge are and their bases moved. */
export interface Landing {
  readonly listId: string;
  /** Its name here. */
  readonly name: string;
  /** What was here (null: nothing), and what is written over it. */
  readonly before: string | null;
  readonly text: string;
  /** Drive's copy merged into it, its base from then on, and its place in Drive (null: none yet). */
  readonly theirs: string | null;
  readonly item: Omit<SyncedItem, 'localName'> | null;
  /** The hash of its base until then: with any other one, the list was synced since. */
  readonly base: string | null;
  /**
   * It was written: anything else there now was typed since. False: it surely wasn't (`look`). Not
   * said: a stop came in between, and only its text can tell.
   */
  readonly written?: boolean;
  /** What it goes back to if a list of the merge leaves, when that isn't `before`. */
  readonly undo?: string | null;
  /** A list of the merge left: this is the way back, and no base moves after it. */
  readonly back?: boolean;
  /** Tasks that were in it here before the merge, once that is no longer told by `before`. */
  readonly had?: readonly string[];
}

/** A file copied to the new place, by its ID in the old one. */
export interface Copied {
  readonly kind: 'list' | 'attachment' | 'meta';
  readonly flintId: string;
  /** Its name and revision in the old place then. */
  readonly name: string;
  readonly revision: string;
  /** Its content's hash (lists and bookkeeping). */
  readonly hash: string | null;
  /** Its file in the new place. */
  readonly to: string;
}

/** D-197: this device is moving your own lists to another place (`move.ts`). */
export interface Moving {
  readonly id: string;
  readonly to: MovePlace;
  folderId: string | null;
  /** Whether the new place was free (new, or left before); false: another device syncs there. */
  mine: boolean | null;
  copied: Record<string, Copied>;
  /** The old place says that they moved: from here on it is only finished, never undone. */
  marked: boolean;
  /** Given up (cancelled, or it failed): what was copied is still to be taken away. */
  dropped?: boolean;
}

/** A place your lists were at before. */
export interface Left extends MovePlace {
  readonly at: number;
}

export interface SyncState {
  readonly flint: 1;
  /** The Drive folder's ID, null until the first sync made or found it. */
  folderId: string | null;
  folderPath: string | null;
  /** Null until What should sync? was answered (D-161). */
  mode: SyncMode | null;
  /** Chosen lists, notes and groups (by ID), under Chosen items. */
  chosen: string[];
  /** Lists and groups stopped on this PC: never downloaded here again (D-161 Q1). */
  stopped: string[];
  /** Synced lists and notes, by list ID. */
  items: Record<string, SyncedItem>;
  /** Attachments known in Drive, by name: the file's ID and revision. */
  attachments: Record<string, { readonly fileId: string; readonly revision: string }>;
  /** groups.json as last synced (the base of the group merge). */
  /** `stopped`: it was stopped here since: missing here now, it wasn't deleted (D-202). */
  groups: (SyncedGroup & { readonly stopped?: true })[];
  /** Linked files of synced lists: list ID → `file:///` target → where it is. */
  linked: Record<string, Record<string, LinkedFile>>;
  /** "No longer synced: removed from Drive on another device" (D-161), by list ID. */
  notices: string[];
  /** Lists and groups to stop syncing everywhere at the next run ("Also remove from Drive"). */
  removals: string[];
  /**
   * D-224 Q5: lists moved into a space here, that synced: once the space has them at its provider,
   * they leave Drive with a word where they went.
   */
  movedOut: Record<string, MovedOut>;
  /** Moved into a space on another device: kept here until the space has them here too. */
  movedAway: Record<string, Pick<MovedOut, 'to' | 'was' | 'as'>>;
  /** Lists whose attachments didn't all reach Drive yet (it was full, or a run stopped): tried again. */
  pending: string[];
  /** D-199: Drive had no room for a text in the last run. */
  full: boolean;
  lastSync: number | null;
  /** D-190 Q9: writes whose check isn't done, by list ID or `meta:<file>`. */
  writes: Record<string, readonly WriteMark[]>;
  /** The merged lists being written here (`SyncEngine.land`). */
  landing: Landing[];
  /** D-190 Q9: other PCs' versions this PC's writes replaced, still to be merged back, likewise. */
  replaced: Record<string, Replaced>;
  /** Where they are; not said: Google Drive (before D-197 there was no other). */
  provider: 'google' | 'microsoft';
  moving: Moving | null;
  /** How far this device's clock is ahead of the provider's (ms), as its last write there showed. */
  ahead: number;
  /** A move being made to here that this device waits for, and since when it hasn't stirred (this clock). */
  waiting: { readonly claim: string; readonly since: number } | null;
  /** Where they went from here, as last read: known also once the old folder is deleted. */
  moved: Moved | null;
  /** The place they left, as this device knows: going back replaces what is there (D-197 Q2). */
  left: Left | null;
}

/** SPACE-07: a move into a space counts for your other devices once its Undo is long gone. */
export const MOVED_AFTER_MS = 15_000;

/** A list that went into a space (SPACE-07), by its ID. */
export interface MovedOut {
  /** The space's ID. */
  readonly to: string;
  /** SHA-256 of the text this device last synced: another one has been changed since. */
  readonly was: string;
  /** When its Undo is long gone; not said: its file hasn't moved yet. */
  readonly due?: number;
  /** The ID it has there, when it got a new one on the way. */
  readonly as?: string;
}

export function emptyState(): SyncState {
  return {
    flint: 1,
    folderId: null,
    folderPath: null,
    mode: null,
    chosen: [],
    stopped: [],
    items: {},
    attachments: {},
    groups: [],
    linked: {},
    notices: [],
    removals: [],
    movedOut: {},
    movedAway: {},
    pending: [],
    full: false,
    lastSync: null,
    landing: [],
    writes: {},
    replaced: {},
    provider: 'google',
    moving: null,
    ahead: 0,
    waiting: null,
    moved: null,
    left: null,
  };
}

function isLanding(value: unknown): value is Landing {
  const each = (value ?? {}) as Record<string, unknown>;
  const text = (key: string): boolean => typeof each[key] === 'string';
  const { fileId, revision, name } = (each['item'] ?? {}) as Record<string, unknown>;
  return (
    ['listId', 'name', 'text'].every(text) &&
    ['before', 'theirs', 'base'].every((key) => each[key] === null || text(key)) &&
    (each['undo'] === undefined || each['undo'] === null || text('undo')) &&
    (each['item'] === null || [fileId, revision, name].every((part) => typeof part === 'string'))
  );
}

function readMoving(value: unknown): Moving | null {
  const moving = value as Partial<Moving> | null | undefined;
  const { to } = moving ?? {};
  if (!moving || !to || typeof to.account !== 'string') return null;
  if (to.provider !== 'google' && to.provider !== 'microsoft') return null;
  const copied = moving.copied && typeof moving.copied === 'object' ? moving.copied : {};
  return {
    id: typeof moving.id === 'string' ? moving.id : '',
    to: { provider: to.provider, account: to.account },
    folderId: typeof moving.folderId === 'string' ? moving.folderId : null,
    mine: typeof moving.mine === 'boolean' ? moving.mine : null,
    copied: Object.fromEntries(
      Object.entries(copied).filter(
        ([, each]) => typeof each?.to === 'string' && typeof each.flintId === 'string',
      ),
    ),
    marked: moving.marked === true,
    ...(moving.dropped === true && { dropped: true }),
  };
}

/** Reads state.json tolerantly: anything missing gets its empty value. */
export function readState(text: string | null): SyncState {
  const state = emptyState();
  if (text === null) return state;
  try {
    const value = JSON.parse(text) as Partial<SyncState>;
    const list = (input: unknown): string[] =>
      Array.isArray(input)
        ? input.filter((entry): entry is string => typeof entry === 'string')
        : [];
    const record = <T>(input: unknown): Record<string, T> =>
      input && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, T>)
        : {};
    state.folderId = typeof value.folderId === 'string' ? value.folderId : null;
    state.folderPath = typeof value.folderPath === 'string' ? value.folderPath : null;
    state.mode = value.mode === 'everything' || value.mode === 'chosen' ? value.mode : null;
    state.chosen = list(value.chosen);
    state.stopped = list(value.stopped);
    state.items = record(value.items);
    state.attachments = record(value.attachments);
    // Only those that sync here: Flint 1.12.0 and older noted every one there (D-202).
    state.groups = (Array.isArray(value.groups) ? value.groups : []).filter(
      (group: SyncedGroup | null) =>
        typeof group?.id === 'string' &&
        !state.stopped.includes(group.id) &&
        (state.mode !== 'chosen' || state.chosen.includes(group.id)),
    );
    state.linked = record(value.linked);
    state.notices = list(value.notices);
    state.removals = list(value.removals);
    const moves = record<Partial<MovedOut> | null>(value.movedOut);
    for (const [id, move] of Object.entries(moves))
      if (typeof move?.to === 'string' && typeof move.was === 'string')
        state.movedOut[id] = {
          to: move.to,
          was: move.was,
          // (Flint was closed in the middle: whether it moved shows by where it is.)
          due: typeof move.due === 'number' ? move.due : 0,
          ...(typeof move.as === 'string' && { as: move.as }),
        };
    const away = record<Partial<MovedOut> | null>(value.movedAway);
    for (const [id, move] of Object.entries(away))
      if (typeof move?.to === 'string' && typeof move.was === 'string')
        state.movedAway[id] = {
          to: move.to,
          was: move.was,
          ...(typeof move.as === 'string' && { as: move.as }),
        };
    state.pending = list(value.pending);
    state.full = value.full === true;
    // Anything not in this form (another build's) is left out, never a reason to stop syncing.
    const landing: unknown[] = Array.isArray(value.landing) ? value.landing : [];
    if (landing.every(isLanding)) state.landing = landing;
    state.writes = Object.fromEntries(
      Object.entries(record<unknown>(value.writes)).filter(([, marks]) => Array.isArray(marks)),
    ) as SyncState['writes'];
    state.replaced = Object.fromEntries(
      Object.entries(record<{ versions?: unknown } | null>(value.replaced)).filter(([, entry]) =>
        Array.isArray(entry?.versions),
      ),
    ) as SyncState['replaced'];
    state.provider = value.provider === 'microsoft' ? 'microsoft' : 'google';
    state.moving = readMoving(value.moving);
    state.moved = readMoved({ moved: value.moved ?? null });
    if (typeof value.ahead === 'number') state.ahead = value.ahead;
    const { left, waiting } = value;
    if (typeof waiting?.claim === 'string' && typeof waiting.since === 'number')
      state.waiting = { claim: waiting.claim, since: waiting.since };
    if (left && typeof left.account === 'string' && typeof left.at === 'number')
      state.left = {
        provider: left.provider === 'microsoft' ? 'microsoft' : 'google',
        account: left.account,
        at: left.at,
      };
    state.lastSync = typeof value.lastSync === 'number' ? value.lastSync : null;
  } catch {
    // An unreadable state file is a new connection (docs/04 §7).
  }
  return state;
}

/**
 * A drive whose writes tell how far this device's clock is off: how old something of another
 * device's is, is only ever judged by the provider's (D-197).
 */
export function timed(drive: Drive, state: SyncState, now: () => number): Drive {
  return new Proxy(drive, {
    get(of, key) {
      const value: unknown = Reflect.get(of, key, of);
      if (typeof value !== 'function') return value;
      if (key !== 'create' && key !== 'update') return value.bind(of) as unknown;
      return async (...args: unknown[]): Promise<unknown> => {
        const asked = now();
        const written = (await Reflect.apply(value, of, args)) as RemoteFile;
        // (A new name alone doesn't change the time.) It was written between asking and the answer:
        // a slow one, beside others (D-199), says no more than that.
        if ((key === 'create' || args[1] !== null) && written.modifiedTime > 0) {
          const [least, most] = [asked, now()].map((at) => at - written.modifiedTime);
          state.ahead = Math.min(Math.max(state.ahead, least ?? 0), most ?? 0);
        }
        return written;
      };
    },
  });
}
