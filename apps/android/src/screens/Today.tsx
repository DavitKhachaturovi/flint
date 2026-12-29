import { useCallback, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button, Chip, IconButton, Label } from '../ui/parts';
import { ReorderCopy, ReorderRow, useReorder } from '../ui/reorder';
import { clock, TaskRow, type RowActions } from '../ui/TaskRow';
import type { TaskRow as Row } from '../workspace/views';
import { SyncLine } from './Sync';

/** MOB-04 (TODAY-01 to TODAY-03): the day at a glance, as the desktop's Today. */

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

/** D-107: "evening" lasts until 04:00, as on the PC. */
const dayPart = (hour: number): string =>
  hour < 4 ? 'evening' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';

export function untilLabel(at: number, now: Date): string {
  const minutes = Math.max(0, Math.ceil((at - now.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `in ${minutes} min`;
  return rest === 0 ? `in ${hours} h` : `in ${hours} h ${rest} min`;
}

export function Today(props: {
  readonly actions: RowActions;
  readonly onSearch: () => void;
  readonly onSync: () => void;
}): ReactElement {
  const { workspace, now, act } = useFlint();
  const [showHigh, setShowHigh] = useState(false);
  const [showOverdue, setShowOverdue] = useState(false);
  const today = workspace.todayView(now);
  const { actions } = props;
  const { open, progress, next, remindersLeft: left } = today;
  const share = progress.total === 0 ? 0 : progress.done / progress.total;
  const fill = useAnimatedStyle(() => ({
    width: withTiming(`${share * 100}%`, { duration: duration.page }),
  }));
  const pinned = today.pinned.filter(({ done }) => !done);
  const joined = pinned.map(({ key }) => key).join('\n');
  const onDrop = useCallback(
    (key: string, to: number): Promise<unknown> => {
      const rest = joined.split('\n').filter((other) => other !== key);
      rest.splice(to, 0, key);
      return act((flint) => flint.orderToday(rest));
    },
    [act, joined],
  );
  const reorder = useReorder(joined === '' ? [] : joined.split('\n'), onDrop);
  const copy = pinned.find(({ key }) => key === reorder.lifted);
  const rows = (tasks: readonly Row[], part: string): ReactElement[] =>
    tasks.map((task) => {
      const movable = part === 'pinned' && !task.done;
      return (
        <Animated.View
          key={task.key}
          entering={FadeIn.duration(duration.state)}
          exiting={FadeOut.duration(duration.fast)}
          {...(reorder.lifted === null && { layout: LinearTransition.duration(duration.state) })}
        >
          <ReorderRow
            reorder={reorder}
            id={movable ? task.key : `${part}:${task.key}`}
            movable={movable}
            onMenu={() => actions.menu(task)}
          >
            {(hold) => <TaskRow task={task} actions={actions} hold={hold} today />}
          </ReorderRow>
        </Animated.View>
      );
    });

  return (
    <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
      <Animated.ScrollView
        ref={reorder.scrollRef}
        scrollEnabled={reorder.lifted === null}
        contentContainerStyle={styles.page}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.search}>
          <View style={styles.sync}>
            <SyncLine onPress={props.onSync} />
          </View>
          <IconButton icon="search" label="Search" size={22} onPress={props.onSearch} />
        </View>
        <View style={styles.head}>
          <Text accessibilityRole="header" style={styles.greeting}>
            Good {dayPart(now.getHours())}.{' '}
            <Text style={styles.strong}>
              {NUMBERS[open] ?? open} {open === 1 ? 'task' : 'tasks'}
            </Text>{' '}
            {open === 1 ? 'is' : 'are'} in focus.
          </Text>
          <Text style={styles.date}>
            {now.toLocaleDateString('en-GB', { weekday: 'long' })},{' '}
            {now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}
            {left > 0 ? ` · ${left} ${left === 1 ? 'reminder' : 'reminders'} left today` : ''}
          </Text>
          {progress.total > 0 && (
            <View style={styles.progress}>
              <View style={styles.track}>
                <View style={styles.trackEdge} />
                <Animated.View style={[styles.fill, fill]} />
              </View>
              <Text style={styles.count}>
                {progress.done} of {progress.total} done
              </Text>
            </View>
          )}
        </View>

        {today.rollover.length > 0 && (
          <Animated.View
            exiting={FadeOut.duration(duration.base)}
            style={[styles.card, styles.ask]}
          >
            <Text style={styles.askText}>
              {today.rollover.length === 1
                ? `“${today.rollover[0]?.title ?? ''}” is still pinned from before today.`
                : `${today.rollover.length} tasks are still pinned from before today.`}
            </Text>
            <View style={styles.askButtons}>
              <View style={styles.grow}>
                <Button
                  label="Keep in Today"
                  primary
                  onPress={() => void act((flint, at) => flint.answerRollover(true, at))}
                />
              </View>
              <View style={styles.grow}>
                <Button
                  label="Unpin"
                  onPress={() => void act((flint, at) => flint.answerRollover(false, at))}
                />
              </View>
            </View>
          </Animated.View>
        )}

        {today.overdue.length > 0 && (
          <View style={styles.card}>
            <Fold
              label={`Overdue · ${today.overdue.length}`}
              shown={showOverdue}
              onPress={() => setShowOverdue(!showOverdue)}
            />
            {showOverdue && rows(today.overdue, 'overdue')}
          </View>
        )}

        {next?.reminder && (
          <Animated.View
            key={next.key}
            entering={FadeIn.duration(duration.state)}
            layout={LinearTransition.duration(duration.state)}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => actions.open(next)}
              style={({ pressed }) => [styles.card, styles.next, pressed && styles.pressed]}
            >
              <View style={styles.nextTop}>
                <View style={styles.bell}>
                  <Icon name="bell" size={16} color={color.strongFg} weight={2} />
                </View>
                <Text style={styles.nextTime}>{clock(next.reminder.at)}</Text>
                <View style={styles.push}>
                  <Label bright>Next</Label>
                </View>
              </View>
              <Text numberOfLines={2} style={styles.nextTitle}>
                {next.title}
              </Text>
              <View style={styles.nextFoot}>
                <Chip text={next.listName === 'Inbox' ? 'Inbox' : `# ${next.listName}`} />
                <Text style={styles.count}>{untilLabel(next.reminder.at, now)}</Text>
              </View>
            </Pressable>
          </Animated.View>
        )}

        {today.later.length > 0 && (
          <Animated.View
            entering={FadeIn.duration(duration.state)}
            exiting={FadeOut.duration(duration.fast)}
            layout={LinearTransition.duration(duration.state)}
            style={styles.card}
          >
            {today.later.map((task) => (
              <Animated.View
                key={task.key}
                entering={FadeIn.duration(duration.state)}
                exiting={FadeOut.duration(duration.fast)}
                layout={LinearTransition.duration(duration.state)}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => actions.open(task)}
                  style={({ pressed }) => [styles.laterRow, pressed && styles.pressed]}
                >
                  <Text style={styles.laterTime}>{clock(task.reminder?.at ?? 0)}</Text>
                  <Text numberOfLines={1} style={styles.laterTitle}>
                    {task.title}
                  </Text>
                  <Text style={styles.count}>{untilLabel(task.reminder?.at ?? 0, now)}</Text>
                </Pressable>
              </Animated.View>
            ))}
          </Animated.View>
        )}

        <Animated.View layout={LinearTransition.duration(duration.state)} style={styles.card}>
          <View style={styles.sectionHead}>
            <Label>Focus · pinned</Label>
            {pinned.length > 1 && <Text style={styles.hold}>hold to reorder</Text>}
          </View>
          {today.pinned.length === 0 ? (
            <Text style={styles.empty}>
              Pin a task to see it here: hold it in its list, then Pin to Today.
            </Text>
          ) : (
            rows(today.pinned, 'pinned')
          )}
          {today.high.length > 0 && (
            <>
              <View style={styles.line} />
              <Fold
                label="High priority · not pinned"
                count={today.high.length}
                close
                shown={showHigh}
                onPress={() => setShowHigh(!showHigh)}
              />
              {showHigh && rows(today.high, 'high')}
            </>
          )}
        </Animated.View>
      </Animated.ScrollView>
      <ReorderCopy reorder={reorder}>
        {copy && <TaskRow task={copy} actions={actions} today lifted />}
      </ReorderCopy>
    </View>
  );
}

function Fold(props: {
  readonly label: string;
  readonly count?: number;
  /** The last line of a card, close under its rows. */
  readonly close?: boolean;
  readonly shown: boolean;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.shown }}
      onPress={props.onPress}
      hitSlop={props.close ? 8 : 0}
      style={({ pressed }) => [
        styles.fold,
        props.close && styles.foldClose,
        pressed && styles.pressed,
      ]}
    >
      <Label>{props.label}</Label>
      <Text style={styles.foldText}>
        {props.shown ? 'Hide' : props.count === undefined ? 'Show' : `Show ${props.count}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 22, paddingBottom: 110, gap: 16 },
  search: { flexDirection: 'row', alignItems: 'center', paddingRight: 16, marginBottom: -6 },
  sync: { flex: 1, alignItems: 'flex-start', paddingLeft: 20 },
  head: { paddingHorizontal: 20, gap: 10, paddingBottom: 4 },
  greeting: {
    fontFamily: font.bold,
    fontSize: size.greeting,
    lineHeight: 34.5,
    letterSpacing: -0.9,
    color: color.textHeadingSoft,
  },
  strong: { color: color.textHighlight },
  date: { fontFamily: font.regular, fontSize: 15, color: color.textSecondary },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 2 },
  track: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: color.groundTile,
  },
  /** Over the bar and its fill, as the mockup's. */
  trackEdge: {
    ...StyleSheet.absoluteFill,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: color.groundAction,
  },
  fill: { height: '100%', borderRadius: 3, backgroundColor: color.strongBg },
  count: { fontFamily: font.mono, fontSize: 12.5, color: color.textIcon },
  card: {
    marginHorizontal: 16,
    paddingVertical: 6,
    overflow: 'hidden',
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  ask: { padding: 16, gap: 14 },
  askText: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textBody },
  askButtons: { flexDirection: 'row', gap: 10 },
  grow: { flex: 1 },
  next: {
    paddingVertical: 16,
    paddingHorizontal: 18,
    gap: 10,
    backgroundColor: color.groundNext,
  },
  nextTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bell: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
  },
  nextTime: { fontFamily: font.mono, fontSize: 20, color: color.textHighlight },
  push: { marginLeft: 'auto' },
  nextTitle: {
    fontFamily: font.medium,
    fontSize: 16.5,
    lineHeight: 21,
    color: color.textHighlight,
  },
  laterRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
  },
  laterTime: { fontFamily: font.mono, fontSize: 14, color: color.textPrimary },
  laterTitle: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textBody },
  nextFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 4,
  },
  empty: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 20,
    color: color.textMuted,
  },
  line: { height: 1, marginTop: 6, backgroundColor: color.edgeDivider },
  fold: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  foldClose: { minHeight: 0, paddingTop: 14, paddingBottom: 6 },
  hold: { fontFamily: font.regular, fontSize: 13, color: color.textMuted },
  foldText: { fontFamily: font.regular, fontSize: 13, color: color.textSecondary },
  pressed: { opacity: 0.6 },
});
