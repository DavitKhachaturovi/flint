import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { StyleSheet, type View } from 'react-native';
import { Gesture, type GestureType } from 'react-native-gesture-handler';
import Animated, {
  LayoutAnimationConfig,
  measure,
  scrollTo,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withSpring,
  withTiming,
  type AnimatedRef,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { tick } from '../flint';
import { color, duration, radius } from '../theme';

/**
 * Dragging to reorder (TASK-01, D-54, docs/03 §8): in the edit mode a row's handle lifts it (MOB-19);
 * it moves up and down only, the other rows slide out of its way, and near an edge the list scrolls.
 * The lifted row is a copy over the list, so nothing covers or cuts it. Holding a row only ever opens
 * its menu.
 */

export const HOLD_MS = 350;
/** The handle drags at once: before the list, which scrolls after some 8 px, takes the finger. */
const START = 2;
const EDGE = 90;
const SCROLL_STEP = 9;

export interface Reorder {
  readonly scrollRef: AnimatedRef<Animated.ScrollView>;
  readonly areaRef: AnimatedRef<View>;
  /** The row that is lifted, for its copy; null when none is. */
  readonly lifted: string | null;
  readonly shared: {
    readonly keys: SharedValue<readonly string[]>;
    readonly heights: SharedValue<Record<string, number>>;
    readonly active: SharedValue<string>;
    readonly from: SharedValue<number>;
    readonly to: SharedValue<number>;
    /** Where the copy is, from the top of the area. */
    readonly top: SharedValue<number>;
    /** The copy is on screen: the row itself hides. */
    readonly copied: SharedValue<boolean>;
    /** The new order is drawn; the lifted row's copy is still on its way out. */
    readonly landed: SharedValue<boolean>;
  };
  readonly lift: (key: string) => void;
  readonly drop: (key: string, to: number) => void;
  readonly move: {
    readonly finger: SharedValue<number>;
    readonly start: SharedValue<number>;
    readonly startScroll: SharedValue<number>;
    readonly scroll: SharedValue<number>;
  };
}

/** `keys`: the rows in order; `onDrop` puts one at a place among the others. */
export function useReorder(
  keys: readonly string[],
  onDrop: (key: string, to: number) => Promise<unknown>,
): Reorder {
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const areaRef = useAnimatedRef<View>();
  const scroll = useScrollOffset(scrollRef);
  const [lifted, setLifted] = useState<string | null>(null);
  const order = useSharedValue<readonly string[]>(keys);
  const heights = useSharedValue<Record<string, number>>({});
  const active = useSharedValue('');
  const from = useSharedValue(0);
  const to = useSharedValue(0);
  const top = useSharedValue(0);
  const copied = useSharedValue(false);
  const landed = useSharedValue(false);
  const finger = useSharedValue(0);
  const start = useSharedValue(0);
  const startScroll = useSharedValue(0);

  const joined = keys.join('\n');
  useLayoutEffect(() => {
    order.value = joined === '' ? [] : joined.split('\n');
    // Dropped: the rows are drawn in their new order, so none is moved aside any more.
    if (active.value !== '') landed.value = true;
  }, [active, joined, landed, order]);

  // Near an edge the list goes on under the finger; the lifted row's place follows.
  const edges = useFrameCallback(() => {
    if (active.value === '') return;
    const area = measure(areaRef);
    if (!area) return;
    const at = finger.value - area.pageY;
    const step = at < EDGE ? -1 : at > area.height - EDGE ? 1 : 0;
    if (step !== 0) scrollTo(scrollRef, 0, scroll.value + step * SCROLL_STEP, false);
    const moved = top.value - start.value + scroll.value - startScroll.value;
    const rows = order.value;
    let next = from.value;
    let passed = 0;
    for (let i = from.value + 1; moved > 0 && i < rows.length; i++) {
      const height = heights.value[rows[i] ?? ''] ?? 56;
      if (moved < passed + height / 2) break;
      passed += height;
      next = i;
    }
    for (let i = from.value - 1; moved < 0 && i >= 0; i--) {
      const height = heights.value[rows[i] ?? ''] ?? 56;
      if (-moved < passed + height / 2) break;
      passed += height;
      next = i;
    }
    to.value = next;
  }, false);
  const { setActive } = edges;

  const reset = useCallback((): void => {
    setActive(false);
    active.value = '';
    copied.value = false;
    setLifted(null);
  }, [active, copied, setActive]);
  const lift = useCallback(
    (key: string): void => {
      tick();
      setLifted(key);
      setActive(true);
    },
    [setActive],
  );
  const drop = useCallback(
    (key: string, place: number): void => {
      void onDrop(key, place).finally(() => requestAnimationFrame(reset));
    },
    [onDrop, reset],
  );

  return {
    scrollRef,
    areaRef,
    lifted,
    lift,
    drop,
    shared: { keys: order, heights, active, from, to, top, copied, landed },
    move: { finger, start, startScroll, scroll },
  };
}

/** Holding opens the menu, while the finger is still down; without one it does nothing. */
export function useHold(onMenu: (() => void) | undefined): GestureType {
  const latest = useRef(onMenu);
  latest.current = onMenu;
  const canHold = onMenu !== undefined;
  const held = useCallback((): void => {
    tick();
    latest.current?.();
  }, []);
  return useMemo(
    () =>
      Gesture.LongPress()
        .enabled(canHold)
        .minDuration(HOLD_MS)
        .onStart(() => {
          scheduleOnRN(held);
        }),
    [canHold, held],
  );
}

/** `hold` opens the row's menu; `drag` is for its handle, while it can be moved. */
export interface RowGestures {
  readonly hold: GestureType;
  readonly drag: GestureType | undefined;
}

/** One row: measured, moved aside, lifted. Its child gets both gestures. */
export function ReorderRow(props: {
  readonly reorder: Reorder;
  readonly id: string;
  /** It can be moved now, by its handle. */
  readonly movable: boolean;
  /** Room in it above what is lifted. */
  readonly above?: number;
  /** Not while editing: there holding does nothing. */
  readonly onMenu?: (() => void) | undefined;
  readonly children: (gestures: RowGestures) => ReactNode;
}): ReactElement {
  const { reorder, id, movable, onMenu, above = 0 } = props;
  const { shared, move, areaRef, lift, drop } = reorder;
  const { keys, heights, active, from, to, top, copied, landed } = shared;
  const ref = useAnimatedRef<View>();

  const hold = useHold(onMenu);
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(START)
        .onStart((event) => {
          if (active.value !== '') return;
          const row = measure(ref);
          const area = measure(areaRef);
          const index = keys.value.indexOf(id);
          if (!row || !area || index < 0) return;
          from.value = index;
          to.value = index;
          move.start.value = row.pageY - area.pageY + above;
          move.startScroll.value = move.scroll.value;
          move.finger.value = event.absoluteY;
          top.value = move.start.value;
          landed.value = false;
          active.value = id;
          scheduleOnRN(lift, id);
        })
        .onUpdate((event) => {
          if (active.value !== id) return;
          move.finger.value = event.absoluteY;
          top.value = move.start.value + event.translationY;
        })
        .onFinalize(() => {
          if (active.value !== id) return;
          let end = move.start.value - (move.scroll.value - move.startScroll.value);
          const step = to.value > from.value ? 1 : -1;
          for (let i = from.value; i !== to.value; i += step)
            end += step * (heights.value[keys.value[i + step] ?? ''] ?? 56);
          top.value = withSpring(end, { duration: duration.base, dampingRatio: 1 });
          scheduleOnRN(drop, id, to.value);
        }),
    [above, active, areaRef, drop, from, heights, id, keys, landed, lift, move, ref, to, top],
  );

  const aside = useAnimatedStyle(() => {
    if (active.value === '') return { opacity: 1, transform: [{ translateY: 0 }] };
    if (active.value === id)
      return { opacity: copied.value ? 0 : 1, transform: [{ translateY: 0 }] };
    if (landed.value) return { opacity: 1, transform: [{ translateY: 0 }] };
    const index = keys.value.indexOf(id);
    const height = heights.value[active.value] ?? 56;
    const shift =
      index > from.value && index <= to.value
        ? -height
        : index < from.value && index >= to.value && index >= 0
          ? height
          : 0;
    return {
      opacity: 1,
      transform: [{ translateY: withTiming(shift, { duration: 150 }) }],
    };
  });

  return (
    <Animated.View
      ref={ref}
      collapsable={false}
      onLayout={({ nativeEvent }) => {
        const { height } = nativeEvent.layout;
        heights.modify((all) => {
          'worklet';
          all[id] = height;
          return all;
        });
      }}
      style={aside}
    >
      {props.children({ hold, drag: movable ? drag : undefined })}
    </Animated.View>
  );
}

/** The lifted row's copy, over the list. */
export function ReorderCopy(props: {
  readonly reorder: Reorder;
  readonly children: ReactNode;
}): ReactElement | null {
  const { lifted, shared } = props.reorder;
  const { top, copied } = shared;
  const place = useAnimatedStyle(() => ({ transform: [{ translateY: top.value }] }));
  if (lifted === null) return null;
  return (
    <Animated.View
      pointerEvents="none"
      onLayout={() => {
        copied.value = true;
      }}
      style={[styles.copy, place]}
    >
      {/* A part of it that fades would keep the copy over its row, the rest already gone. */}
      <LayoutAnimationConfig skipEntering skipExiting>
        {props.children}
      </LayoutAnimationConfig>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  copy: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    overflow: 'hidden',
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundFloat,
    boxShadow: '0 12px 28px rgba(0, 0, 0, 0.6)',
  },
});
