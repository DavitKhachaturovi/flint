/**
 * OneDrive's change feed for one account (S5, docs/05 §5, R-S4 in docs/06 §8): which of its spaces'
 * files changed since the last call. The account's own OneDrive answers for all its files in one
 * call; in someone else's only each shared file can be asked (their whole drive shows a member
 * nothing). A file counts as changed when its eTag is another than the last one seen, so an answer
 * that repeats a file starts nothing.
 */
import type { FeedSource } from './change-feed.js';
import { GraphError, unpackRef, type DriveRef, type OneDrive } from './onedrive.js';

/** What is watched: each with where to ask next (null: gone, the space's round says why). */
interface Watched {
  /** The account's own drive. */
  own: string | null;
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
    const next: Watched = { own: null, shared: {}, seen: {} };
    for (const file of [...own.values(), ...shared.keys()]) {
      const seen = known.seen[file];
      if (seen !== undefined) next.seen[file] = seen;
    }
    const note = (file: string, eTag: string | null): void => {
      if (eTag === null || next.seen[file] !== eTag) changed.add(file);
      if (eTag !== null) next.seen[file] = eTag;
    };
    const ownDrive = async (): Promise<void> => {
      if (own.size === 0) return;
      if (known.own === null) {
        // The account's first own file: what changed before the feed began is asked for once.
        next.own = await drive.startChanges(null);
        for (const file of own.values()) changed.add(file);
        return;
      }
      const answer = await drive.changesSince(known.own);
      next.own = answer.next;
      for (const item of answer.items) {
        const file = own.get(item.id.toLowerCase());
        if (file !== undefined) note(file, item.deleted ? DELETED : item.eTag);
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
      JSON.stringify(await advance({ own: null, shared: {}, seen: {} }, new Set())),
    changes: async (token) => {
      const changed = new Set<string>();
      const next = await advance(JSON.parse(token) as Watched, changed);
      return { fileIds: [...changed], token: JSON.stringify(next) };
    },
  };
}
