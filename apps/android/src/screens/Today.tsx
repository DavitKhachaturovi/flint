import { useCallback, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { describeTime, fromDate, nextSameTime } from '@flint/core/time';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import { EditBar, EditButton } from '../ui/EditBar';
import { Icon } from '../ui/icons';
import { SpaceLetter } from '../ui/SpaceLetter';
import { Button, Chip, IconButton, Label } from '../ui/parts';
import { overdueWhen } from '../workspace/names';
import { Reveal, Rows } from '../ui/presence';
import { ReorderCopy, ReorderRow, useReorder } from '../ui/reorder';
import { Timeline } from '../ui/Timeline';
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
  /** A reminder's time, from the picker. */
  readonly onTime: (task: Row) => void;
  /** The pinned tasks marked in the edit mode (MOB-19); null while not editing. */
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (keys: ReadonlySet<string> | null) => void;
}): ReactElement {
  const { workspace, now, act } = useFlint();
  const [showHigh, setShowHigh] = useState(false);
  const [showOverdue, setShowOverdue] = useState(false);
  const today = workspace.todayView(now);
  const { actions, selected, onSelect } = props;
  const editing = selected !== null;
  const [shownTimeline, setShownTimeline] = useState(() => appState().timeline ?? false);
  /** A reminder of the timeline is held. */
  const [held, setHeld] = useState(false);
  /** A finger is on the timeline, which scrolls by itself. */
  const inside = useSharedValue(false);
  const select = (task: Row): void => {
    const next = new Set(selected);
    if (!next.delete(task.key)) next.add(task.key);
    onSelect(next);
  };
  const { open, progress, next, remindersLeft: left } = today;
  const share = progress.total === 0 ? 0 : progress.done / progress.total;
  const fill = useAnimatedStyle(() => ({
    width: withTiming(`${share * 100}%`, { duration: duration.page }),
  }));
  const turned = useAnimatedStyle(() => ({
    transform: [
      { rotate: withTiming(shownTimeline ? '-90deg' : '90deg', { duration: duration.base }) },
    ],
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
  const free = reorder.lifted === null && !held;
  const scrolling = useAnimatedProps(() => ({ scrollEnabled: free && !inside.value }));
  const copy = pinned.find(({ key }) => key === reorder.lifted);
  const rows = (tasks: readonly Row[], part: string): ReactElement => (
    <Rows
      items={tasks.map((task) => ({
        // Completed, it goes from its place and comes in among the done ones.
        id: `${part}:${task.done ? 'done:' : ''}${task.key}`,
        task,
      }))}
      still={reorder.lifted !== null}
      wait={({ task }) => workspace.task(task.key, now)?.done === true}
    >
      {({ item: { task }, on }) => {
        const mine = part === 'pinned' && !task.done && on;
        const done = !on && workspace.task(task.key, now)?.done === true;
        return (
          <ReorderRow
            reorder={reorder}
            id={mine ? task.key : `${part}:${task.key}`}
            movable={mine && editing}
            onMenu={editing ? undefined : () => actions.menu(task)}
          >
            {({ hold, drag }) => (
              <TaskRow
                task={done ? { ...task, done: true, doneAt: null } : task}
                actions={actions}
                hold={hold}
                drag={drag}
                {...(mine && selected && { selected: selected.has(task.key), onSelect: select })}
                today
                {...(part === 'overdue' &&
                  task.reminder && {
                    move: {
                      was: `${task.listName} · ${overdueWhen(task.reminder.at, now)}`,
                      to: describeTime(
                        nextSameTime(fromDate(new Date(task.reminder.at)), now),
                        now,
                      ),
                      onPress: () => void act((flint, at) => flint.moveOverdue(at, task.key)),
                    },
                  })}
              />
            )}
          </ReorderRow>
        );
      }}
    </Rows>
  );

  return (
    <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
      <Animated.ScrollView
        ref={reorder.scrollRef}
        animatedProps={scrolling}
        // The bar stays while the page scrolls under it.
        {...(editing && { stickyHeaderIndices: STICKY })}
        contentContainerStyle={styles.page}
        showsVerticalScrollIndicator={false}
      >
        {editing ? (
          <View style={styles.editing}>
            <EditBar
              count={selected.size}
              onEnd={() => onSelect(null)}
              onAll={() => onSelect(new Set(pinned.map(({ key }) => key)))}
            />
          </View>
        ) : (
          <View style={styles.search}>
            <View style={styles.sync}>
              <SyncLine onPress={props.onSync} />
            </View>
            <IconButton icon="search" label="Search" size={22} onPress={props.onSearch} />
            {pinned.length > 0 && <EditButton onPress={() => onSelect(new Set())} />}
          </View>
        )}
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
          <Reveal on={progress.total > 0} gap={10}>
            <View style={styles.progress}>
              <View style={styles.track}>
                <View style={styles.trackEdge} />
                <Animated.View style={[styles.fill, fill]} />
              </View>
              <Text style={styles.count}>
                {progress.done} of {progress.total} done
              </Text>
            </View>
          </Reveal>
        </View>

        <Reveal on={today.rollover.length > 0} gap={16}>
          <View style={[styles.card, styles.ask]}>
            <Text style={styles.askTitle}>Unfinished from yesterday</Text>
            <Text style={styles.askText}>
              {today.rollover.length === 1
                ? `“${today.rollover[0]?.title ?? ''}” is still pinned from before today.`
                : `${today.rollover.length} tasks are still pinned from before today.`}
            </Text>
            <View style={styles.askButtons}>
              <View style={styles.grow}>
                <Button
                  label="Roll over"
                  primary
                  onPress={() => void act((flint, at) => flint.answerRollover(true, at))}
                />
              </View>
              <View style={styles.grow}>
                <Button
                  label="Clear"
                  onPress={() => void act((flint, at) => flint.answerRollover(false, at))}
                />
              </View>
            </View>
          </View>
        </Reveal>

        <Reveal on={today.overdue.length > 0} gap={16}>
          <View style={styles.card}>
            <Fold
              label={`Overdue · ${today.overdue.length}`}
              shown={showOverdue}
              onPress={() => setShowOverdue(!showOverdue)}
            />
            <Reveal on={showOverdue} live>
              <View>
                {rows(today.overdue, 'overdue')}
                <Reveal on={today.overdue.length > 1}>
                  <View style={styles.roll}>
                    <Text style={[styles.foldText, styles.grow]}>Each to its next time</Text>
                    <Button
                      size="small"
                      label="Roll over all"
                      onPress={() => void act((flint, at) => flint.moveOverdue(at))}
                    />
                  </View>
                </Reveal>
              </View>
            </Reveal>
          </View>
        </Reveal>

        <Reveal on={today.reminders.length > 0} gap={16}>
          <View style={[styles.card, styles.next]}>
            <Reveal on={!shownTimeline && next?.reminder != null}>
              {next?.reminder && (
                <Animated.View key={next.key} entering={FadeIn.duration(duration.state)}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => actions.open(next)}
                    style={({ pressed }) => [styles.nextIn, pressed && styles.pressed]}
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
                      <Chip
                        text={next.listName === 'Inbox' ? 'Inbox' : `# ${next.listName}`}
                        {...(next.space !== undefined && {
                          mark: <SpaceLetter name={next.space} />,
                        })}
                      />
                      <Text style={styles.count}>{untilLabel(next.reminder.at, now)}</Text>
                    </View>
                  </Pressable>
                  <View style={styles.nextLine} />
                </Animated.View>
              )}
            </Reveal>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Timeline"
              accessibilityState={{ expanded: shownTimeline }}
              onPress={() => {
                setShownTimeline(!shownTimeline);
                saveAppState({ timeline: !shownTimeline });
              }}
              style={({ pressed }) => [styles.timelineHead, pressed && styles.pressed]}
            >
              <Text style={[styles.timelineText, shownTimeline && styles.timelineOn]}>
                {shownTimeline
                  ? 'Timeline'
                  : today.later.length > 0
                    ? `${today.later.length} more today`
                    : next
                      ? 'The last one today'
                      : 'No more reminders today'}
              </Text>
              <Text style={styles.timelineWord}>{shownTimeline ? 'Close' : 'Timeline'}</Text>
              <Animated.View style={turned}>
                <Icon name="chevron" size={12} color={color.textIcon} weight={2.6} />
              </Animated.View>
            </Pressable>
            <Reveal on={shownTimeline} live>
              <View style={styles.timeline}>
                <Timeline
                  reminders={today.reminders}
                  onOpen={actions.open}
                  onTime={props.onTime}
                  onHeld={setHeld}
                  inside={inside}
                  onMove={(task, at) =>
                    act((flint, moment) => flint.setReminder(task.key, fromDate(at), moment))
                  }
                />
              </View>
            </Reveal>
          </View>
        </Reveal>

        <View style={styles.card}>
          <View style={styles.sectionHead}>
            <Label>Focus · pinned</Label>
          </View>
          <Reveal on={today.pinned.length === 0}>
            <Text style={styles.empty}>
              Pin a task to see it here: hold it in its list, then Pin to Today.
            </Text>
          </Reveal>
          {rows(today.pinned, 'pinned')}
          <Reveal on={today.high.length > 0}>
            <View style={styles.line} />
            <Fold
              label="High priority · not pinned"
              count={today.high.length}
              close
              shown={showHigh}
              onPress={() => setShowHigh(!showHigh)}
            />
            <Reveal on={showHigh}>{rows(today.high, 'high')}</Reveal>
          </Reveal>
        </View>
      </Animated.ScrollView>
      <ReorderCopy reorder={reorder}>
        {copy && (
          <TaskRow
            task={copy}
            actions={actions}
            today
            lifted
            selected={selected?.has(copy.key) ?? false}
          />
        )}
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

const STICKY = [0];

const styles = StyleSheet.create({
  page: { paddingTop: 22, paddingBottom: 110, gap: 16 },
  search: { flexDirection: 'row', alignItems: 'center', paddingRight: 16, marginBottom: -6 },
  editing: {
    marginTop: -16,
    marginBottom: -6,
    paddingTop: 16,
    backgroundColor: color.groundWindow,
  },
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
  // Both said: the card's own `paddingVertical` counts before `padding`.
  ask: { paddingHorizontal: 16, paddingVertical: 16, gap: 14 },
  askTitle: { fontFamily: font.medium, fontSize: 16, color: color.textHighlight },
  roll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
  },
  askText: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textBody },
  askButtons: { flexDirection: 'row', gap: 10 },
  grow: { flex: 1 },
  next: { paddingVertical: 0, backgroundColor: color.groundNext },
  nextIn: { paddingTop: 16, paddingHorizontal: 18, gap: 10 },
  nextLine: { height: 1, marginTop: 14, marginHorizontal: 18, backgroundColor: color.edgeFloat },
  timelineHead: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
  timelineText: { flex: 1, fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  timelineOn: { fontFamily: font.medium, color: color.textHighlight },
  timelineWord: { fontFamily: font.regular, fontSize: 14, color: color.textIcon },
  timeline: { paddingLeft: 18, paddingRight: 14, paddingBottom: 14 },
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
  foldText: { fontFamily: font.regular, fontSize: 13, color: color.textSecondary },
  pressed: { opacity: 0.6 },
});
