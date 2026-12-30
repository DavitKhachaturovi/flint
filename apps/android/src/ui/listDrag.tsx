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
  Easing,
  measure,
  scrollTo,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type AnimatedRef,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { tick } from '../flint';
import { color, duration, radius } from '../theme';
import { nearest, type Drop, type Placed, type Slot } from '../workspace/lists-lines';

/**
 * Dragging lists and notes between groups (LIST-05, MOB-19). Every row and card has its place from
 * the logic (`layoutOf`), and glides to a new one by itself. The dragged row is the row, no copy of
 * it: it follows the finger over the others, which have already made the room it will take, and on
 * letting go it glides into that room. So nothing is left to jump when the change is saved.
 */

const MOVE = { duration: duration.state, easing: Easing.out(Easing.cubic) };
/** Near an edge of the screen the list scrolls under the finger. */
const EDGE = 90;
const SCROLL_STEP = 9;
/** The handle drags at once: before the list, which scrolls after some 8 px, takes the finger. */
const START = 2;

interface Held {
  readonly key: string;
  readonly drops: readonly Drop[];
  readonly at: number;
}

export interface ListDrag {
  readonly scrollRef: AnimatedRef<Animated.ScrollView>;
  readonly areaRef: AnimatedRef<View>;
  /** The dragged list, until it has landed. */
  readonly key: string | null;
  /** The place it is over: the rows show it already. */
  readonly drop: Drop | null;
  /** A row that was hidden in a folded group is on screen again, or gone for good. */
  readonly release: (key: string) => void;
  readonly shared: {
    /** The row that follows the finger; it may still be landing. */
    readonly active: SharedValue<string>;
    readonly y: SharedValue<number>;
    /** 1 while it is up, 0 once it lies. */
    readonly lift: SharedValue<number>;
    /** 0: it went into a folded group. */
    readonly seen: SharedValue<number>;
  };
  readonly gesture: (key: string, y: SharedValue<number>) => GestureType;
}

export function useListDrag(props: {
  /** The places the list can go to, and which one it has. */
  readonly drops: (key: string) => { readonly drops: readonly Drop[]; readonly at: number };
  readonly onDrop: (key: string, slot: Slot) => Promise<unknown>;
}): ListDrag {
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const areaRef = useAnimatedRef<View>();
  const scroll = useScrollOffset(scrollRef);
  const [held, setHeld] = useState<Held | null>(null);
  const active = useSharedValue('');
  const y = useSharedValue(0);
  const lift = useSharedValue(0);
  const seen = useSharedValue(1);
  /** From the first movement until it has landed: one at a time. */
  const busy = useSharedValue(false);
  const dragging = useSharedValue(false);
  const aims = useSharedValue<readonly number[]>([]);
  const at = useSharedValue(-1);
  const start = useSharedValue(0);
  const startScroll = useSharedValue(0);
  const way = useSharedValue(0);
  const finger = useSharedValue(0);

  const latest = useRef(props);
  latest.current = props;
  const mine = useRef<Held | null>(null);

  const choose = useCallback((next: number): void => {
    const now = mine.current;
    if (!now || now.at === next) return;
    const into = now.drops[next]?.into ?? null;
    if (into !== null && into !== now.drops[now.at]?.into) tick();
    mine.current = { ...now, at: next };
    setHeld(mine.current);
  }, []);
  const frames = useFrameCallback(() => {
    if (!dragging.value) return;
    const area = measure(areaRef);
    if (area) {
      const from = finger.value - area.pageY;
      const step = from < EDGE ? -1 : from > area.height - EDGE ? 1 : 0;
      if (step !== 0) scrollTo(scrollRef, 0, scroll.value + step * SCROLL_STEP, false);
    }
    y.value = start.value + way.value + scroll.value - startScroll.value;
    if (at.value < 0) return;
    const next = nearest(aims.value, y.value, at.value);
    if (next === at.value) return;
    at.value = next;
    scheduleOnRN(choose, next);
  }, false);
  const { setActive } = frames;

  const begin = useCallback(
    (key: string): void => {
      const { drops, at: own } = latest.current.drops(key);
      if (drops.length === 0) return;
      tick();
      mine.current = { key, drops, at: own };
      setHeld(mine.current);
      aims.value = drops.map(({ aim }) => aim);
      at.value = own;
      setActive(true);
    },
    [aims, at, setActive],
  );
  /** Landed and saved: the row lies where the list has it now. */
  const clear = useCallback(
    (folded: boolean): void => {
      mine.current = null;
      setHeld(null);
      // Gone into a folded group it stays hidden until it isn't drawn any more.
      if (!folded) active.value = '';
      busy.value = false;
    },
    [active, busy],
  );
  const end = useCallback(
    (key: string, last: number): void => {
      setActive(false);
      if (last >= 0) choose(last);
      const now = mine.current;
      const drop = now?.drops[now.at];
      if (now?.key !== key || !drop) {
        clear(false);
        return;
      }
      const landed = new Promise<void>((done) => {
        const ended = (): void => done();
        if (drop.folded) seen.value = withTiming(0, { duration: duration.fast });
        lift.value = withTiming(0, MOVE);
        y.value = withTiming(drop.top, MOVE, () => {
          scheduleOnRN(ended);
        });
      });
      const saved = latest.current.onDrop(key, drop.slot).catch(() => undefined);
      void Promise.all([landed, saved]).then(() => clear(drop.folded));
    },
    [choose, clear, lift, seen, setActive, y],
  );
  const release = useCallback(
    (key: string): void => {
      if (active.value === key && !busy.value) active.value = '';
    },
    [active, busy],
  );
  const gesture = useCallback(
    (key: string, own: SharedValue<number>): GestureType =>
      Gesture.Pan()
        .minDistance(START)
        .onStart((event) => {
          if (busy.value) return;
          busy.value = true;
          start.value = own.value;
          startScroll.value = scroll.value;
          way.value = 0;
          finger.value = event.absoluteY;
          y.value = own.value;
          at.value = -1;
          seen.value = 1;
          active.value = key;
          dragging.value = true;
          lift.value = withTiming(1, { duration: duration.fast });
          scheduleOnRN(begin, key);
        })
        .onUpdate((event) => {
          if (active.value !== key) return;
          way.value = event.translationY;
          finger.value = event.absoluteY;
        })
        .onFinalize(() => {
          if (active.value !== key || !dragging.value) return;
          dragging.value = false;
          scheduleOnRN(end, key, at.value);
        }),
    [
      active,
      at,
      begin,
      busy,
      dragging,
      end,
      finger,
      lift,
      scroll,
      seen,
      start,
      startScroll,
      way,
      y,
    ],
  );

  return {
    scrollRef,
    areaRef,
    key: held?.key ?? null,
    drop: held ? (held.drops[held.at] ?? null) : null,
    release,
    shared: { active, y, lift, seen },
    gesture,
  };
}

/** What goes fades first; only then do the others close its place, or they'd slide over it. */
const GOING = 80;

/** A value that glides to what it is told, and starts there; `late`: after what goes has gone. */
function useGlide(to: number, late: boolean): SharedValue<number> {
  const value = useSharedValue(to);
  const last = useRef(to);
  useLayoutEffect(() => {
    if (last.current === to) return;
    last.current = to;
    value.value = late ? withDelay(GOING, withTiming(to, MOVE)) : withTiming(to, MOVE);
  }, [late, to, value]);
  return value;
}

/** Comes once the others have made room, goes before they close it. */
function useSeen(on: boolean, fresh: boolean, onGone: () => void): SharedValue<number> {
  const seen = useSharedValue(on && !fresh ? 1 : 0);
  const was = useRef(on && !fresh);
  const gone = useRef(onGone);
  gone.current = onGone;
  const left = useCallback((): void => {
    if (!was.current) gone.current();
  }, []);
  useLayoutEffect(() => {
    if (was.current === on) return;
    was.current = on;
    seen.value = on
      ? withDelay(80, withTiming(1, { duration: duration.base }))
      : withTiming(0, { duration: GOING }, () => {
          scheduleOnRN(left);
        });
  }, [left, on, seen]);
  return seen;
}

interface Shown {
  /** Something else is going: it closes up after it. */
  readonly late: boolean;
  readonly on: boolean;
  readonly fresh: boolean;
  readonly onGone: () => void;
}

/** A row at its place; its child gets the gesture for its handle. */
export function PlacedRow(
  props: Shown & {
    readonly drag: ListDrag;
    readonly place: Placed;
    /** Another number: it travels past others just now (Undo), and goes over them. */
    readonly rise: number;
    readonly children: (drag: GestureType) => ReactNode;
  },
): ReactElement {
  const { drag, place, rise, late, on, fresh, onGone } = props;
  const { id } = place;
  const { gesture, release } = drag;
  const { active, y: held, lift, seen: hidden } = drag.shared;
  const y = useGlide(place.top, late);
  const seen = useSeen(on, fresh, () => {
    release(id);
    onGone();
  });
  // Back while it was still hidden in its group (Undo): it shows as any other row that comes.
  useLayoutEffect(() => {
    if (on) release(id);
  }, [id, on, release]);
  const mine = useMemo(() => gesture(id, y), [gesture, id, y]);
  const risen = useSharedValue(0);
  const last = useRef(rise);
  useLayoutEffect(() => {
    if (last.current === rise) return;
    last.current = rise;
    if (rise === 0) return;
    risen.value = withSequence(
      withTiming(1, { duration: 60 }),
      withDelay(duration.state - 60, withTiming(0, { duration: duration.fast })),
    );
  }, [rise, risen]);
  const at = useAnimatedStyle(() => ({
    opacity: seen.value * (active.value === id ? hidden.value : 1),
    transform: [{ translateY: active.value === id ? held.value : y.value }],
    zIndex: active.value === id || risen.value > 0 ? 2 : 0,
  }));
  const up = useAnimatedStyle(() => ({
    opacity: Math.max(risen.value, active.value === id ? lift.value : 0),
  }));
  return (
    <Animated.View
      pointerEvents={on ? 'auto' : 'none'}
      style={[styles.row, { height: place.height }, at]}
    >
      <Animated.View pointerEvents="none" style={[styles.lifted, up]} />
      {props.children(mine)}
    </Animated.View>
  );
}

/** The surface behind a group, or behind loose lists next to each other. */
export function PlacedCard(
  props: Shown & {
    readonly place: Placed;
    /** What is dragged would go into it (D-80). */
    readonly lit: boolean;
  },
): ReactElement {
  const { place, late, on, fresh, lit, onGone } = props;
  const top = useGlide(place.top, late);
  // Its lower edge glides as its last row does, whatever the upper one is doing.
  const bottom = useGlide(place.top + (on ? place.height : 0), late);
  const seen = useSeen(on, fresh, onGone);
  const at = useAnimatedStyle(() => ({
    opacity: seen.value,
    height: Math.max(0, bottom.value - top.value),
    transform: [{ translateY: top.value }],
  }));
  const light = useAnimatedStyle(() => ({
    opacity: withTiming(lit ? 1 : 0, { duration: duration.base }),
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.card, at]}>
      <Animated.View style={[styles.light, light]} />
    </Animated.View>
  );
}

/** As high as all that is in it, gliding with it. */
export function PlacedArea(props: {
  readonly height: number;
  readonly late: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const height = useGlide(props.height, props.late);
  const tall = useAnimatedStyle(() => ({ height: height.value }));
  return <Animated.View style={tall}>{props.children}</Animated.View>;
}

const styles = StyleSheet.create({
  // The card's border and the room inside it.
  row: { position: 'absolute', left: 5, right: 5, top: 0 },
  lifted: {
    position: 'absolute',
    left: -8,
    right: -8,
    top: 0,
    bottom: 0,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundFloat,
    boxShadow: '0 12px 28px rgba(0, 0, 0, 0.6)',
  },
  card: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.edgeDivider,
    backgroundColor: color.groundGroup,
  },
  light: {
    ...StyleSheet.absoluteFill,
    margin: -1,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.textHighlight,
    backgroundColor: color.groundTile,
  },
});
