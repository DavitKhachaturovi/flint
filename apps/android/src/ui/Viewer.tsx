import { useEffect, type ReactElement } from 'react';
import { BackHandler, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { color, duration } from '../theme';
import { IconButton } from './parts';
import {
  fitted,
  inside,
  LEAST_HELD,
  MOST,
  MOST_HELD,
  zoomed,
  type Lie,
  type Point,
  type Size,
} from './zoom';

/** MOB-09: a picture over the whole screen: pinch or double-tap to zoom, swipe down to close. */
export function Viewer(props: {
  readonly source: string;
  readonly name: string;
  readonly onOpenWith: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { onClose } = props;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const picture = useSharedValue<Size | null>(null);
  /** Two fingers: where they were last, and how far apart by then. */
  const fingers = useSharedValue<{ readonly at: Point; readonly spread: number } | null>(null);
  const pinching = useSharedValue(false);
  /** Where the picture was held last: it comes back from too large or too small around that. */
  const last = useSharedValue<Point>({ x: width / 2, y: height / 2 });

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [onClose]);

  const screen = { width, height };
  const spring = { duration: duration.sheet, dampingRatio: 1 };
  const lie = (): Lie => {
    'worklet';
    return { scale: scale.value, x: x.value, y: y.value };
  };
  const lay = (next: Lie): void => {
    'worklet';
    scale.value = next.scale;
    x.value = next.x;
    y.value = next.y;
  };
  const glide = (to: Lie): void => {
    'worklet';
    const end = inside(to, screen, fitted(screen, picture.value));
    scale.value = withSpring(end.scale, spring);
    x.value = withSpring(end.x, spring);
    y.value = withSpring(end.y, spring);
  };
  // Each step goes from the one before, so nothing can jump: not the fingers' first distance, not
  // one of them lifted before the other.
  const pinch = Gesture.Pinch()
    .onStart((event) => {
      pinching.value = true;
      fingers.value = { at: { x: event.focalX, y: event.focalY }, spread: event.scale };
    })
    .onUpdate((event) => {
      const before = fingers.value;
      if (event.numberOfPointers < 2 || !before) {
        fingers.value = null;
        return;
      }
      const at = { x: event.focalX, y: event.focalY };
      fingers.value = { at, spread: event.scale };
      const next = clamp(scale.value * (event.scale / before.spread), LEAST_HELD, MOST_HELD);
      const moved = zoomed(lie(), next, before.at, at, screen);
      // Its edges hold while it is pinched, not only afterwards: it would snap to them then.
      lay(inside(moved, screen, fitted(screen, picture.value)));
      last.value = at;
    })
    .onFinalize(() => {
      if (!pinching.value) return;
      pinching.value = false;
      fingers.value = null;
      const now = lie();
      const to = clamp(now.scale, 1, MOST);
      if (to !== now.scale) glide(zoomed(now, to, last.value, last.value, screen));
    });
  const pan = Gesture.Pan()
    .maxPointers(1)
    .onChange((event) => {
      if (pinching.value) return;
      if (scale.value > 1.01) {
        lay(
          inside(
            { scale: scale.value, x: x.value + event.changeX, y: y.value + event.changeY },
            screen,
            fitted(screen, picture.value),
          ),
        );
      } else y.value += event.changeY;
    })
    .onEnd((event, done) => {
      // A second finger ended it: the pinch goes on from here.
      if (!done || pinching.value) return;
      if (scale.value <= 1.01) {
        if (Math.abs(event.translationY) > 110) scheduleOnRN(onClose);
        else glide({ scale: 1, x: 0, y: 0 });
      }
    });
  const twice = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((event) => {
      const at = { x: event.x, y: event.y };
      glide(scale.value > 1.01 ? { scale: 1, x: 0, y: 0 } : zoomed(lie(), 2.5, at, at, screen));
    });
  const place = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  return (
    <Animated.View accessibilityViewIsModal style={[StyleSheet.absoluteFill, styles.ground]}>
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, twice)}>
        <View collapsable={false} style={StyleSheet.absoluteFill}>
          <Animated.Image
            accessibilityLabel={props.name}
            source={{ uri: props.source }}
            resizeMethod="scale"
            resizeMode="contain"
            onLoad={({ nativeEvent: { source } }) => {
              picture.value = { width: source.width, height: source.height };
            }}
            style={[StyleSheet.absoluteFill, place]}
          />
        </View>
      </GestureDetector>
      <View style={[styles.head, { top: insets.top + 6 }]}>
        <IconButton icon="close" label="Close" onPress={onClose} />
        <IconButton icon="more" label="Open with another app" onPress={props.onOpenWith} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  ground: { backgroundColor: color.groundWell },
  head: {
    position: 'absolute',
    left: 6,
    right: 6,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
});
