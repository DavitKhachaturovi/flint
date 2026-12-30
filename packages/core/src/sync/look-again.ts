/**
 * A file that isn't there yet (MEDIA-01, D-222): a synced note's text can come before its picture,
 * so the file is looked for again, soon at first and then every half a minute, as long as what
 * shows it is on screen.
 */
/** What every platform Flint runs on has beside the language. */
declare const setTimeout: (run: () => void, ms: number) => unknown;

export const LOOK_AGAIN_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000, 30_000];

/** How long a note's own file may be on its way before Flint says that it isn't there. */
export const ON_ITS_WAY_MS = 8000;

export interface LookAgain {
  readonly exists: () => Promise<boolean>;
  /** Whether what waits for the file is still shown; once it isn't, nothing is asked any more. */
  readonly shown: () => boolean;
  readonly found: () => void;
}

export function lookAgain({ exists, shown, found }: LookAgain, look = 0): void {
  const wait = LOOK_AGAIN_MS[look] ?? 30_000;
  setTimeout(() => {
    if (!shown()) return;
    const next = (there: boolean): void => {
      if (!shown()) return;
      if (there) found();
      else lookAgain({ exists, shown, found }, look + 1);
    };
    exists().then(next, () => next(false));
  }, wait);
}
