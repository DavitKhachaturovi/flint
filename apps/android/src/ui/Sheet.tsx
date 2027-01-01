import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ScrollViewProps,
} from 'react-native';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { color, duration, font, radius, shadow } from '../theme';
import { Icon, type IconName } from './icons';
import { Come } from './presence';

/** Whether the sheet is open, and who to tell when it has gone (App's sheets, in their order). */
export interface SheetTurnValue {
  readonly on: boolean;
  readonly gone: () => void;
}
export const SheetTurn = createContext<SheetTurnValue>({
  on: true,
  gone: () => undefined,
});

/** The swipe that closes the sheet, for what scrolls in it. */
const Pull = createContext<RefObject<GestureType | undefined> | null>(null);

/**
 * What scrolls in a sheet keeps its own swipes (D-231): the sheet isn't pulled down with them, only
 * by its bar and what is around the list. `long`: there is something to scroll; a short menu is
 * pulled anywhere.
 */
export function OwnScroll(props: {
  readonly long: boolean;
  readonly children: ReactElement;
}): ReactElement {
  const pull = useContext(Pull);
  const { long } = props;
  const own = useMemo(() => {
    const native = Gesture.Native();
    return long && pull ? native.blocksExternalGesture(pull) : native;
  }, [long, pull]);
  return <GestureDetector gesture={own}>{props.children}</GestureDetector>;
}

/** A list in a sheet. */
export function SheetScroll(props: ScrollViewProps): ReactElement {
  const [room, setRoom] = useState(0);
  const [content, setContent] = useState(0);
  return (
    <OwnScroll long={content > room + 1}>
      <ScrollView
        {...props}
        onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => setContent(height)}
      />
    </OwnScroll>
  );
}

/**
 * A sheet from the bottom (docs/03 §8): it rises over a dimmed screen; a swipe down, a tap outside
 * or Android's back closes it.
 */
export function Sheet(props: {
  readonly label: string;
  readonly onClose: () => void;
  /** The room under what is in it, 12 px unless said. */
  readonly foot?: number;
  readonly children: ReactNode;
}): ReactElement {
  const { onClose } = props;
  const { on, gone } = useContext(SheetTurn);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Over Android's thin gesture line there is room already; its three buttons need some more.
  const room = insets.bottom > 32 ? insets.bottom + 8 : Math.max(props.foot ?? 12, insets.bottom);
  const pulled = useSharedValue(0);

  useEffect(() => {
    if (!on) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [on, onClose]);

  // The keyboard covers the phone's own bottom bar: no room is kept for that above it.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const listeners = [
      Keyboard.addListener('keyboardDidShow', () => setTyping(true)),
      Keyboard.addListener('keyboardDidHide', () => setTyping(false)),
    ];
    return () => listeners.forEach((listener) => listener.remove());
  }, []);

  // A field in it keeps Android's keyboard up after it is gone, unless told.
  useEffect(() => (on ? () => Keyboard.dismiss() : undefined), [on]);

  const pullRef = useRef<GestureType | undefined>(undefined);
  const pull = Gesture.Pan()
    .withRef(pullRef)
    .activeOffsetY(8)
    .failOffsetX([-24, 24])
    .onUpdate((event) => {
      pulled.value = Math.max(0, event.translationY);
    })
    .onEnd((event) => {
      if (event.translationY > 90 || event.velocityY > 900) scheduleOnRN(onClose);
      else pulled.value = withSpring(0, { duration: duration.sheet });
    });
  const place = useAnimatedStyle(() => ({ transform: [{ translateY: pulled.value }] }));

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={on ? 'auto' : 'none'}
      accessibilityViewIsModal={on}
    >
      <Come on={on} fresh way="dim" style={[StyleSheet.absoluteFill, styles.scrim]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.fill}
        />
      </Come>
      <KeyboardAvoidingView behavior="padding" style={styles.bottom} pointerEvents="box-none">
        <Come on={on} fresh way="bottom" far={height} onGone={gone}>
          <View accessibilityLabel={props.label}>
            <GestureDetector gesture={pull}>
              <Animated.View style={[styles.sheet, { paddingBottom: typing ? 12 : room }, place]}>
                <View style={styles.handle} />
                <Pull.Provider value={pullRef}>{props.children}</Pull.Provider>
              </Animated.View>
            </GestureDetector>
          </View>
        </Come>
      </KeyboardAvoidingView>
    </View>
  );
}

/** One choice in a sheet's menu. */
export function SheetRow(props: {
  readonly text: string;
  readonly onPress: () => void;
  readonly icon?: IconName;
  readonly mark?: ReactElement;
  readonly detail?: string;
  readonly on?: boolean;
  /** No place for an icon before it. */
  readonly plain?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      {...(props.on !== undefined && { accessibilityState: { selected: props.on } })}
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {!props.plain && (
        <View style={styles.rowIcon}>
          {props.mark ?? (props.icon && <Icon name={props.icon} />)}
        </View>
      )}
      <Text numberOfLines={1} style={styles.rowText}>
        {props.text}
      </Text>
      {props.detail !== undefined && <Text style={styles.rowDetail}>{props.detail}</Text>}
      {props.on && <Icon name="check" size={18} color={color.textHighlight} weight={2.4} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scrim: { backgroundColor: color.scrim },
  bottom: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.groundFloat,
    borderTopLeftRadius: radius.popup,
    borderTopRightRadius: radius.popup,
    boxShadow: shadow.sheet,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 14,
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.handle,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 52,
    marginHorizontal: -6,
    paddingHorizontal: 10,
    borderRadius: radius.row,
  },
  rowPressed: { backgroundColor: color.groundAction },
  rowIcon: { width: 22, alignItems: 'center' },
  rowText: { flex: 1, fontFamily: font.regular, fontSize: 16, color: color.textBody },
  rowDetail: { fontFamily: font.mono, fontSize: 12.5, color: color.textMuted },
});
