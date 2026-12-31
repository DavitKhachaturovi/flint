import { ID_PATTERN } from '@flint/core/format';
import {
  mergeMoved,
  readMineFile,
  readMoved,
  readPendingWrite,
  SPACE_ID,
  SPACE_META,
  type MineFile,
  type MovedTo,
  type SpaceMetaName,
  type WriteJournal,
} from '@flint/core/spaces';
import {
  accountKey,
  readSpaceLink,
  sharedName,
  type SpaceLink,
  type SpaceSyncData,
} from '@flint/core/space-sync';
import { readText, type FlintFiles } from '../workspace/files';

/** A list another member took out of the space (D-190 Q15): who, and when. */
export interface Detached {
  readonly by: string;
  readonly at: number;
}

/**
 * What a space's sync keeps on this phone (docs/04 §9), in `sync/spaces/<space>/` beside the Flint
 * folder, as the desktop's `SpaceData`: its link, the last synced shared copy (the merge base), the
 * round's state, your `.flintmine` as last applied, the attachments as last synced. Losing any of
 * it makes the next round a first meeting, never lost data.
 */
export class PhoneSpaceData implements SpaceSyncData {
  private readonly files: FlintFiles;
  private readonly space: string;
  private readonly folder: string;

  constructor(files: FlintFiles, space: string) {
    if (!SPACE_ID.test(space)) throw new Error(`not a space ID: ${space}`);
    this.files = files;
    this.space = space;
    this.folder = `spaces/${space}`;
  }

  private text(name: string): Promise<string | null> {
    return readText(this.files, `${this.folder}/${name}`);
  }

  private save(name: string, text: string): Promise<void> {
    return this.files.write(`${this.folder}/${name}`, text);
  }

  async readLink(): Promise<SpaceLink | null> {
    return readSpaceLink(this.space, await this.text('state.json'));
  }

  writeLink(link: SpaceLink): Promise<void> {
    const { space: _space, extra, ...fields } = link;
    void _space;
    const account = accountKey(link.provider, link.account);
    return this.save(
      'state.json',
      JSON.stringify({ flint: 1, ...fields, account, ...extra }, null, 2),
    );
  }

  removeLink(): Promise<void> {
    return this.files.remove(`${this.folder}/state.json`);
  }

  read(): Promise<Uint8Array | null> {
    return this.files.readBytes(`${this.folder}/base.flintspace`);
  }

  write(content: Uint8Array): Promise<void> {
    return this.files.writeBytes(`${this.folder}/base.flintspace`, content);
  }

  readState(): Promise<string | null> {
    return this.text('round.json');
  }

  writeState(text: string): Promise<void> {
    return this.save('round.json', text);
  }

  readMine(): Promise<string | null> {
    return this.text('mine.json');
  }

  writeMine(text: string): Promise<void> {
    return this.save('mine.json', text);
  }

  readFiles(): Promise<string | null> {
    return this.text('files.json');
  }

  writeFiles(text: string): Promise<void> {
    return this.save('files.json', text);
  }

  /** A `.flintmine` write whose check afterwards didn't run (D-190 Q9). */
  readonly mineJournal: WriteJournal = {
    read: async () => {
      try {
        return readPendingWrite(JSON.parse((await this.text('mine-pending.json')) ?? 'null'));
      } catch {
        return null;
      }
    },
    write: (pending) => this.save('mine-pending.json', JSON.stringify(pending)),
  };

  /** Its name for everyone, when it has another on this phone. */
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

  async readDetached(): Promise<ReadonlyMap<string, Detached>> {
    const out = new Map<string, Detached>();
    try {
      const { detached } = JSON.parse((await this.text('detached.json')) ?? '{}') as {
        detached?: Record<string, { by?: unknown; at?: unknown } | null>;
      };
      for (const [id, value] of Object.entries(detached ?? {})) {
        const { by, at } = value ?? {};
        if (ID_PATTERN.test(id) && typeof by === 'string' && typeof at === 'number')
          out.set(id, { by, at });
      }
    } catch {
      // Unreadable: as if empty.
    }
    return out;
  }

  writeDetached(detached: ReadonlyMap<string, Detached>): Promise<void> {
    return this.save(
      'detached.json',
      JSON.stringify({ flint: 1, detached: Object.fromEntries(detached) }, null, 2),
    );
  }

  /** D-224 Q5: lists taken out of the space on this phone, and where they went: still to be sent. */
  async readMovedHere(): Promise<ReadonlyMap<string, MovedTo>> {
    try {
      const { moved } = JSON.parse((await this.text('moved.json')) ?? '{}') as { moved?: unknown };
      return readMoved(moved, (at) => (typeof at === 'string' ? at : null));
    } catch {
      return new Map();
    }
  }

  /** One change at a time. `null`: it is back. */
  async noteMoved(id: string, move: MovedTo | null): Promise<void> {
    await this.changeUnsharing(async () => {
      const moved = new Map(await this.readMovedHere());
      if (move) moved.set(id, move);
      else if (moved.has(id) || (await this.readMovedAll()).has(id))
        // (Said, not left out: your other devices may have heard of it already.)
        moved.set(id, { to: this.space, at: new Date().toISOString() });
      else return;
      await this.save(
        'moved.json',
        JSON.stringify({ flint: 1, moved: Object.fromEntries(moved) }, null, 2),
      );
    });
  }

  /** They are at the provider now; one noted again meanwhile stays. */
  async movedSent(sent: ReadonlyMap<string, MovedTo>): Promise<void> {
    await this.changeUnsharing(async () => {
      const left = [...(await this.readMovedHere())].filter(
        ([id, { at }]) => sent.get(id)?.at !== at,
      );
      await this.save(
        'moved.json',
        JSON.stringify({ flint: 1, moved: Object.fromEntries(left) }, null, 2),
      );
    });
  }

  /** Your own fields on the space's tasks, and what your devices took out, as this phone knows. */
  async readOwn(): Promise<MineFile> {
    const text = await this.readMine();
    const read = text === null ? null : readMineFile(text, this.space, new Date());
    const file: MineFile =
      read?.kind === 'ok' ? read.file : { space: this.space, tasks: new Map() };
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
  async readTidied(): Promise<ReadonlyMap<string, number>> {
    try {
      const { tidied } = JSON.parse((await this.text('tidied.json')) ?? '{}') as {
        tidied?: Record<string, unknown>;
      };
      return new Map(
        Object.entries(tidied ?? {}).flatMap(([id, at]) =>
          ID_PATTERN.test(id) && typeof at === 'number' ? [[id, at] as const] : [],
        ),
      );
    } catch {
      return new Map();
    }
  }

  async noteTidied(id: string, at: number): Promise<void> {
    const tidied = new Map(await this.readTidied()).set(id, at);
    await this.save(
      'tidied.json',
      JSON.stringify({ flint: 1, tidied: Object.fromEntries(tidied) }, null, 2),
    );
  }

  /** SPACE-07 (D-190 Q15): lists moved out here, with when their Undo is gone. */
  async readUnsharing(): Promise<ReadonlyMap<string, number>> {
    try {
      const { unsharing } = JSON.parse((await this.text('unsharing.json')) ?? '{}') as {
        unsharing?: Record<string, unknown>;
      };
      return new Map(
        Object.entries(unsharing ?? {}).flatMap(([id, due]) =>
          ID_PATTERN.test(id) && typeof due === 'number' ? [[id, due] as const] : [],
        ),
      );
    } catch {
      return new Map();
    }
  }

  /**
   * Changes them, one change at a time: a move adds to them while a round records others. `change`
   * may wait, but never for the workspace's queue (a move is in it).
   */
  changeUnsharing(change: (unsharing: Map<string, number>) => void | Promise<void>): Promise<void> {
    const turns = TURNS.get(this.files) ?? new Map<string, Promise<void>>();
    TURNS.set(this.files, turns);
    const next = (turns.get(this.space) ?? Promise.resolve()).then(async () => {
      const unsharing = new Map(await this.readUnsharing());
      const before = JSON.stringify([...unsharing]);
      await change(unsharing);
      if (JSON.stringify([...unsharing]) === before) return;
      await this.save(
        'unsharing.json',
        JSON.stringify({ flint: 1, unsharing: Object.fromEntries(unsharing) }, null, 2),
      );
    });
    turns.set(
      this.space,
      next.catch(() => undefined),
    );
    return next;
  }

  /**
   * Forgets what an earlier time here synced: a new folder would read as if everything in it had been
   * deleted, for everyone. Which lists were taken out stays, as on the PC.
   */
  async reset(): Promise<void> {
    for (const folder of [this.folder, `${this.folder}/meta`])
      for (const { name, directory } of await this.files.list(folder))
        if (!directory && !['removed.json', 'detached.json'].includes(name))
          await this.files.remove(`${folder}/${name}`);
  }

  async readMeta(name: SpaceMetaName): Promise<string | null> {
    return (SPACE_META as readonly string[]).includes(name) ? this.text(`meta/${name}`) : null;
  }

  writeMeta(name: SpaceMetaName, text: string): Promise<void> {
    if (!(SPACE_META as readonly string[]).includes(name))
      return Promise.reject(new Error(`not a space file: ${name}`));
    return this.save(`meta/${name}`, text);
  }
}

/** Whose turn it is to change a space's `unsharing.json`, whichever `PhoneSpaceData` asks. */
const TURNS = new WeakMap<FlintFiles, Map<string, Promise<void>>>();

/** Every space with a link on this phone. */
export async function linkedSpaces(files: FlintFiles): Promise<SpaceLink[]> {
  const folders = (await files.list('spaces')).filter(
    ({ name, directory }) => directory && SPACE_ID.test(name),
  );
  const links = await Promise.all(
    folders.map(({ name }) => new PhoneSpaceData(files, name).readLink()),
  );
  return links.flatMap((link) => link ?? []).sort((a, b) => (a.space < b.space ? -1 : 1));
}
