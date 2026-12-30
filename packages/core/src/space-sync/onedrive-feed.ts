/**
 * OneDrive's change feed for one account (S5, docs/05 §5, R-S4 in docs/06 §8): which of its spaces'
 * files changed since the last call. The account's own OneDrive answers for all its files in one
 * call; in someone else's only each shared file can be asked (their whole drive shows a member
 * nothing). A file counts as changed when its eTag is another than the last one seen, so an answer
 * that repeats a file starts nothing. The account's own drive is watched also with no space here:
 * another device of yours may make one (its `.flintmine` is named then, D-195).
 */
import type { FeedSource, FileContent } from './change-feed.js';
import {
  GraphError,
  packRef,
  unpackRef,
  type DriveRef,
  type OneDrive,
} from '../microsoft/index.js';

/** What is watched: each with where to ask next (null: gone, the space's round says why). */
interface Watched {
  /** The account's own drive. */
  own: string | null;
  /** The own files watched so far: a new one is asked for once. */
  readonly mine: readonly string[];
  /** `.flintmine` files of no space here, with their eTag last seen. */
  readonly others: Record<string, string>;
  /** Others' files, by `packRef`. */
  readonly shared: Record<string, string | null>;
  /** The eTag last seen, by `packRef`. */
  readonly seen: Record<string, string>;
}

const DELETED = 'deleted';
/** At most two requests a second for an account (D-199): several files of others' are one each. */
const EACH_MS = 500;
/** How many requests a look takes, by account (a feed is made anew for each look). */
const asks = new WeakMap<OneDrive, number>();

export function oneDriveFeed(
  drive: OneDrive,
  /** The spaces' files this account syncs, by `packRef` (read again at each call). */
  files: () => Iterable<string>,
): FeedSource {
  /** The files by whose drive they are in. */
  const sorted = async (): Promise<{ own: Map<string, string>; shared: Map<string, DriveRef> }> => {
    const own = new Map<string, string>();
    const shared = new Map<string, DriveRef>();
    for (const file of files()) {
      const ref = unpackRef(file);
      if (!ref) continue;
      if (await drive.owns(ref)) own.set(ref.item.toLowerCase(), file);
      else shared.set(file, ref);
    }
    return { own, shared };
  };

  /** Each file asked for its changes: those another than last seen are added to `changed`. */
  const advance = async (known: Watched, changed: Set<string>): Promise<Watched> => {
    const { own, shared } = await sorted();
    const next: Watched = {
      own: null,
      mine: [...own.values()],
      others: { ...known.others },
      shared: {},
      seen: {},
    };
    for (const file of [...own.values(), ...shared.keys()]) {
      const seen = known.seen[file];
      if (seen !== undefined) next.seen[file] = seen;
    }
    const note = (file: string, eTag: string | null): void => {
      if (eTag === null || next.seen[file] !== eTag) changed.add(file);
      if (eTag !== null) next.seen[file] = eTag;
    };
    const ownDrive = async (): Promise<void> => {
      // A file watched from now on: what changed before is asked for once.
      for (const file of own.values()) if (!known.mine.includes(file)) changed.add(file);
      if (known.own === null) {
        next.own = await drive.startChanges(null);
        return;
      }
      const answer = await drive.changesSince(known.own);
      next.own = answer.next;
      for (const item of answer.items) {
        const file = own.get(item.id.toLowerCase());
        if (file !== undefined) note(file, item.deleted ? DELETED : item.eTag);
        else if (/\.flintmine$/i.test(item.name) && !item.deleted) {
          const other = packRef(await drive.ownFile(item.id));
          if (item.eTag === null || next.others[other] !== item.eTag) changed.add(other);
          if (item.eTag !== null) next.others[other] = item.eTag;
        }
      }
    };
    const sharedFile = async (file: string, ref: DriveRef): Promise<void> => {
      const link = known.shared[file];
      if (link === null) {
        next.shared[file] = null;
        return;
      }
      try {
        if (link === undefined) {
          next.shared[file] = await drive.startChanges(ref);
          changed.add(file);
          return;
        }
        const answer = await drive.changesSince(link);
        next.shared[file] = answer.next;
        const mine = answer.items.filter(
          (item) => item.id.toLowerCase() === ref.item.toLowerCase(),
        );
        const last = mine.at(-1);
        if (last) note(file, last.deleted ? DELETED : last.eTag);
      } catch (error) {
        // Removed from the space, or its files gone: the round finds out; the other files go on.
        if (!(error instanceof GraphError) || error.status !== 404) throw error;
        next.shared[file] = null;
        changed.add(file);
      }
    };
    asks.set(drive, 1 + shared.size);
    await Promise.all([ownDrive(), ...[...shared].map(([file, ref]) => sharedFile(file, ref))]);
    return next;
  };

  return {
    every: (pace) => Math.max(pace, (asks.get(drive) ?? 1) * EACH_MS),
    changesStart: async () =>
      // The rounds at start-up cover what changed before it, so what this names isn't told.
      JSON.stringify(
        await advance({ own: null, mine: [], others: {}, shared: {}, seen: {} }, new Set()),
      ),
    changes: async (token) => {
      const changed = new Set<string>();
      const next = await advance(JSON.parse(token) as Watched, changed);
      return { fileIds: [...changed], token: JSON.stringify(next) };
    },
  };
}

/**
 * The changes in the folder your own lists are in (SYNC-01, D-197): asked about the folder, as the
 * whole drive's changes don't show it to an account that gave Flint only that (measured). `folder`:
 * its ID, null while they aren't in this account.
 */
export function oneDriveFolderFeed(drive: OneDrive, folder: () => string | null): FeedSource {
  const start = async (): Promise<string> => {
    const id = folder();
    const link = id === null ? null : await drive.startChanges(await drive.ownFile(id));
    return JSON.stringify({ id, link });
  };
  return {
    changesStart: start,
    changes: async (token) => {
      const known = JSON.parse(token) as { id: string | null; link: string | null };
      // Another folder, or one at last: the sync that found it has seen what is there.
      if (known.id !== folder() || known.link === null)
        return { fileIds: [], token: await start(), spaces: false };
      const { items, next } = await drive.changesSince(known.link);
      // (A folder is named with every change in it.)
      const files = items.filter((item) => item.deleted || !item.folder);
      const contents = new Map<string, FileContent>();
      for (const { id, name, cTag, deleted } of files) {
        contents.delete(id);
        if (!deleted && cTag !== null) contents.set(id, { name, revision: cTag, folder: null });
      }
      return {
        fileIds: files.map((item) => item.id),
        contents,
        token: JSON.stringify({ id: known.id, link: next }),
        spaces: false,
      };
    },
  };
}

/** Nothing to watch (yet): its token is empty, which has whatever comes in its place start. */
export const noFeed: FeedSource = {
  changesStart: () => Promise.resolve(''),
  changes: () => Promise.resolve({ fileIds: [], token: '', spaces: false }),
};

/**
 * Two sources of one account as one. Either may start or end while the account is watched: your own
 * lists move there, or Flint may open its spaces from now on.
 */
export function bothFeeds(one: FeedSource, other: FeedSource): FeedSource {
  return {
    every: (pace) => Math.max(pace, one.every?.(pace) ?? 0, other.every?.(pace) ?? 0),
    changesStart: async () =>
      JSON.stringify(await Promise.all([one.changesStart(), other.changesStart()])),
    changes: async (token) => {
      const [mine = '', theirs = ''] = JSON.parse(token) as string[];
      const ask = async (source: FeedSource, known: string): ReturnType<FeedSource['changes']> =>
        known === ''
          ? { fileIds: [], token: await source.changesStart(), spaces: false }
          : source.changes(known);
      const answers = await Promise.all([ask(one, mine), ask(other, theirs)]);
      return {
        fileIds: answers.flatMap((answer) => [...answer.fileIds]),
        contents: new Map(answers.flatMap((answer) => [...(answer.contents ?? [])])),
        token: JSON.stringify(answers.map((answer) => answer.token)),
        // (Not said means it may be.)
        spaces: answers.some((answer) => answer.spaces !== false && answer.fileIds.length > 0),
      };
    },
  };
}
