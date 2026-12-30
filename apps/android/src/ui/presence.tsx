import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { duration } from '../theme';
import { present, reordered, type Shown } from '../workspace/presence';

/**
 * Coming and going (docs/03 §5, D-89, D-218). What leaves stays drawn, as it last was, until its
 * movement ends; what comes back meanwhile turns round where it is. Nothing waits for it: the change
 * itself is long made. Off with Android's Remove animations.
 */

const OUT = Easing.out(Easing.cubic);
/** What leaves can't be pressed. */
const pointer = (on: boolean): 'auto' | 'none' => (on ? 'auto' : 'none');

/** A list's rows with those on their way out; `gone` says that one has left. */
export function usePresence<T extends { readonly id: string }>(
  items: readonly T[],
): { readonly rows: readonly Shown<T>[]; readonly gone: (id: string) => void } {
  const before = useRef<readonly Shown<T>[] | null>(null);
  const [, again] = useState(0);
  const rows = present(before.current, items);
  useLayoutEffect(() => {
    before.current = rows;
  });
  const gone = useCallback((id: string): void => {
    before.current = (before.current ?? []).filter(({ item, on }) => on || item.id !== id);
    again((turn) => turn + 1);
  }, []);
  return { rows, gone };
}

/**
 * Whether what stayed changed places just now (sorted, moved, put back): only then do rows glide
 * past each other. Otherwise a row that opens or closes its place carries the others along itself.
 */
export function useGliding(ids: readonly string[]): boolean {
  const joined = ids.join('\n');
  const order = useRef({ joined, at: 0 });
  if (order.current.joined !== joined) {
    const moved = reordered(order.current.joined.split('\n'), ids);
    order.current = { joined, at: moved ? Date.now() : order.current.at };
  }
  return Date.now() - order.current.at < 2 * duration.state;
}

interface Coming {
  readonly on: boolean;
  /** Moves in when it is first drawn; otherwise it is just there. */
  readonly fresh?: boolean;
  readonly children: ReactNode;
  /** What it shows may still change while it leaves: a completed task's check fills. */
  readonly live?: boolean;
  /** It has left. */
  readonly onGone?: () => void;
}

/** 0 away, 1 here; `drawn` until it has left; `held`: what it shows, kept while it leaves. */
function useComing(
  props: Coming,
  ms: { readonly come: number; readonly go: number; readonly wait?: number },
  /** Whether it can start to come: a line's height has to be known. */
  ready: () => boolean = () => true,
) {
  const { on, fresh = false } = props;
  const here = useSharedValue(on && !fresh ? 1 : 0);
  const [drawn, setDrawn] = useState(on);
  const [moving, setMoving] = useState(on && fresh);
  if (on && !drawn) {
    setDrawn(true);
    setMoving(true);
  }
  const held = useRef(props.children);
  if (on || props.live) held.current = props.children;
  const latest = useRef(props.onGone);
  latest.current = props.onGone;
  const was = useRef(on && !fresh);
  const ended = useCallback((now: boolean): void => {
    if (was.current !== now) return;
    setMoving(false);
    if (now) return;
    setDrawn(false);
    latest.current?.();
  }, []);
  const { come, go, wait = 0 } = ms;
  const move = useCallback((): void => {
    if (was.current === on) return;
    was.current = on;
    setMoving(true);
    const to = withTiming(on ? 1 : 0, { duration: on ? come : go, easing: OUT }, (finished) => {
      if (finished) scheduleOnRN(ended, on);
    });
    here.value = on || wait === 0 ? to : withDelay(wait, to);
  }, [come, ended, go, here, on, wait]);
  const start = useRef(ready);
  start.current = ready;
  useEffect(() => {
    if (!on || start.current()) move();
  }, [move, on]);
  return { here, drawn: drawn || on, moving, held: held.current, move };
}

/**
 * A line or block that opens its place and closes it again, what is under it gliding along. `wait`:
 * how long it stays as it is before it goes (a completed task's check fills first).
 */
export function Reveal(
  props: Coming & {
    readonly wait?: number;
    /** The gap of the column it is in: it opens and closes with it. */
    readonly gap?: number;
  },
): ReactElement | null {
  const { gap = 0 } = props;
  /** Its height is known; not once it has left. */
  const measured = useRef(false);
  const { here, drawn, moving, held, move } = useComing(
    props,
    { come: duration.state, go: duration.base, ...(props.wait && { wait: props.wait }) },
    () => measured.current,
  );
  const full = useSharedValue(0);
  // Open and at rest it is as high as what is in it, said each time: a view keeps the last height an
  // animation gave it, and what opened in it later lay over what is below (D-220).
  const place = useAnimatedStyle(() => ({
    height: moving ? full.value * here.value : 'auto',
    marginTop: gap * (here.value - 1),
    opacity: here.value,
  }));
  if (!drawn) {
    measured.current = false;
    return null;
  }
  return (
    <Animated.View pointerEvents={pointer(props.on)} style={[moving && styles.cut, place]}>
      <View
        collapsable={false}
        onLayout={({ nativeEvent }) => {
          full.value = nativeEvent.layout.height;
          measured.current = true;
          if (props.on) move();
        }}
      >
        {held}
      </View>
    </Animated.View>
  );
}

/** The rows of a list that isn't long enough to need recycling. */
export function Rows<T extends { readonly id: string }>(props: {
  readonly items: readonly T[];
  /** While a row is dragged, the rows are moved by the drag alone. */
  readonly still?: boolean;
  /** Its check fills before it goes. */
  readonly wait?: (item: T) => boolean;
  readonly children: (row: Shown<T>, index: number, rows: readonly Shown<T>[]) => ReactNode;
}): ReactElement {
  const { items, still = false, wait } = props;
  const { rows, gone } = usePresence(items);
  const gliding = useGliding(items.map(({ id }) => id)) && !still;
  return (
    <>
      {rows.map((row, index) => (
        <Animated.View
          key={row.item.id}
          {...(gliding && { layout: LinearTransition.duration(duration.state) })}
        >
          <Reveal
            on={row.on}
            fresh={row.fresh}
            live
            {...(wait?.(row.item) && { wait: duration.fast })}
            onGone={() => gone(row.item.id)}
          >
            {props.children(row, index, rows)}
          </Reveal>
        </Animated.View>
      ))}
    </>
  );
}

/** How something laid over the screen comes and goes. */
export type Way = 'fade' | 'swap' | 'dim' | 'right' | 'bottom' | 'rise' | 'pop';
const MS: Readonly<Record<Way, { readonly come: number; readonly go: number }>> = {
  fade: { come: duration.base, go: duration.fast },
  /** A sheet's shade, as long as the sheet moves: one sheet after another keeps it dark. */
  dim: { come: duration.base, go: duration.base },
  right: { come: duration.page, go: duration.state },
  bottom: { come: duration.sheet, go: duration.base },
  rise: { come: duration.base, go: duration.base },
  swap: { come: duration.base, go: duration.fast },
  pop: { come: duration.base, go: duration.fast },
};

/** Something that isn't in the flow, or keeps its room: a screen, a sheet, a bar, a mark. */
export function Come(
  props: Coming & {
    readonly way?: Way;
    readonly style?: StyleProp<ViewStyle>;
    /** How far a screen or sheet has to go; more than its size is never needed. */
    readonly far?: number;
    readonly front?: boolean;
  },
): ReactElement | null {
  const { way = 'fade', far = 0 } = props;
  const { here, drawn, held } = useComing(props, MS[way]);
  const place = useAnimatedStyle(() => {
    const away = 1 - here.value;
    if (way === 'right') return { transform: [{ translateX: away * far }] };
    if (way === 'bottom') return { transform: [{ translateY: away * far }] };
    // It takes the place of something else: seen at once, never an empty screen between the two.
    if (way === 'swap') return { opacity: 0.35 + 0.65 * here.value };
    if (way === 'rise') return { opacity: here.value, transform: [{ translateY: away * 16 }] };
    if (way === 'pop') return { opacity: here.value, transform: [{ scale: 1 - away * 0.4 }] };
    return { opacity: here.value };
  });
  if (!drawn) return null;
  return (
    <Animated.View
      pointerEvents={props.on ? 'box-none' : 'none'}
      importantForAccessibility={props.on && props.front !== false ? 'auto' : 'no-hide-descendants'}
      style={[props.style, place]}
    >
      {held}
    </Animated.View>
  );
}

// Cuts as `hidden` does; but only so is what is in it measured as high as it is, not as its place.
const styles = StyleSheet.create({ cut: { overflow: 'scroll' } });
