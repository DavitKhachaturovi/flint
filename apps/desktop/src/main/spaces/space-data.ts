/**
 * SPACE-02 (docs/04 §9 "On each PC"): what a space's sync keeps on this PC, in app data, never in
 * the Flint folder: `%APPDATA%\Flint\spaces\<space id>\` with `base\space.flintspace` (the last
 * synced shared copy: the merge base), `round.json` (the round's state: your fields still to place,
 * renames half done, a write whose gap check didn't run) and `meta\` (the space's bookkeeping
 * files the space's folder doesn't hold, as last merged; Proposed). Losing any of it turns the
 * next round into a first meeting (docs/04 §7), never lost data. Every write is atomic.
 */
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SpaceBase, SpaceMetaName } from '@flint/core/spaces';
import { SPACE_META } from '@flint/core/spaces';
import { writeFileAtomic } from '../storage/atomic.js';
import type { SpaceMetaStore } from './local-space.js';

/** A space ID safe as a folder name (space.json's own rule is stricter still). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The folder of a space's sync data under app data (`<userData>/spaces/<id>`). */
export function spaceDataFolder(userData: string, space: string): string {
  if (!SAFE_ID.test(space)) throw new Error(`not a space ID: ${space}`);
  return join(userData, 'spaces', space);
}

async function readOrNull(path: string): Promise<Buffer | null> {
  return readFile(path).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw error;
  });
}

export class SpaceData implements SpaceBase, SpaceMetaStore {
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
