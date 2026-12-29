import { useCallback, useRef, type ReactElement, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { FlintContext, useFlint } from '../flint';
import { duration } from '../theme';

/** How far a page rises as it comes, as on the PC (docs/03 §5). */
const RISE = 8;
/** It starts to be seen at once: from nothing, there would be an empty frame between two pages. */
const SEEN = 0.35;

/** Which page shows and where the bar's pill is, on the drawing side. */
export interface TabMotion {
  readonly shown: SharedValue<number>;
  readonly come: SharedValue<number>;
  readonly pill: SharedValue<number>;
}

/**
 * Changes the page in one frame, without waiting for React: the old one is gone, the new one comes,
 * the pill sets off. Said twice, it goes on as it was.
 */
export function useTabMotion(first: number): readonly [TabMotion, (to: number) => void] {
  const shown = useSharedValue(first);
  const come = useSharedValue(1);
  const pill = useSharedValue(first);
  const at = useRef(first);
  const show = useCallback(
    (to: number): void => {
      if (at.current === to) return;
      at.current = to;
      const timing = { duration: duration.base, easing: Easing.out(Easing.cubic) };
      shown.value = to;
      come.value = 0;
      come.value = withTiming(1, timing);
      pill.value = withTiming(to, timing);
    },
    [come, pill, shown],
  );
  return [{ shown, come, pill }, show];
}

/**
 * One of the bottom bar's pages. All of them stay, out of sight and at rest: changing the tab has
 * nothing to build, and each keeps where it was scrolled to. Taking a page away instead would leave
 * its rows fading out over the next one.
 */
export function TabPage(props: {
  readonly on: boolean;
  readonly index: number;
  readonly motion: TabMotion;
  readonly children: ReactNode;
}): ReactElement {
  const { on, index } = props;
  const { shown, come } = props.motion;
  const flint = useFlint();
  // Out of sight it keeps what it showed: a change elsewhere doesn't draw it until it is wanted.
  const held = useRef({ flint, children: props.children });
  if (on) held.current = { flint, children: props.children };
  const place = useAnimatedStyle(() =>
    shown.value === index
      ? {
          opacity: SEEN + (1 - SEEN) * come.value,
          transform: [{ translateY: (1 - come.value) * RISE }],
        }
      : { opacity: 0, transform: [{ translateY: 0 }] },
  );
  return (
    <Animated.View
      pointerEvents={on ? 'auto' : 'none'}
      importantForAccessibility={on ? 'auto' : 'no-hide-descendants'}
      style={[StyleSheet.absoluteFill, place]}
    >
      <FlintContext.Provider value={held.current.flint}>
        {held.current.children}
      </FlintContext.Provider>
    </Animated.View>
  );
}
