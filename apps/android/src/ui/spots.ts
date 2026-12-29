import { useCallback, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

/** Where each screen was scrolled to, while Flint runs (D-91 on the PC, D-218). */
const spots = new Map<string, number>();

/** For a list's or a task's own screen: it opens again where it was left. */
export function useSpot(key: string): {
  readonly y: number;
  readonly keep: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
} {
  const y = useRef(spots.get(key) ?? 0).current;
  const keep = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>): void => {
      spots.set(key, Math.max(0, nativeEvent.contentOffset.y));
    },
    [key],
  );
  return { y, keep };
}
