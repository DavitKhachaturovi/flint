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
import { SPACE_META, readPendingWrite } from '@flint/core/spaces';
import { writeFileAtomic } from '../storage/atomic.js';
import { accountKey, readAccountKey } from './accounts.js';
import type { SpaceMetaStore } from './local-space.js';

/** A space ID safe as a folder name (space.json's own rule is stricter still). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The folder of a space's sync data under app data (`<userData>/spaces/<id>`). */
export function spaceDataFolder(userData: string, space: string): string {
  if (!SAFE_ID.test(space)) throw new Error(`not a space ID: ${space}`);
  return join(userData, 'spaces', space);
}

/**
 * A space syncing with a provider on this PC (`state.json`, docs/04 §9; Proposed fields): which
 * provider and account, the space's file there, and your `.flintmine` once found. A space without
 * one is On this PC only. Keys this version doesn't know are kept.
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

function readLink(space: string, text: string | null): SpaceLink | null {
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
    return readLink(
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
