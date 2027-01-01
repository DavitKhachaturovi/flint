import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { quickCapture } from '../modules/flint-widgets';
import { useFlint } from './flint';

interface Places {
  readonly tile: boolean;
  readonly bar: boolean;
}

const look = (): Places => ({ tile: quickCapture.hasTile(), bar: quickCapture.hasBar() });

/** MOB-23: whether the tile and the write bar are on this phone, and how they get there. */
export function useQuickPlaces(): {
  readonly there: Places;
  readonly addTile: () => void;
  readonly addBar: () => void;
} {
  const { say } = useFlint();
  const [there, setThere] = useState(look);
  // Android asks in a window of its own; the tile or the bar may also be taken away elsewhere.
  useEffect(() => {
    const again = (): void => setThere(look());
    const state = AppState.addEventListener('change', again);
    const focus = AppState.addEventListener('focus', again);
    return () => {
      state.remove();
      focus.remove();
    };
  }, []);
  const addTile = useCallback(
    (): void =>
      void quickCapture.addTile().then(
        (asked) => {
          setThere(look());
          if (!asked)
            say(
              `Swipe down twice from the top, tap the pencil, and drag “${quickCapture.name}” in`,
            );
        },
        () => say('The tile couldn’t be added'),
      ),
    [say],
  );
  const addBar = useCallback((): void => {
    if (!quickCapture.addBar())
      say('Hold an empty place on the home screen, tap Widgets, and choose Flint');
  }, [say]);
  return { there, addTile, addBar };
}
