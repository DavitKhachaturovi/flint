/**
 * SPACE-02, SPACE-05 (S5, D-190 Q17, docs/05 §5): OneDrive as a space store. A revision is the
 * file's eTag; its number is the version's (`"{…},14"` ↔ `14.0`, R-S4). Writes send it as `If-Match`,
 * which refuses most writes over someone else's but not all, so core checks the versions afterwards
 * as it does on Drive (`conditionalWrites: false`, D-190 Q9).
 */
import { DriveError, encodeUtf8 } from '@flint/core/sync';
import {
  SpaceStoreError,
  emptyMine,
  type SpaceFileRef,
  type SpaceMember,
  type SpaceStore,
} from '@flint/core/spaces';
import {
  GraphError,
  NoMicrosoftAccount,
  packRef,
  unpackRef,
  type DriveRef,
  type ItemFacts,
  type OneDrive,
} from '../sync/onedrive.js';

export interface OneDriveStoreOptions {
  readonly drive: OneDrive;
  /** The spaces folder's name (`Flint spaces`, `Flint spaces (development)`). */
  readonly folderName: string;
}

/** What a file is, in its description: OneDrive keeps neither Flint's type nor other marks. */
const SPACE_MARK = 'Flint space';
const MINE_MARK = 'Flint space, your own: ';
const SPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A `.flintmine` is small; a larger file isn't read to find out. */
const MINE_LIMIT = 5_000_000;

/** `"{4F…},14"` → its number, and the same tag with another: every version of a file shares the rest. */
function numbered(
  eTag: string,
): { readonly number: number; readonly with: (number: number) => string } | null {
  const found = /^(.*,)(\d+)("?)$/.exec(eTag);
  return found
    ? {
        number: Number(found[2]),
        with: (number) => `${found[1] ?? ''}${number}${found[3] ?? ''}`,
      }
    : null;
}

async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof NoMicrosoftAccount) throw new SpaceStoreError('no-account', error.message);
    // Removed from the space, or its files in the owner's recycle bin (R-S4: 404 for both).
    if (error instanceof GraphError && error.status === 404)
      throw new SpaceStoreError('gone', error.message);
    if (error instanceof DriveError)
      throw Object.assign(
        new SpaceStoreError(
          error.problem === 'folder-gone' ? 'gone' : error.problem,
          error.message,
        ),
        { cause: error },
      );
    throw error;
  }
}

function refOf(facts: ItemFacts): SpaceFileRef {
  return {
    id: packRef(facts.ref),
    revision: facts.eTag,
    size: facts.size,
    modifiedTime: facts.modifiedTime,
  };
}

export function oneDriveSpaceStore({ drive, folderName }: OneDriveStoreOptions): SpaceStore {
  const at = (fileId: string): DriveRef => {
    const ref = unpackRef(fileId);
    if (!ref) throw new SpaceStoreError('gone', 'not a OneDrive file');
    return ref;
  };
  const mineSpace = (facts: ItemFacts): string | null => {
    const space = facts.description.startsWith(MINE_MARK)
      ? facts.description.slice(MINE_MARK.length)
      : '';
    return SPACE_ID.test(space) ? space : null;
  };
  /** What files without the mark said their space is, by file: it never changes. */
  const told = new Map<string, string | null>();
  /**
   * The space a `.flintmine` is for: its mark, else what it says itself (Microsoft documents the
   * description, not whether every answer has it).
   */
  const spaceOf = async (facts: ItemFacts): Promise<string | null> => {
    const marked = mineSpace(facts);
    if (marked !== null || !/\.flintmine$/i.test(facts.name) || facts.size > MINE_LIMIT)
      return marked;
    const id = packRef(facts.ref);
    const known = told.get(id);
    if (known !== undefined) return known;
    let space: string | null = null;
    let text: string;
    try {
      text = new TextDecoder().decode(await drive.read(facts.ref));
    } catch (error) {
      // One that can't be read now hides no other; asked again next time.
      if (error instanceof DriveError && error.problem === 'other') return null;
      throw error;
    }
    try {
      const said = (JSON.parse(text) as { space?: unknown } | null)?.space;
      if (typeof said === 'string' && SPACE_ID.test(said)) space = said;
    } catch {
      // Not one of Flint's.
    }
    told.set(id, space);
    return space;
  };
  /** This account's `.flintmine` files with their spaces, the oldest first. */
  const minesOf = async (): Promise<{ facts: ItemFacts; space: string }[]> => {
    // Only looking never makes the folder.
    const folder = await drive.findFolder(folderName);
    if (!folder) return [];
    const all = await Promise.all(
      (await drive.files(folder)).map(async (facts) => ({ facts, space: await spaceOf(facts) })),
    );
    const out = all.flatMap(({ facts, space }) => (space === null ? [] : [{ facts, space }]));
    return out.sort(
      ({ facts: a }, { facts: b }) =>
        a.createdTime - b.createdTime || (a.ref.item < b.ref.item ? -1 : 1),
    );
  };

  return {
    conditionalWrites: false,
    info: (fileId) => call(async () => refOf(await drive.info(at(fileId)))),
    read: (fileId) =>
      call(async () => {
        const ref = refOf(await drive.info(at(fileId)));
        return { ref, content: await drive.read(at(fileId)) };
      }),
    write: (fileId, content, expect) =>
      call(async () => refOf(await drive.write(at(fileId), content, expect))),
    revisions: (fileId) =>
      call(async () => {
        const versions = await drive.versions(at(fileId));
        // The version list has numbers only: the file's own eTag gives them their form.
        const now = numbered((await drive.info(at(fileId))).eTag);
        return versions.map((version) => ({
          revision: now ? now.with(Number.parseInt(version.id, 10)) : version.id,
          modifiedTime: version.modifiedTime,
          size: version.size,
        }));
      }),
    readRevision: (fileId, revision) =>
      call(async () => {
        const file = at(fileId);
        // The newest version is only to be had as the file itself: the tag is asked again after
        // reading, as someone may write in between (it is then an older version, read as one).
        if ((await drive.info(file)).eTag === revision) {
          const content = await drive.read(file);
          if ((await drive.info(file)).eTag === revision) return content;
        }
        return drive.readVersion(file, `${numbered(revision)?.number ?? revision}.0`);
      }),
    create: (name, _mimeType, content) =>
      call(async () =>
        refOf(await drive.create(await drive.folder(folderName), name, content, SPACE_MARK)),
      ),
    share: (fileIds, address) =>
      call(async () => {
        for (const fileId of fileIds) await drive.share(at(fileId), address);
      }),
    unshare: (fileIds, address) =>
      call(async () => {
        const wanted = address.trim().toLowerCase();
        for (const fileId of fileIds)
          for (const permission of await drive.permissions(at(fileId)))
            if (permission.address.toLowerCase() === wanted && !permission.owner)
              await drive.removePermission(at(fileId), permission.id);
      }),
    members: (fileId) =>
      call(async () =>
        (await drive.permissions(at(fileId)))
          .filter((permission) => permission.address !== '')
          .map(({ name, address, owner }): SpaceMember => ({ name, address, owner })),
      ),
    // By the drive it is in: the owner may be listed under another of the account's addresses.
    owned: (fileId) => call(() => drive.owns(at(fileId))),
    mine: (space, name, known) =>
      call(async () => {
        if (!SPACE_ID.test(space)) throw new Error(`not a space ID: ${space}`);
        const before = known === undefined ? null : unpackRef(known);
        if (before) {
          const facts = await drive.info(before).catch((error: unknown) => {
            if (error instanceof GraphError && error.status === 404) return null;
            throw error;
          });
          if (facts && (await drive.owns(facts.ref)) && (await spaceOf(facts)) === space)
            return refOf(facts);
        }
        const found = (await minesOf()).find((each) => each.space === space);
        if (found) return refOf(found.facts);
        return refOf(
          await drive.create(
            await drive.folder(folderName),
            name,
            encodeUtf8(emptyMine(space)),
            `${MINE_MARK}${space}`,
          ),
        );
      }),
    mines: () =>
      call(async () => {
        const seen = new Set<string>();
        const out: { fileId: string; space: string }[] = [];
        for (const { facts, space } of await minesOf()) {
          // Made twice at once: every device takes the oldest.
          if (seen.has(space)) continue;
          seen.add(space);
          out.push({ fileId: packRef(facts.ref), space });
        }
        return out;
      }),
    trash: (fileIds) =>
      call(async () => {
        for (const fileId of fileIds) await drive.trash(at(fileId));
      }),
  };
}
