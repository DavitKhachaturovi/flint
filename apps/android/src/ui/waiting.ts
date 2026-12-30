import { useEffect, useState } from 'react';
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
  if (!waits) return null;
  return {
    what:
      id === null
        ? 'Pictures and files of your lists'
        : `${space?.name ?? ''}’s pictures${size === null ? '' : `, ${megabytes(size)}`}`,
    get: async () => {
      let had = false;
      // (Asked for, so it goes also while nothing syncs on mobile data.)
      await mobile.once(async () => {
        if (id !== null) had = await spaces.sync.getFiles(id);
        else {
          await sync.getFiles();
          had = sync.view.phase === 'synced';
        }
      });
      if (!had) say('That couldn’t be loaded now');
    },
  };
}
