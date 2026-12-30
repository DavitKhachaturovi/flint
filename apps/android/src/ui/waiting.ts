import { useEffect, useState, useSyncExternalStore } from 'react';
import { useFlint } from '../flint';
import { linkFolder } from './space-folder';

export const megabytes = (bytes: number): string => {
  const size = bytes / 1_048_576;
  return size < 1 ? 'under 1 MB' : `${size < 10 ? size.toFixed(1) : Math.round(size)} MB`;
};

/** A picture or file that isn't here because it waits for Wi-Fi (D-224 Q3). */
export interface Waiting {
  /** What Get now would load: a space's pictures are one file, so all of them. */
  readonly what: string;
  /** Loads it on this network, once. */
  readonly get: () => Promise<void>;
  /** While it loads: how much has come, 0 to 1. */
  readonly share: number | null;
}

/** Null: nothing waits on this network. `folder`: where the note's files are (`SpaceFolder`). */
export function useWaiting(folder: string, needed = true): Waiting | null {
  const { sync, syncView, spaces, workspace, mobile, mobileView, say } = useFlint();
  const space = workspace.spaces().find((each) => linkFolder(each.folder) === folder);
  const id = space && space.folder !== '' ? space.id : null;
  const synced = id === null ? syncView.email !== null : spaces.view.some((each) => each.id === id);
  const waits = needed && mobileView.filesWait && synced;
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    // (Even that is a request: none while nothing may sync.)
    if (!waits || id === null || mobileView.waits) return undefined;
    let shown = true;
    spaces.sync.filesSize(id).then(
      (bytes) => shown && setSize(bytes),
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [id, mobileView.waits, spaces, waits]);
  const [getting, setGetting] = useState(false);
  const came = useSyncExternalStore(id === null ? sync.subscribe : spaces.subscribe, () =>
    id === null ? sync.filesShare : (spaces.shares.get(id) ?? null),
  );
  // (What is being loaded still shows its bar when Wi-Fi comes back in the middle.)
  if (!waits && !(needed && getting)) return null;
  return {
    share: getting ? (came ?? 0) : null,
    what:
      id === null
        ? 'Pictures and files of your lists'
        : `${space?.name ?? ''}’s pictures${size === null ? '' : `, ${megabytes(size)}`}`,
    get: async () => {
      if (getting) return;
      setGetting(true);
      let had = false;
      // (Asked for, so it goes also while nothing syncs on mobile data.)
      await mobile
        .once(async () => {
          if (id !== null) had = await spaces.sync.getFiles(id);
          else {
            await sync.getFiles();
            had = sync.view.phase === 'synced';
          }
        })
        .finally(() => setGetting(false));
      if (!had) say('That couldn’t be loaded now');
    },
  };
}
