/**
 * Your own lists in OneDrive (SYNC-01, D-197, docs/05 §5): the `Drive` the sync engine works
 * against, over Microsoft Graph. They live in the app's own folder (`Apps/Flint`, the only one
 * `Files.ReadWrite.AppFolder` reaches): lists in it, attachments in `attachments/`, sync's
 * bookkeeping in `.flint-sync/`, as in Google Drive. What differs there (measured, D-197):
 * - a name is taken once per folder, whatever its case;
 * - a list's ID is in the file's description, set right after it is made (Graph takes both at once
 *   from nobody): one without it, cut off in between, is told by the ID its text has;
 * - a file in the recycle bin can't be read, only put back (`restore`);
 * - a revision is the content's tag (cTag): a rename or a description doesn't move it.
 */
import {
  DriveError,
  listIdOf,
  type Drive,
  type RemoteFile,
  type RemoteFolder,
  type RemoteVersion,
} from '../sync/index.js';
import { GraphError, numbered, type DriveRef, type ItemFacts, type OneDrive } from './onedrive.js';

/** What marks a list's file, before its ID. */
const LIST_MARK = 'Flint list: ';
const LIST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SUBFOLDERS = { attachment: 'attachments', meta: '.flint-sync' } as const;
/** A list's text is small; a larger unmarked file isn't read to find out. */
const LIST_LIMIT = 5_000_000;
/** Names tried when one is taken: "Trip", "Trip 1"… */
const NAMES = 50;

const isMissing = (error: unknown): boolean => error instanceof GraphError && error.status === 404;
const isTaken = (error: unknown): boolean =>
  error instanceof GraphError && error.status === 409 && error.code === 'nameAlreadyExists';
/** An organisation's OneDrive takes nothing out of the recycle bin (measured, D-222). */
const isUnsupported = (error: unknown): boolean =>
  error instanceof GraphError && error.status === 400 && error.code === 'notSupported';

export function oneDriveFiles(drive: OneDrive): Drive {
  /** Subfolders per sync folder and kind. */
  const subfolders = new Map<string, DriveRef>();
  /** What unmarked files said their list is, by their content. */
  const told = new Map<string, string | null>();
  /**
   * Files marked here: once each. A mark that doesn't come back as it was set would else be set at
   * every sync, each time a version more (an organisation's OneDrive, D-222).
   */
  const marked = new Set<string>();

  const remote = (facts: ItemFacts, kind: RemoteFile['kind'], flintId: string): RemoteFile => {
    // The version it holds, as `versions` names it: known for sure once they were listed.
    const number = numbered(facts.cTag)?.number;
    return {
      id: facts.ref.item,
      name: kind === 'list' ? facts.name.replace(/\.md$/i, '') : facts.name,
      kind,
      flintId,
      revision: facts.cTag,
      size: facts.size,
      modifiedTime: facts.modifiedTime,
      // Graph has no place for it that a write takes along: a second request would be a version more.
      device: null,
      version: number === undefined ? facts.cTag : `${number + drive.aheadOf(facts)}.0`,
    };
  };

  const markOf = (facts: ItemFacts): string | null => {
    if (!facts.description.startsWith(LIST_MARK)) return null;
    const id = facts.description.slice(LIST_MARK.length);
    return LIST_ID.test(id) ? id : null;
  };

  /** The lists among a folder's files. */
  const listsOf = async (files: readonly ItemFacts[]): Promise<RemoteFile[]> => {
    const texts = files.filter((facts) => /\.md$/i.test(facts.name));
    const out = texts.flatMap((facts) => {
      const id = markOf(facts);
      return id === null ? [] : [remote(facts, 'list', id)];
    });
    const known = new Set(out.map((file) => file.flintId));
    for (const facts of texts) {
      if (markOf(facts) !== null || facts.size > LIST_LIMIT) continue;
      const key = `${facts.ref.item} ${facts.cTag}`;
      let id = told.get(key);
      if (id === undefined) {
        try {
          id = listIdOf(await drive.read(facts.ref));
        } catch (error) {
          // Gone since it was listed, or refused: it hides no other, and is asked again next time.
          if (error instanceof DriveError && error.problem === 'other') continue;
          throw error;
        }
        told.set(key, id);
      }
      // A copy someone made by hand of a list that is there: not another device's list.
      if (id === null || !LIST_ID.test(id) || known.has(id)) continue;
      known.add(id);
      const again = marked.has(facts.ref.item);
      out.push(remote(again ? facts : await drive.describe(facts.ref, LIST_MARK + id), 'list', id));
      // (Not when that failed: it is tried again.)
      marked.add(facts.ref.item);
    }
    return out;
  };

  const subfolder = async (folderId: string, kind: 'attachment' | 'meta'): Promise<DriveRef> => {
    const key = `${folderId}/${kind}`;
    const known = subfolders.get(key);
    if (known) return known;
    const made = await drive.childFolder(await drive.ownFile(folderId), SUBFOLDERS[kind]);
    subfolders.set(key, made);
    return made;
  };

  const own = (file: Pick<RemoteFile, 'id'>): Promise<DriveRef> => drive.ownFile(file.id);

  /** Renames a file, to the first name free when its own is taken. */
  const rename = async (ref: DriveRef, name: string, suffix: string): Promise<ItemFacts> => {
    for (let number = 0; ; number++) {
      try {
        return await drive.rename(ref, `${name}${number === 0 ? '' : ` ${number}`}${suffix}`);
      } catch (error) {
        if (!isTaken(error) || number >= NAMES) throw error;
      }
    }
  };

  return {
    async folder(knownId, name): Promise<RemoteFolder> {
      const at = (facts: { ref: DriveRef; path: readonly string[] }): RemoteFolder => ({
        id: facts.ref.item,
        path: ['My files', ...facts.path].join(' › '),
      });
      if (knownId === null) return at(await drive.appFolder(name === 'Flint' ? null : name));
      try {
        return at(await drive.folderAt(await drive.ownFile(knownId)));
      } catch (error) {
        if (isMissing(error)) throw new DriveError('folder-gone');
        throw error;
      }
    },

    async list(folderId): Promise<RemoteFile[]> {
      const folder = await drive.ownFile(folderId);
      // Attachments, their subfolder known from before, are listed at the same time (D-199); never the
      // bookkeeping: `compat.json` could be from before a move that emptied the place (D-197).
      const early = new Map<string, Promise<readonly ItemFacts[] | null>>();
      const known = subfolders.get(`${folderId}/attachment`);
      // (One that is gone, or refused: asked again below if it is there after all.)
      if (known)
        early.set(
          known.item,
          drive.children(known).then(
            (found) => found.files,
            () => null,
          ),
        );
      const { files, folders } = await drive.children(folder).catch((error: unknown) => {
        if (isMissing(error)) throw new DriveError('folder-gone');
        throw error;
      });
      const inside = async (kind: 'attachment' | 'meta'): Promise<RemoteFile[]> => {
        const key = `${folderId}/${kind}`;
        const found = folders.find((each) => each.name === SUBFOLDERS[kind]);
        if (!found) {
          subfolders.delete(key);
          return [];
        }
        subfolders.set(key, found.ref);
        const inner = (await early.get(found.ref.item)) ?? (await drive.children(found.ref)).files;
        return inner.map((facts) => remote(facts, kind, facts.name));
      };
      const [lists, attachments, meta] = await Promise.all([
        listsOf(files),
        inside('attachment'),
        inside('meta'),
      ]);
      return [...lists, ...attachments, ...meta];
    },

    async read(file, onBytes): Promise<Uint8Array> {
      return drive.read(await own(file), onBytes);
    },

    async create(folderId, kind, name, flintId, content): Promise<RemoteFile> {
      if (kind === 'list') {
        const folder = await drive.ownFile(folderId);
        return remote(
          await drive.create(folder, `${name}.md`, content, LIST_MARK + flintId),
          'list',
          flintId,
        );
      }
      try {
        const folder = await subfolder(folderId, kind);
        return remote(await drive.createNamed(folder, name, content), kind, flintId);
      } catch (error) {
        // Another device made it a moment ago: the next run reads it, and merges.
        if (isTaken(error)) throw new DriveError('changed', 'one of that name was just made');
        // The subfolder was removed by hand: looked for, or made, again.
        if (isMissing(error)) subfolders.delete(`${folderId}/${kind}`);
        throw error;
      }
    },

    async update(file, content, { name, expect }): Promise<RemoteFile> {
      const ref = await own(file);
      let facts: ItemFacts | null = null;
      if (content) facts = await drive.write(ref, content, expect ?? (await drive.info(ref)).cTag);
      if (name !== undefined) facts = await rename(ref, name, file.kind === 'list' ? '.md' : '');
      return remote(facts ?? (await drive.info(ref)), file.kind, file.flintId);
    },

    async versions(file): Promise<RemoteVersion[]> {
      return (await drive.revisions(await own(file))).map(({ id, cTag, modifiedTime }) => ({
        id,
        revision: cTag,
        modifiedTime,
      }));
    },

    async readVersion(file, version): Promise<Uint8Array> {
      const ref = await own(file);
      try {
        return await drive.readVersion(ref, version);
      } catch (error) {
        if (!(error instanceof GraphError) || error.status !== 400) throw error;
        // The newest one is only to be had as the file itself, read by its content's tag.
        const cTag = (await drive.revisions(ref)).find((each) => each.id === version)?.cTag;
        if (cTag === undefined) throw error;
        return drive.readRevision(ref, cTag);
      }
    },

    async trash(file): Promise<void> {
      try {
        await drive.trash(await own(file));
      } catch (error) {
        // Another device's delete came first.
        if (!isMissing(error)) throw error;
      }
    },

    async restore(file): Promise<RemoteFile | null> {
      const ref = await own(file);
      try {
        await drive.restore(ref);
      } catch (error) {
        if (isMissing(error)) return null;
        // One that isn't in the recycle bin (put back by another device) answers so. An organisation's
        // answers alike wherever the file is: whether it is there is asked below.
        if (!isTaken(error) && !isUnsupported(error)) throw error;
      }
      try {
        return remote(await drive.info(ref), file.kind, file.flintId);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
  };
}
