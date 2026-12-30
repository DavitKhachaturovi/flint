import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import {
  clock,
  droppedAt,
  hourRail,
  minutesAt,
  timelineOf,
  WINDOW,
  type HourRail,
  type Timeline as Shape,
  type TimelineRow,
} from '../workspace/timeline';
import type { TaskRow } from '../workspace/views';
import { FadeDown } from './ChoiceRow';
import { HOLD_MS } from './reorder';

/** Half a reminder's height: its place is its middle. */
const HALF = 19;
/** This near the window's edge, the hours go on under the finger. */
const EDGE = 34;
const STEP = 4;
const MOVE = { duration: duration.state, easing: Easing.out(Easing.cubic) };

interface Held {
  readonly row: TimelineRow;
  readonly rail: HourRail;
}

/**
 * MOB-20: today's reminders, one under another, with a line for now. A swipe only ever scrolls.
 * Held, a reminder lifts, the card becomes a rail of hours, and dragging it changes its time.
 */
export function Timeline(props: {
  readonly reminders: readonly TaskRow[];
  readonly onOpen: (task: TaskRow) => void;
  /** Its time from the picker: for who can't drag. */
  readonly onTime: (task: TaskRow) => void;
  readonly onMove: (task: TaskRow, at: Date) => Promise<unknown>;
  /** While one is held the page doesn't scroll. */
  readonly onHeld: (held: boolean) => void;
  /** A finger is on it and it can scroll: the page keeps still, also when it is at its end. */
  readonly inside: SharedValue<boolean>;
}): ReactElement {
  const { workspace, now } = useFlint();
  const { inside, onHeld, onMove } = props;
  const shape = timelineOf(props.reminders, now);
  const room = Math.min(shape.height, WINDOW);
  const [held, setHeld] = useState<Held | null>(null);
  const [minutes, setMinutes] = useState(0);
  const [ended, setEnded] = useState(shape.height <= WINDOW);

  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrolled = useScrollOffset(scrollRef);
  const first = useRef(shape.scroll).current;
  /** 0 at rest, 1 while the hours show. */
  const lift = useSharedValue(0);
  /** The held one's middle, from the top of the window; and where it was taken. */
  const y = useSharedValue(0);
  const taken = useSharedValue(0);
  /** How far the hours are scrolled. */
  const offset = useSharedValue(0);
  const start = useSharedValue(0);
  const end = useSharedValue(0);
  const dragging = useSharedValue(false);
  const height = useSharedValue(room);
  useEffect(() => {
    height.value = withTiming(held ? WINDOW : room, MOVE);
  }, [height, held, room]);

  const frames = useFrameCallback(() => {
    if (!dragging.value) return;
    const step = y.value < EDGE ? -STEP : y.value > height.value - EDGE ? STEP : 0;
    const most = Math.max(0, end.value - WINDOW);
    if (step !== 0)
      offset.value =
        step > 0
          ? Math.max(offset.value, Math.min(most, offset.value + step))
          : Math.min(offset.value, Math.max(0, offset.value + step));
  }, false);
  const { setActive } = frames;
  useAnimatedReaction(
    () => (dragging.value ? minutesAt(start.value, offset.value + y.value) : -1),
    (at, before) => {
      if (at >= 0 && at !== before) scheduleOnRN(setMinutes, at);
    },
  );

  /** The one that was taken: a finger that was gone at once still lets it go. */
  const mine = useRef<string | null>(null);
  const latest = useRef(shape);
  latest.current = shape;
  const take = useCallback(
    (key: string): void => {
      const row = latest.current.rows.find(({ task }) => task.key === key);
      const rail = hourRail(latest.current, key, new Date());
      if (!row || !rail) return;
      mine.current = key;
      tick();
      const at = row.place - scrolled.value;
      start.value = rail.start;
      end.value = rail.height;
      // Under the finger it lies at its own time.
      offset.value = rail.held - at;
      taken.value = at;
      y.value = at;
      setMinutes(row.minutes);
      setHeld({ row, rail });
      onHeld(true);
      dragging.value = true;
      setActive(true);
      lift.value = withTiming(1, MOVE);
    },
    [dragging, end, lift, offset, onHeld, scrolled, setActive, start, taken, y],
  );
  const over = useCallback((): void => {
    setHeld(null);
    onHeld(false);
  }, [onHeld]);
  /** It glides to its row, new or old, while the rows come back. */
  const land = useCallback(
    (key: string, at: Shape): void => {
      const place = at.rows.find(({ task }) => task.key === key)?.place ?? 0;
      const most = Math.max(0, at.height - WINDOW);
      const seen = place - scrolled.value;
      const to =
        seen > HALF && seen < WINDOW - HALF
          ? Math.min(scrolled.value, most)
          : Math.max(0, Math.min(most, place - WINDOW / 2));
      scrollRef.current?.scrollTo({ y: to, animated: false });
      y.value = withTiming(place - to, MOVE);
      lift.value = withTiming(0, MOVE, () => {
        scheduleOnRN(over);
      });
    },
    [lift, over, scrollRef, scrolled, y],
  );
  const drop = useCallback(
    (key: string, at: number | null): void => {
      if (mine.current !== key) return;
      mine.current = null;
      dragging.value = false;
      setActive(false);
      const row = latest.current.rows.find(({ task }) => task.key === key);
      const when = row && at !== null && droppedAt(at, row.minutes, new Date());
      if (!row || !when) {
        land(key, latest.current);
        return;
      }
      void onMove(row.task, when)
        .catch(() => undefined)
        .then(() => {
          const moment = new Date();
          land(key, timelineOf(workspace.todayView(moment).reminders, moment));
        });
    },
    [dragging, land, onMove, setActive, workspace],
  );

  // On the UI thread, at the touch itself: later, the page would have taken the swipe already.
  const scrolls = held === null && shape.height > WINDOW;
  const touch = useMemo(
    () =>
      Gesture.Manual()
        .onTouchesDown(() => {
          inside.value = scrolls;
        })
        .onTouchesUp((event, manager) => {
          if (event.numberOfTouches === 0) manager.fail();
        })
        .onTouchesCancelled((_event, manager) => {
          manager.fail();
        })
        .onFinalize(() => {
          inside.value = false;
        }),
    [inside, scrolls],
  );
  const place = useAnimatedStyle(() => ({ height: height.value }));
  const rest = useAnimatedStyle(() => ({ opacity: 1 - lift.value }));
  const hours = useAnimatedStyle(() => ({
    opacity: lift.value,
    transform: [{ translateY: -offset.value }],
  }));
  const copy = useAnimatedStyle(() => ({
    transform: [{ translateY: y.value - HALF }],
  }));

  return (
    <GestureDetector gesture={touch}>
      <Animated.View collapsable={false} style={[styles.window, place]}>
        <Animated.View style={[styles.grow, rest]}>
          <Animated.ScrollView
            ref={scrollRef}
            // Not nested: Android would hand the page what is left of a swipe at its end.
            nestedScrollEnabled={false}
            // What fits doesn't scroll: a swipe on it moves the page.
            scrollEnabled={scrolls}
            contentOffset={{ x: 0, y: first }}
            onScroll={({ nativeEvent }) =>
              setEnded(nativeEvent.contentOffset.y >= shape.height - WINDOW - 4)
            }
            scrollEventThrottle={32}
            showsVerticalScrollIndicator={shape.height > WINDOW}
          >
            <View style={{ height: shape.height, marginRight: shape.height > WINDOW ? BAR : 0 }}>
              <View style={styles.rail} />
              <Now at={shape.now} now={now} />
              {shape.rows.map((row) => (
                <Reminder
                  key={row.task.key}
                  row={row}
                  away={held?.row.task.key === row.task.key}
                  y={y}
                  taken={taken}
                  dragging={dragging}
                  offset={offset}
                  start={start}
                  onTake={take}
                  onDrop={drop}
                  onOpen={props.onOpen}
                  onTime={props.onTime}
                />
              ))}
            </View>
          </Animated.ScrollView>
          {!ended && shape.height > WINDOW && <FadeDown ground={color.groundNext} height={44} />}
        </Animated.View>
        {held && (
          <>
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, hours]}>
              <View style={{ height: held.rail.height }}>
                <View style={styles.rail} />
                {held.rail.hours.map(({ label, place: top }) => (
                  <View key={label} style={[styles.hour, { top: top - 8 }]}>
                    <Text style={styles.hourText}>{label}</Text>
                    <View style={styles.hourLine} />
                  </View>
                ))}
                <Now at={held.rail.now} now={now} quiet />
                {held.rail.rows.map(({ task, place: top, more }) => (
                  <View key={task.key} style={[styles.row, styles.dim, { top: top - HALF }]}>
                    <View style={styles.time} />
                    <View style={styles.dot} />
                    <View style={styles.box}>
                      <Text numberOfLines={1} style={styles.title}>
                        {task.title}
                      </Text>
                      {more > 0 && <Text style={styles.more}>+{more}</Text>}
                    </View>
                  </View>
                ))}
              </View>
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.row, copy]}>
              <Text accessibilityLiveRegion="polite" style={[styles.time, styles.timeHeld]}>
                {clock(minutes)}
              </Text>
              <View style={[styles.dot, styles.dotNext]} />
              <View style={[styles.box, styles.boxHeld]}>
                <Text numberOfLines={1} style={[styles.title, styles.titleNext]}>
                  {held.row.task.title}
                </Text>
              </View>
            </Animated.View>
          </>
        )}
      </Animated.View>
    </GestureDetector>
  );
}

type Value = ReturnType<typeof useSharedValue<number>>;

function Reminder(props: {
  readonly row: TimelineRow;
  /** It is the one that is held: its copy shows instead. */
  readonly away: boolean;
  readonly y: Value;
  readonly taken: Value;
  readonly dragging: ReturnType<typeof useSharedValue<boolean>>;
  readonly offset: Value;
  readonly start: Value;
  readonly onTake: (key: string) => void;
  /** Null: let go before it was lifted. */
  readonly onDrop: (key: string, minutes: number | null) => void;
  readonly onOpen: (task: TaskRow) => void;
  readonly onTime: (task: TaskRow) => void;
}): ReactElement {
  const { row, y, taken, dragging, offset, start, onTake, onDrop } = props;
  const { task, state } = row;
  const { key } = task;
  const movable = state !== 'done';
  const down = useSharedValue(false);
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .enabled(movable)
        .activateAfterLongPress(HOLD_MS)
        .onStart(() => {
          down.value = true;
          scheduleOnRN(onTake, key);
        })
        .onUpdate((event) => {
          // Whole at the edges too; there the hours move on under it.
          if (dragging.value)
            y.value = Math.max(HALF, Math.min(WINDOW - HALF, taken.value + event.translationY));
        })
        .onFinalize(() => {
          if (!down.value) return;
          down.value = false;
          const lifted = dragging.value;
          dragging.value = false;
          scheduleOnRN(onDrop, key, lifted ? minutesAt(start.value, offset.value + y.value) : null);
        }),
    [down, dragging, key, movable, offset, onDrop, onTake, start, taken, y],
  );
  // Another one's time changed: it glides to its new place.
  const place = useAnimatedStyle(() => ({
    transform: [{ translateY: withTiming(row.place - HALF, MOVE) }],
  }));
  return (
    <Animated.View style={[styles.row, place, props.away && styles.away]}>
      <Text style={[styles.time, state === 'done' && styles.faded]}>{clock(row.minutes)}</Text>
      <View
        style={[
          styles.dot,
          state === 'next' && styles.dotNext,
          (state === 'overdue' || state === 'done') && styles.dotPast,
        ]}
      />
      <GestureDetector gesture={drag}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${clock(row.minutes)}, ${task.title}${state === 'overdue' ? ', overdue' : state === 'done' ? ', done' : ''}`}
          accessibilityHint="Opens the task"
          {...(movable && {
            accessibilityActions: [{ name: 'longpress', label: 'Change the time' }],
            onAccessibilityAction: () => props.onTime(task),
          })}
          hitSlop={{ top: 5, bottom: 5, left: 60 }}
          onPress={() => props.onOpen(task)}
          style={({ pressed }) => [
            styles.box,
            state === 'next' && styles.boxNext,
            state === 'overdue' && styles.faded,
            state === 'done' && styles.faded,
            pressed && styles.pressed,
          ]}
        >
          <Text
            numberOfLines={1}
            style={[
              styles.title,
              state === 'next' && styles.titleNext,
              state === 'done' && styles.titleDone,
            ]}
          >
            {task.title}
          </Text>
          {state === 'overdue' && <View style={styles.overdue} />}
        </Pressable>
      </GestureDetector>
    </Animated.View>
  );
}

function Now(props: {
  readonly at: number;
  readonly now: Date;
  /** Among the hours: the line alone, the hours say the time. */
  readonly quiet?: boolean;
}): ReactElement {
  const { at, now } = props;
  const place = useAnimatedStyle(() => ({ transform: [{ translateY: withTiming(at - 8, MOVE) }] }));
  return (
    <Animated.View pointerEvents="none" style={[styles.hour, place]}>
      <Text style={[styles.hourText, styles.nowText]}>
        {props.quiet ? '' : clock(now.getHours() * 60 + now.getMinutes())}
      </Text>
      <View style={styles.nowDot} />
      <View style={styles.nowLine} />
    </Animated.View>
  );
}

/** Room for the scroll bar beside the reminders. */
const BAR = 8;
/** Where the rail is: after the times. */
const RAIL = 52;

const styles = StyleSheet.create({
  grow: { flex: 1 },
  window: { overflow: 'hidden' },
  rail: {
    position: 'absolute',
    left: RAIL,
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: color.edgeFloat,
  },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 2 * HALF,
    flexDirection: 'row',
    alignItems: 'center',
  },
  away: { opacity: 0 },
  dim: { opacity: 0.45 },
  time: { width: RAIL - 4, fontFamily: font.mono, fontSize: 12.5, color: color.textIcon },
  // Over the hour it is at: two times on one another can't be read.
  timeHeld: { color: color.textHighlight, backgroundColor: color.groundNext },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent },
  dotNext: { backgroundColor: color.textHighlight },
  dotPast: { backgroundColor: color.handle },
  box: {
    flex: 1,
    height: 2 * HALF,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginLeft: 12,
    paddingHorizontal: 12,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: color.groundTile,
  },
  boxNext: { borderColor: color.checkboxBorder },
  boxHeld: {
    borderWidth: 1.5,
    borderColor: color.textHighlight,
    backgroundColor: color.groundFloat,
    boxShadow: '0 10px 22px rgba(0, 0, 0, 0.6)',
  },
  faded: { opacity: 0.55 },
  pressed: { opacity: 0.6 },
  title: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textBody },
  titleNext: { color: color.textHighlight },
  titleDone: { textDecorationLine: 'line-through' },
  overdue: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.textHighlight },
  more: { fontFamily: font.mono, fontSize: 12.5, color: color.textSecondary },
  hour: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },
  hourText: { width: RAIL - 3, fontFamily: font.mono, fontSize: 12.5, color: color.textFaint },
  hourLine: { flex: 1, height: 1, marginLeft: 5, backgroundColor: color.edgeFloat },
  nowText: { color: color.textHighlight },
  nowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.textHighlight },
  nowLine: { flex: 1, height: 2, backgroundColor: color.textHighlight },
});
