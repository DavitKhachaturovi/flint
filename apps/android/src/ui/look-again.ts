import { lookAgain } from '@flint/core/sync';
import { useCallback, useEffect, useState } from 'react';
import { phoneFiles } from '../../modules/flint-files';

/** Whether an attachment's file is on this phone; `link` as a note has it, `attachments/…`. */
export async function isHere(link: string): Promise<boolean> {
  try {
    return (await phoneFiles.size(decodeURIComponent(link))) !== null;
  } catch {
    return false;
  }
}

/**
 * A picture whose file may come after the text that shows it (D-222: sync brings a note's text
 * first): `lost` once it couldn't be drawn, until its file is there; `found` counts those times.
 */
export function useLateFile(link: string): {
  readonly missing: boolean;
  readonly found: number;
  readonly lost: () => void;
} {
  const [missing, setMissing] = useState(false);
  const [found, setFound] = useState(0);
  useEffect(() => {
    if (!missing) return undefined;
    let shown = true;
    const wait = async (): Promise<void> => {
      // There, but not a picture that can be drawn: looking again wouldn't change it.
      if ((await isHere(link)) || !shown) return;
      lookAgain({
        exists: () => isHere(link),
        shown: () => shown,
        found: () => {
          setFound((times) => times + 1);
          setMissing(false);
        },
      });
    };
    void wait();
    return () => {
      shown = false;
    };
  }, [link, missing]);
  return { missing, found, lost: useCallback(() => setMissing(true), []) };
}
