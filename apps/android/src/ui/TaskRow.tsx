import { memo, useEffect, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated, {
  LinearTransition,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { tick } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import type { TaskRow as Row } from '../workspace/views';
import { SpaceLetter } from './SpaceLetter';
import { Handle } from './EditBar';
import { Icon } from './icons';
import { Check, Chip, Mark, Stripe } from './parts';
import { Come, Reveal } from './presence';

/** What stands beside something that comes or goes moves over. */
const ASIDE = LinearTransition.duration(duration.base);
/** Two actions of 84 px behind a row swiped left (mockup 14). */
const ACTIONS = 168;
/** How far right completes. */
const COMPLETE = 96;

export interface RowActions {
  readonly open: (task: Row) => void;
  readonly toggle: (task: Row) => void;
  readonly move: (task: Row) => void;
  readonly remove: (task: Row) => void;
  readonly menu: (task: Row) => void;
  /** A row was swiped: Inbox's hint about it has done its work. */
  readonly swiped: () => void;
}

/**
 * A task's row (MOB-05): tap for its details, tap the box to complete, swipe right to complete, left
 * for Move and Delete, long-press for the rest.
 */
export const TaskRow = memo(function TaskRow(props: {
  readonly task: Row;
  readonly actions: RowActions;
  /** Overdue on Today (D-220): what it was under the title, and a button with where it goes. */
  readonly move?: { readonly was: string; readonly to: string; readonly onPress: () => void };
  /** Today: the list as a chip, no line under the title (mockup 14). */
  readonly today?: boolean;
  /** Just completed, on its way to Completed: its line stays with it. */
  readonly leaving?: boolean;
  /** The copy that is being dragged. */
  readonly lifted?: boolean;
  /** Holding it opens its menu (ReorderRow). */
  readonly hold?: GestureType;
  /** Its handle's, while editing (MOB-19). */
  readonly drag?: GestureType | undefined;
  /** While editing (MOB-17, MOB-19): marked or not; a tap changes it, and nothing swipes. */
  readonly selected?: boolean;
  readonly onSelect?: (task: Row) => void;
}): ReactElement {
  const { task, actions, today, hold, drag, selected } = props;
  const selecting = selected !== undefined;
  const x = useSharedValue(0);
  const start = useSharedValue(0);
  const armed = useSharedValue(false);
  /** What is behind the row is made at its first swipe: a long list scrolls without it. */
  const [swiped, setSwiped] = useState(false);

  const settle = (to: number): void => {
    'worklet';
    x.value = withSpring(to, { duration: duration.sheet, dampingRatio: 1 });
  };
  const swipe = Gesture.Pan()
    .enabled(!selecting)
    .activeOffsetX([-16, 16])
    .failOffsetY([-12, 12])
    .onStart(() => {
      scheduleOnRN(setSwiped, true);
      start.value = x.value;
      armed.value = false;
    })
    .onUpdate((event) => {
      // Past its actions a row follows at a third of the finger's pace.
      const to = start.value + event.translationX;
      x.value = to < -ACTIONS ? -ACTIONS + (to + ACTIONS) / 3 : to;
      const now = x.value > COMPLETE || (x.value < -ACTIONS / 2 && start.value === 0);
      if (now !== armed.value) {
        armed.value = now;
        if (now) scheduleOnRN(tick);
      }
    })
    .onEnd((event) => {
      if (x.value > COMPLETE) {
        settle(0);
        scheduleOnRN(actions.swiped);
        scheduleOnRN(actions.toggle, task);
      } else {
        const open = x.value < -ACTIONS / 2 || event.velocityX < -900;
        settle(open ? -ACTIONS : 0);
        if (open) scheduleOnRN(actions.swiped);
      }
    });

  const gesture = hold ? Gesture.Race(swipe, hold) : swipe;
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const left = useAnimatedStyle(() => ({ opacity: x.value > 0 ? 1 : 0 }));
  const right = useAnimatedStyle(() => ({ opacity: x.value < 0 ? 1 : 0 }));
  const mark = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(x.value, [0, COMPLETE], [0.6, 1], 'clamp') }],
  }));
  // A row swiped open goes back when selecting starts.
  useEffect(() => {
    if (selecting) x.value = withTiming(0, { duration: duration.base });
  }, [selecting, x]);
  const select = (): void => {
    tick();
    props.onSelect?.(task);
  };
  const close = (then: (task: Row) => void) => (): void => {
    x.value = withTiming(0, { duration: duration.base });
    then(task);
  };

  return (
    <View style={styles.clip}>
      {swiped && (
        <>
          <Animated.View style={[StyleSheet.absoluteFill, styles.complete, left]}>
            <Animated.View style={mark}>
              <Icon name="check" size={24} color={color.strongFg} weight={2.6} />
            </Animated.View>
          </Animated.View>
          <Animated.View style={[StyleSheet.absoluteFill, styles.behind, right]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move ${task.title}`}
              onPress={close(actions.move)}
              style={[styles.action, styles.moveAction]}
            >
              <Icon name="move" size={19} color={color.textPrimary} />
              <Text style={styles.actionText}>Move</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Delete ${task.title}`}
              onPress={close(actions.remove)}
              style={[styles.action, styles.deleteAction]}
            >
              <Icon name="trash" size={19} color={color.strongFg} />
              <Text style={[styles.actionText, styles.deleteText]}>Delete</Text>
            </Pressable>
          </Animated.View>
        </>
      )}
      <GestureDetector gesture={gesture}>
        <Animated.View
          style={[
            styles.row,
            today && styles.rowToday,
            swiped && styles.rowSwiped,
            props.lifted && styles.rowLifted,
            selected && styles.rowSelected,
            row,
          ]}
        >
          {task.priority && !task.done && <Stripe priority={task.priority} />}
          {selecting ? (
            <Pressable accessible={false} hitSlop={12} onPress={select}>
              <Mark on={selected} />
            </Pressable>
          ) : (
            <Check
              on={task.done}
              label={task.title}
              onPress={() => {
                tick();
                actions.toggle(task);
              }}
            />
          )}
          <Pressable
            accessibilityRole={selecting ? 'checkbox' : 'button'}
            {...(selecting
              ? { accessibilityState: { checked: selected } }
              : { accessibilityHint: 'Opens the task' })}
            onPress={() => (selecting ? select() : actions.open(task))}
            {...(!selecting && {
              accessibilityActions: [{ name: 'longpress', label: 'More' }],
              onAccessibilityAction: () => actions.menu(task),
            })}
            style={({ pressed }) => [
              styles.text,
              today && styles.textToday,
              pressed && styles.pressed,
            ]}
          >
            <Text
              numberOfLines={today ? 2 : 4}
              style={[styles.title, task.done && styles.titleDone]}
            >
              {task.title}
            </Text>
            {props.move && (
              <Text numberOfLines={1} style={styles.was}>
                {props.move.was}
              </Text>
            )}
            {!today && <Meta task={task} on={!task.done || props.leaving === true} />}
          </Pressable>
          {today &&
            !selecting &&
            (task.done ? (
              <Text style={styles.doneAt}>{task.doneAt === null ? '' : clock(task.doneAt)}</Text>
            ) : props.move ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Roll over ${task.title} to ${props.move.to}`}
                hitSlop={8}
                onPress={props.move.onPress}
                style={({ pressed }) => [styles.roll, pressed && styles.pressed]}
              >
                <View style={styles.rollWhat}>
                  <Icon name="roll" size={12} color={color.textSecondary} weight={2.4} />
                  <Text style={styles.rollText}>Roll over</Text>
                </View>
                <Text style={styles.rollTo}>{props.move.to}</Text>
              </Pressable>
            ) : (
              <Chip
                text={task.listName}
                {...(task.space !== undefined && { mark: <SpaceLetter name={task.space} /> })}
              />
            ))}
          {(drag !== undefined || (props.lifted && selecting)) && (
            <Handle {...(drag && { drag })} />
          )}
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

export const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

/** The line under a title: only what the task has. It opens its place, and closes it again. */
export function Meta(props: {
  readonly task: Row;
  /** Shown at all: a completed task has none. */
  readonly on?: boolean;
}): ReactElement {
  const { pinned, reminder, body, images, subtasks, captured } = props.task;
  const words: string[] = [];
  if (images > 0) words.push(images === 1 ? '1 image' : `${images} images`);
  else if (body.trim() !== '') words.push('notes');
  if (subtasks.length > 0)
    words.push(`${subtasks.filter(({ done }) => done).length} of ${subtasks.length} subtasks`);
  if (captured !== null) words.push(captured);
  // SYNC-01: two devices changed the same lines, and nobody chose yet.
  if (/^[ \t]*>[ \t]?\[!conflict\]/im.test(body)) words.push('conflict');
  const some = pinned || reminder !== null || words.length > 0;
  return (
    <Reveal on={some && props.on !== false}>
      <View style={styles.meta}>
        <Come on={pinned} style={styles.metaPart}>
          <Icon name="pin" size={13} color={color.textMuted} weight={1.8} />
          <Text style={styles.metaText}>Today</Text>
        </Come>
        {reminder && (
          <Animated.View layout={ASIDE} style={styles.metaPart}>
            <View>
              <Icon
                name="bell"
                size={13}
                color={reminder.state === 'off' ? color.textFaint : color.textMuted}
                weight={1.8}
              />
              {reminder.state === 'overdue' && <View style={styles.overdue} />}
            </View>
            <Text style={[styles.metaMono, reminder.state === 'off' && styles.off]}>
              {reminder.label}
            </Text>
          </Animated.View>
        )}
        {words.length > 0 && (
          <Animated.View layout={ASIDE} style={styles.metaPart}>
            <Icon
              name={images > 0 ? 'image' : body.trim() !== '' ? 'text' : 'subtasks'}
              size={13}
              color={color.textMuted}
              weight={1.8}
            />
            <Text style={styles.metaText}>{words.join(' · ')}</Text>
          </Animated.View>
        )}
      </View>
    </Reveal>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  complete: { backgroundColor: color.accent, justifyContent: 'center', paddingLeft: 22 },
  behind: { flexDirection: 'row', justifyContent: 'flex-end' },
  action: { width: ACTIONS / 2, alignItems: 'center', justifyContent: 'center', gap: 4 },
  moveAction: { backgroundColor: color.groundAction },
  deleteAction: { backgroundColor: color.strongBg },
  actionText: { fontFamily: font.regular, fontSize: 12.5, color: color.textPrimary },
  deleteText: { fontFamily: font.medium, color: color.strongFg },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    minHeight: 56,
    paddingTop: 16,
    paddingBottom: 14,
    paddingRight: 16,
    paddingLeft: 20,
    backgroundColor: color.groundCard,
  },
  rowToday: {
    alignItems: 'center',
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 18,
    paddingRight: 14,
  },
  rowSwiped: { boxShadow: shadow.swiped },
  rowLifted: { backgroundColor: color.groundFloat },
  rowSelected: { backgroundColor: color.groundTile },
  text: { flex: 1, minHeight: 24 },
  textToday: { justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  roll: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: 10,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  rollWhat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  rollText: { fontFamily: font.medium, fontSize: 13, color: color.textPrimary },
  rollTo: { fontFamily: font.regular, fontSize: 10, color: color.textMuted },
  was: { marginTop: 3, fontFamily: font.regular, fontSize: size.meta, color: color.textMuted },
  title: { fontFamily: font.regular, fontSize: size.body, lineHeight: 20.4, color: color.textBody },
  titleDone: {
    color: color.textFaint,
    textDecorationLine: 'line-through',
    textDecorationColor: color.checkboxBorder,
  },
  doneAt: { fontFamily: font.mono, fontSize: 12, color: color.textFaint },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 4, marginTop: 6 },
  metaPart: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metaText: { fontFamily: font.regular, fontSize: size.meta, color: color.textMuted },
  metaMono: { fontFamily: font.mono, fontSize: size.meta, color: color.textMuted },
  off: { color: color.textFaint, textDecorationLine: 'line-through' },
  overdue: {
    position: 'absolute',
    right: -1,
    top: -1,
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: color.textHighlight,
  },
});
