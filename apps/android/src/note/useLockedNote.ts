import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { flintSystem } from '../../modules/flint-system';
import type { Workspace } from '../workspace/workspace';

/** Untouched for this long, an open locked note closes (NOTE-11). */
const LEFT_ALONE_MS = 5 * 60_000;
/** The page over the text has come up by then; only then may Android see the screen again. */
const COVERED_MS = 400;

/** Asks Android whether it is the user, for a note's name. */
export const askToUnlock = (name: string): Promise<'verified' | 'cancelled' | 'none' | 'failed'> =>
  flintSystem.unlock(`Unlock “${name}”`).catch(() => 'failed' as const);

/**
 * NOTE-11, MOB-21 (D-216): the locked note on screen. Opened, Android asks at once; it closes when
 * it is left, when another app or the lock screen comes, and after five minutes untouched. Its text
 * comes from the workspace only while it is open.
 */
export function useLockedNote(options: {
  readonly workspace: Workspace;
  /** The note on screen, as it was opened: another opening is another one. */
  readonly route: object | null;
  readonly id: string | null;
  readonly name: string;
  readonly locked: 'closed' | 'open' | undefined;
  readonly say: (words: string) => void;
}): {
  /** No screen lock on this phone. */
  readonly none: boolean;
  readonly unlock: () => void;
  readonly lockNow: () => void;
  readonly touched: () => void;
  /** Flint sends the user to another app for a photo or file: that isn't leaving. */
  readonly away: { current: boolean };
} {
  const { workspace, route, locked } = options;
  const latest = useRef(options);
  latest.current = options;
  const [none, setNone] = useState(false);
  const asking = useRef(false);
  const away = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const lockNow = useCallback((): void => {
    clearTimeout(timer.current);
    workspace.closeLocked();
  }, [workspace]);
  const touched = useCallback((): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(lockNow, LEFT_ALONE_MS);
  }, [lockNow]);

  const unlock = useCallback((): void => {
    const { id, name, route: from } = latest.current;
    if (asking.current || id === null) return;
    if (!flintSystem.hasScreenLock()) {
      if (latest.current.locked === 'closed') setNone(true);
      return;
    }
    asking.current = true;
    void (async () => {
      try {
        const answer = await askToUnlock(name);
        // Left while Android asked: it stays closed.
        if (latest.current.route !== from) return;
        setNone(answer === 'none');
        if (answer === 'failed') latest.current.say('The phone couldn’t ask. Try again');
        if (answer !== 'verified') return;
        // Before its text is on screen.
        await flintSystem.keepPrivate(true).catch(() => undefined);
        if (latest.current.route !== from) return;
        workspace.openLocked(latest.current.id ?? id);
        touched();
      } finally {
        asking.current = false;
      }
    })();
  }, [touched, workspace]);

  // A note was opened: Android asks at once. Left: it closes.
  useEffect(() => {
    setNone(false);
    if (route && latest.current.locked === 'closed') unlock();
    return lockNow;
  }, [lockNow, route, unlock]);

  const isOpen = locked === 'open';
  useEffect(() => {
    if (!isOpen) return undefined;
    void flintSystem.keepPrivate(true).catch(() => undefined);
    touched();
    const state = AppState.addEventListener('change', (next) => {
      // (Android's own page for the PIN, or the photos Flint asked for, isn't leaving.)
      if (next === 'background' && !asking.current && !away.current) lockNow();
    });
    return () => {
      state.remove();
      // Android draws the card for the recent apps from what was on screen last: it sees the screen
      // again only once Flint is in front and the text is covered.
      const show = (): void =>
        void setTimeout(() => {
          const { locked: now } = latest.current;
          if (now !== 'open') void flintSystem.keepPrivate(false).catch(() => undefined);
        }, COVERED_MS);
      if (AppState.currentState === 'active') return show();
      const back = AppState.addEventListener('change', (next) => {
        if (next !== 'active') return;
        back.remove();
        show();
      });
    };
  }, [isOpen, lockNow, touched]);

  // Back from Android's settings: there may be a screen lock now.
  useEffect(() => {
    if (!none) return undefined;
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active' && flintSystem.hasScreenLock()) setNone(false);
    });
    return () => state.remove();
  }, [none]);

  return { none, unlock, lockNow, touched, away };
}
