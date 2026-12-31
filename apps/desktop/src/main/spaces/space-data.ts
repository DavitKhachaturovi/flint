/**
 * SPACE-02 (docs/04 §9 "On each PC"): what a space's sync keeps on this PC, in app data, never in
 * the Flint folder: `%APPDATA%\Flint\spaces\<space id>\` with `base\space.flintspace` (the last
 * synced shared copy: the merge base), `round.json` (the round's state: your fields still to place,
 * renames half done, a write whose gap check didn't run), `mine.json` (your `.flintmine` as last
 * applied to the space's files, SPACE-09) and `meta\` (the space's bookkeeping
 * files the space's folder doesn't hold, as last merged; Proposed). Losing any of it turns the
 * next round into a first meeting (docs/04 §7), never lost data. Every write is atomic.
 */
import { ID_PATTERN } from '@flint/core/format';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  FilesState,
  MineState,
  SpaceBase,
  SpaceMetaName,
  WriteJournal,
} from '@flint/core/spaces';
import {
  SPACE_META,
  mergeMoved,
  readMineFile,
  readMoved,
  readPendingWrite,
  type MineFile,
  type MovedTo,
} from '@flint/core/spaces';
import { readSpaceLink, sharedName, type SpaceLink } from '@flint/core/space-sync';
import { writeFileAtomic } from '../storage/atomic.js';
import { accountKey } from './accounts.js';
import type { SpaceMetaStore } from './local-space.js';

export { sharedName, type SpaceLink } from '@flint/core/space-sync';

/** A space ID safe as a folder name (space.json's own rule is stricter still). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The folder of a space's sync data under app data (`<userData>/spaces/<id>`). */
export function spaceDataFolder(userData: string, space: string): string {
  if (!SAFE_ID.test(space)) throw new Error(`not a space ID: ${space}`);
  return join(userData, 'spaces', space);
}

/** Every space with a link on this PC (app data's `spaces\<id>\state.json`). */
export async function linkedSpaces(userData: string): Promise<SpaceLink[]> {
  const names = await readdir(join(userData, 'spaces')).catch(() => [] as string[]);
  const out: SpaceLink[] = [];
  for (const name of names.sort()) {
    if (!SAFE_ID.test(name)) continue;
    const data = new SpaceData(spaceDataFolder(userData, name));
    const link = await data.readLink();
    if (link) out.push(link);
  }
  return out;
}

async function readOrNull(path: string): Promise<Buffer | null> {
  return readFile(path).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw error;
  });
}

/** A `{ "<key>": { "<list ID>": value } }` file, each value checked; unreadable reads empty. */
async function readIdMap<T>(
  path: string,
  key: string,
  read: (value: unknown) => T | null,
): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  try {
    const data: unknown = JSON.parse((await readOrNull(path))?.toString('utf8') ?? 'null');
    const entries =
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : null;
    if (typeof entries !== 'object' || entries === null) return out;
    for (const [id, value] of Object.entries(entries as Record<string, unknown>)) {
      const checked = read(value);
      if (ID_PATTERN.test(id) && checked !== null) out.set(id, checked);
    }
  } catch {
    // Unreadable: as if empty (the next write makes it whole again).
  }
  return out;
}

/** Whose turn it is to change a space's `unsharing.json`, by space. */
const turns = new Map<string, Promise<unknown>>();

/**
 * SPACE-07 (D-224's review): the lists being moved out are read, changed and written in one turn: a
 * move adds to them while a round records others, and neither may lose the other's.
 */
export function unsharingTurn<T>(space: string, work: () => Promise<T>): Promise<T> {
  const next = (turns.get(space) ?? Promise.resolve()).then(work, work);
  turns.set(
    space,
    next.catch(() => undefined),
  );
  return next;
}

export class SpaceData implements SpaceBase, SpaceMetaStore, MineState, FilesState {
  readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  private async save(path: string, content: string | Uint8Array): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, content, { tempDirectory: join(this.folder, 'tmp') });
  }

  private get basePath(): string {
    return join(this.folder, 'base', 'space.flintspace');
  }

  async read(): Promise<Uint8Array | null> {
    const data = await readOrNull(this.basePath);
    return data ? new Uint8Array(data) : null;
  }

  async write(content: Uint8Array): Promise<void> {
    await this.save(this.basePath, content);
  }

  async readState(): Promise<string | null> {
    return (await readOrNull(join(this.folder, 'round.json')))?.toString('utf8') ?? null;
  }

  writeState(text: string): Promise<void> {
    return this.save(join(this.folder, 'round.json'), text);
  }

  async readLink(): Promise<SpaceLink | null> {
    const space = basename(this.folder);
    return readSpaceLink(
      space,
      (await readOrNull(join(this.folder, 'state.json')))?.toString('utf8') ?? null,
    );
  }

  writeLink(link: SpaceLink): Promise<void> {
    const { space: _space, extra, mineId, filesId, ...fields } = link;
    void _space;
    // With its provider: Flint before S5 looks an account up by this text alone, and would ask
    // Google Drive for a OneDrive space's file, get 404 and end the space.
    const account = accountKey(link.provider, link.account);
    return this.save(
      join(this.folder, 'state.json'),
      `${JSON.stringify({ flint: 1, ...fields, account, ...(mineId !== undefined && { mineId }), ...(filesId !== undefined && { filesId }), ...extra }, null, 2)}\n`,
    );
  }

  /** The `.flintfiles` as last synced: its revision and what it held (by hash). */
  async readFiles(): Promise<string | null> {
    return (await readOrNull(join(this.folder, 'files.json')))?.toString('utf8') ?? null;
  }

  writeFiles(text: string): Promise<void> {
    return this.save(join(this.folder, 'files.json'), text);
  }

  /** Q9's journal for your `.flintmine`'s writes (`mine-pending.json`). */
  readonly mineJournal: WriteJournal = {
    read: async () => {
      const text = (await readOrNull(join(this.folder, 'mine-pending.json')))?.toString('utf8');
      try {
        return text ? readPendingWrite(JSON.parse(text)) : null;
      } catch {
        return null;
      }
    },
    write: (pending) =>
      this.save(join(this.folder, 'mine-pending.json'), `${JSON.stringify(pending)}\n`),
  };

  /** Leave (SPACE-08): the link set aside as `state.left.json`; the space no longer syncs. */
  async removeLink(): Promise<void> {
    await rename(join(this.folder, 'state.json'), join(this.folder, 'state.left.json')).catch(
      () => undefined,
    );
  }

  /**
   * Share again (D-190 Q14): the sync state started afresh for new files (an old merge base
   * against a new, empty file would read every list as deleted there). Only app data's own files.
   */
  async reset(): Promise<void> {
    // The old people too: the new files have their own owner and members (a stale owner otherwise).
    // `removed.json` stays (the S3 review: lists taken out stay out of new files too), and so does
    // `detached.json`; moves out still waiting are moot.
    const removed = await this.readMeta('removed.json');
    for (const name of [
      'base',
      'meta',
      'round.json',
      'mine.json',
      'files.json',
      'mine-pending.json',
      'unsharing.json',
    ])
      await rm(join(this.folder, name), { recursive: true, force: true });
    if (removed !== null) await this.writeMeta('removed.json', removed);
  }

  async readMine(): Promise<string | null> {
    return (await readOrNull(join(this.folder, 'mine.json')))?.toString('utf8') ?? null;
  }

  writeMine(text: string): Promise<void> {
    return this.save(join(this.folder, 'mine.json'), text);
  }

  /**
   * D-190 Q15 (S3c, Proposed): lists moved out of this space here, by list ID with the time (ms),
   * until the next round records them in `removed.json` (an Undo meanwhile takes one back).
   */
  async readUnsharing(): Promise<Map<string, number>> {
    return readIdMap(join(this.folder, 'unsharing.json'), 'unsharing', (value) =>
      typeof value === 'number' && Number.isFinite(value) ? value : null,
    );
  }

  writeUnsharing(unsharing: ReadonlyMap<string, number>): Promise<void> {
    return this.save(
      join(this.folder, 'unsharing.json'),
      `${JSON.stringify({ flint: 1, unsharing: Object.fromEntries(unsharing) }, null, 2)}\n`,
    );
  }

  /**
   * D-190 Q15: lists another member took out of this space, kept here, out of its sync: by list
   * ID, who took it out and when. Kept through Share again (they stay out of the new files too).
   */
  /** Its name for everyone, when it has another on this PC (kept with the link, D-195). */
  async readSharedName(): Promise<string | null> {
    return sharedName(await this.readLink());
  }

  /** Its name for everyone; null: the one it has here. */
  async writeSharedName(name: string | null): Promise<void> {
    const link = await this.readLink();
    if (!link || sharedName(link) === name) return;
    const { sharedName: _before, ...extra } = link.extra ?? {};
    void _before;
    await this.writeLink({
      ...link,
      extra: { ...extra, ...(name !== null && { sharedName: name }) },
    });
  }

  /** D-224 Q5: lists taken out of the space on this PC, and where they went: still to be sent. */
  async readMovedHere(): Promise<ReadonlyMap<string, MovedTo>> {
    try {
      const text = (await readOrNull(join(this.folder, 'moved.json')))?.toString('utf8') ?? '{}';
      const { moved } = JSON.parse(text) as { moved?: unknown };
      return readMoved(moved, (at) => (typeof at === 'string' ? at : null));
    } catch {
      return new Map();
    }
  }

  /** They are at the provider now; one noted again meanwhile stays. */
  movedSent(sent: ReadonlyMap<string, MovedTo>): Promise<void> {
    return unsharingTurn(basename(this.folder), async () => {
      const left = [...(await this.readMovedHere())].filter(
        ([id, { at }]) => sent.get(id)?.at !== at,
      );
      await this.save(
        join(this.folder, 'moved.json'),
        `${JSON.stringify({ flint: 1, moved: Object.fromEntries(left) }, null, 2)}\n`,
      );
    });
  }

  /** Your own fields on the space's tasks, and what your devices took out, as this PC knows. */
  async readOwn(): Promise<MineFile> {
    const space = basename(this.folder);
    const text = await this.readMine();
    const read = text === null ? null : readMineFile(text, space, new Date());
    const file: MineFile = read?.kind === 'ok' ? read.file : { space, tasks: new Map() };
    const moved = mergeMoved(file.moved ?? new Map(), await this.readMovedHere());
    return { ...file, moved };
  }

  async readMovedAll(): Promise<ReadonlyMap<string, MovedTo>> {
    return (await this.readOwn()).moved ?? new Map<string, MovedTo>();
  }

  /**
   * Copies that went to the Trash here by themselves, with when the list was taken out: one that is
   * restored stays, until it is taken out another time.
   */
  async readTidied(): Promise<Map<string, number>> {
    return readIdMap(join(this.folder, 'tidied.json'), 'tidied', (value) =>
      typeof value === 'number' && Number.isFinite(value) ? value : null,
    );
  }

  async noteTidied(id: string, at: number): Promise<void> {
    const tidied = (await this.readTidied()).set(id, at);
    await this.save(
      join(this.folder, 'tidied.json'),
      `${JSON.stringify({ flint: 1, tidied: Object.fromEntries(tidied) }, null, 2)}\n`,
    );
  }

  /** One change at a time (`unsharingTurn`). `null`: it is back. */
  noteMoved(id: string, move: MovedTo | null): Promise<void> {
    const space = basename(this.folder);
    return unsharingTurn(space, async () => {
      const moved = new Map(await this.readMovedHere());
      if (move) moved.set(id, move);
      else if (moved.has(id) || (await this.readMovedAll()).has(id))
        // (Said, not left out: your other devices may have heard of it already.)
        moved.set(id, { to: space, at: new Date().toISOString() });
      else return;
      await this.save(
        join(this.folder, 'moved.json'),
        `${JSON.stringify({ flint: 1, moved: Object.fromEntries(moved) }, null, 2)}\n`,
      );
    });
  }

  async readDetached(): Promise<Map<string, { by: string; at: number }>> {
    return readIdMap(join(this.folder, 'detached.json'), 'detached', (value) => {
      if (typeof value !== 'object' || value === null) return null;
      const { by, at } = value as Record<string, unknown>;
      return typeof by === 'string' && typeof at === 'number' ? { by, at } : null;
    });
  }

  writeDetached(detached: ReadonlyMap<string, { by: string; at: number }>): Promise<void> {
    return this.save(
      join(this.folder, 'detached.json'),
      `${JSON.stringify({ flint: 1, detached: Object.fromEntries(detached) }, null, 2)}\n`,
    );
  }

  async readMeta(name: SpaceMetaName): Promise<string | null> {
    if (!(SPACE_META as readonly string[]).includes(name)) return null;
    return (await readOrNull(join(this.folder, 'meta', name)))?.toString('utf8') ?? null;
  }

  writeMeta(name: SpaceMetaName, text: string): Promise<void> {
    if (!(SPACE_META as readonly string[]).includes(name))
      return Promise.reject(new Error(`not a space file: ${name}`));
    return this.save(join(this.folder, 'meta', name), text);
  }
}
