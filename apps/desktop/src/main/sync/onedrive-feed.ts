/**
 * OneDrive's change feed for one account (S5, docs/05 §5, R-S4 in docs/06 §8): which of its spaces'
 * files changed since the last call. The account's own OneDrive answers for all its files in one
 * call; in someone else's only each shared file can be asked (their whole drive shows a member
 * nothing). A file counts as changed when its eTag is another than the last one seen, so an answer
 * that repeats a file starts nothing. The account's own drive is watched also with no space here:
 * another device of yours may make one (its `.flintmine` is named then, D-195).
 */
import type { FeedSource } from './change-feed.js';
import { GraphError, packRef, unpackRef, type DriveRef, type OneDrive } from './onedrive.js';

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
    await Promise.all([ownDrive(), ...[...shared].map(([file, ref]) => sharedFile(file, ref))]);
    return next;
  };

  return {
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
