import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { FlintContext, useFlint } from '../flint';
import { duration } from '../theme';

/** How far a page rises as it comes, as on the PC (docs/03 §5). */
const RISE = 8;

/**
 * One of the bottom bar's pages. All of them stay, out of sight and at rest: changing the tab has
 * nothing to build, the old page is gone in the same frame, and each keeps where it was scrolled to.
 * Taking a page away instead would leave its rows fading out over the next one.
 */
export function TabPage(props: {
  readonly on: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { on } = props;
  const flint = useFlint();
  // Out of sight it keeps what it showed: a change elsewhere doesn't draw it until it is wanted.
  const held = useRef({ flint, children: props.children });
  if (on) held.current = { flint, children: props.children };
  const come = useSharedValue(1);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      come.value = on ? 1 : 0;
      return;
    }
    come.value = on
      ? withTiming(1, { duration: duration.base, easing: Easing.out(Easing.cubic) })
      : 0;
  }, [come, on]);
  const coming = useAnimatedStyle(() => ({
    opacity: come.value,
    transform: [{ translateY: (1 - come.value) * RISE }],
  }));
  return (
    <View
      pointerEvents={on ? 'auto' : 'none'}
      importantForAccessibility={on ? 'auto' : 'no-hide-descendants'}
      style={[StyleSheet.absoluteFill, !on && styles.away]}
    >
      <Animated.View style={[styles.page, coming]}>
        <FlintContext.Provider value={held.current.flint}>
          {held.current.children}
        </FlintContext.Provider>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 }, away: { opacity: 0 } });
