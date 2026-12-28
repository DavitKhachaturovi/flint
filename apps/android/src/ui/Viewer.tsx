import { useEffect, type ReactElement } from 'react';
import { BackHandler, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { color, duration } from '../theme';
import { IconButton } from './parts';

const MOST = 6;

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
  const start = useSharedValue({ scale: 1, x: 0, y: 0 });

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [onClose]);

  const remember = (): void => {
    'worklet';
    start.value = { scale: scale.value, x: x.value, y: y.value };
  };
  /** Back inside its edges, or to its place when it isn't zoomed. */
  const settle = (): void => {
    'worklet';
    const zoom = clamp(scale.value, 1, MOST);
    const [farX, farY] = [((zoom - 1) * width) / 2, ((zoom - 1) * height) / 2];
    const spring = { duration: duration.sheet, dampingRatio: 1 };
    scale.value = withSpring(zoom, spring);
    x.value = withSpring(clamp(x.value, -farX, farX), spring);
    y.value = withSpring(clamp(y.value, -farY, farY), spring);
  };
  const pinch = Gesture.Pinch()
    .onStart(remember)
    .onUpdate((event) => {
      scale.value = clamp(start.value.scale * event.scale, 0.7, MOST * 1.3);
      // The point between the fingers stays under them.
      const by = scale.value / start.value.scale - 1;
      x.value = start.value.x - (event.focalX - width / 2 - start.value.x) * by;
      y.value = start.value.y - (event.focalY - height / 2 - start.value.y) * by;
    })
    .onEnd(settle);
  const pan = Gesture.Pan()
    .maxPointers(1)
    .onStart(remember)
    .onUpdate((event) => {
      if (scale.value > 1.01) x.value = start.value.x + event.translationX;
      y.value = start.value.y + event.translationY;
    })
    .onEnd((event) => {
      if (scale.value <= 1.01 && Math.abs(event.translationY) > 110) scheduleOnRN(onClose);
      else settle();
    });
  const twice = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((event) => {
      const zoom = scale.value > 1.01 ? 1 : 2.5;
      const spring = { duration: duration.sheet, dampingRatio: 1 };
      scale.value = withSpring(zoom, spring);
      x.value = withSpring(zoom === 1 ? 0 : (width / 2 - event.x) * (zoom - 1), spring);
      y.value = withSpring(zoom === 1 ? 0 : (height / 2 - event.y) * (zoom - 1), spring);
    });
  const place = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  return (
    <Animated.View
      entering={FadeIn.duration(duration.base)}
      exiting={FadeOut.duration(duration.base)}
      accessibilityViewIsModal
      style={[StyleSheet.absoluteFill, styles.ground]}
    >
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, twice)}>
        <View collapsable={false} style={StyleSheet.absoluteFill}>
          <Animated.Image
            accessibilityLabel={props.name}
            source={{ uri: props.source }}
            resizeMethod="scale"
            resizeMode="contain"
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
