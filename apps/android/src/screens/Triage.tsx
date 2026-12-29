import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  SlideInLeft,
  SlideInRight,
  SlideOutLeft,
  SlideOutRight,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appState, rememberList } from '../app-state';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { NotesPreview } from '../ui/NotesPreview';
import { Button, Chip, IconButton, Label, PriorityMark } from '../ui/parts';
import { capturedWhen } from '../workspace/names';
import { moveTargets } from '../workspace/recent-lists';
import {
  back,
  canGoBack,
  cardOf,
  counts,
  stepped,
  triage,
  undoes,
  undone,
  type Outcome,
  type Triage as State,
} from '../workspace/triage';
import type { TaskRow } from '../workspace/views';
import { INBOX, type Done, type MoveTarget, type Workspace } from '../workspace/workspace';
import { MoveSheet, PrioritySheet, ReminderSheet } from './Sheets';

/** Where Triage was, and the change its Undo is for; kept while Flint runs (D-114). */
export interface TriageMemory {
  readonly state: State;
  readonly change: number;
}

/** How many lists are buttons (mockup 20). */
const BUTTONS = 3;

const openTasks = (flint: Workspace, now: Date): TaskRow[] =>
  flint
    .list(INBOX, now)
    ?.items.flatMap((item) => (item.kind === 'task' && !item.task.done ? [item.task] : [])) ?? [];

/**
 * MOB-16 (TASK-14, mockup 20): Inbox one task at a time. What takes the task out of Inbox, and Keep,
 * brings the next card; priority, pin and reminder stay on this one. Everything to press is in the
 * lower third. No swipes: in a list a swipe to the right completes.
 */
export function Triage(props: {
  readonly memory: TriageMemory | null;
  readonly onMemory: (memory: TriageMemory | null) => void;
  readonly onClose: () => void;
  readonly onOpen: (task: TaskRow) => void;
  readonly onOpenFile: (link: string) => void;
}): ReactElement {
  const { workspace, now, act, say } = useFlint();
  const { memory, onMemory } = props;
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState<'lists' | 'priority' | 'reminder' | null>(null);
  const [way, setWay] = useState<'next' | 'back'>('next');
  const busy = useRef(false);
  const infos = workspace.listInfos();
  // They stay where they are while Triage is open: a button that moved would be pressed by mistake.
  const [buttons, setButtons] = useState<readonly string[]>(() =>
    moveTargets(infos, appState().recentLists ?? [], INBOX)
      .slice(0, BUTTONS)
      .map(({ id }) => id),
  );
  // One that is gone (an undone new list) makes room for the next.
  const targets = moveTargets(infos, appState().recentLists ?? [], INBOX);
  const lists = [
    ...buttons.flatMap((id) => targets.find((list) => list.id === id) ?? []),
    ...targets.filter(({ id }) => !buttons.includes(id)),
  ].slice(0, BUTTONS);

  const open = openTasks(workspace, now);
  const looked = triage(open, memory?.state ?? null);
  // Something else was changed since (the task's own screen): Undo would take that back.
  const state =
    memory && memory.change !== workspace.ownChanges ? { ...looked, fresh: false } : looked;
  const task = open.find(({ key }) => key === cardOf(state)) ?? null;
  const total = state.queue.length;
  const share = total === 0 ? 1 : state.at / total;
  const fill = useAnimatedStyle(() => ({
    width: withTiming(`${Math.max(share, 0.02) * 100}%`, { duration: duration.page }),
  }));

  const keep = (next: State): void => onMemory({ state: next, change: workspace.ownChanges });
  /** A button: its change, then the step; a change that failed leaves the card. */
  const step = async (
    outcome: Outcome | null,
    change?: (flint: Workspace, at: Date) => Promise<Done | null>,
  ): Promise<Done | null> => {
    if (busy.current || !task) return null;
    busy.current = true;
    try {
      const done = change ? await act(change, { quiet: true }) : null;
      if (change && !done) return null;
      if (outcome) {
        tick();
        setWay('next');
      }
      keep(stepped(state, openTasks(workspace, new Date()), outcome));
      return done;
    } catch {
      say('That couldn’t be done. Nothing was changed.');
      return null;
    } finally {
      busy.current = false;
    }
  };
  const moveTo = (to: MoveTarget): void => {
    if (!task) return;
    void step('moved', (flint, at) => flint.moveTo(task.key, to, at)).then((done) => {
      if (!done) return;
      rememberList(done.listId);
      if (!lists.some(({ id }) => id === done.listId))
        setButtons([...lists.slice(0, BUTTONS - 1).map(({ id }) => id), done.listId]);
    });
  };
  const undo = async (): Promise<void> => {
    const how = undoes(state);
    if (busy.current || how === null) return;
    busy.current = true;
    try {
      if (how === 'change' && !(await workspace.undo(new Date()))) return;
      setWay('back');
      keep(undone(state));
    } catch {
      say('That couldn’t be undone');
    } finally {
      busy.current = false;
    }
  };
  // Left at the end, also with Android's back: the next time starts afresh.
  const ended = useRef(false);
  ended.current = !task;
  useEffect(
    () => () => {
      if (ended.current) onMemory(null);
    },
    [onMemory],
  );

  if (!task) {
    const { moved, done, deleted, kept } = counts(state);
    const rows: readonly (readonly [IconName, string, number])[] = [
      ['folder', 'Moved', moved],
      ['check', 'Done', done],
      ['trash', 'Deleted', deleted],
      ['inbox', 'Kept in Inbox', kept],
    ];
    return (
      <View style={styles.screen}>
        <Header onClose={props.onClose} onUndo={undoes(state) ? () => void undo() : null} />
        <Animated.View entering={FadeIn.duration(duration.page)} style={styles.end}>
          <Text accessibilityRole="header" style={styles.endTitle}>
            Inbox is <Text style={styles.strong}>sorted.</Text>
          </Text>
          <View style={styles.sum}>
            {rows.map(([icon, name, count], index) => (
              <View key={name} style={[styles.sumRow, index > 0 && styles.sumLine]}>
                <Icon name={icon} size={20} color={color.textMuted} />
                <Text style={styles.sumText}>{name}</Text>
                <Text style={styles.sumCount}>{count}</Text>
              </View>
            ))}
          </View>
        </Animated.View>
        <View style={styles.foot}>
          <Button primary size="large" label="Back to Inbox" onPress={props.onClose} />
        </View>
      </View>
    );
  }

  const { key, priority, reminder, pinned, subtasks } = task;
  const captured = capturedWhen(task.added, now);
  return (
    <View style={styles.screen}>
      <Header
        count={`${state.at + 1} of ${total}`}
        onClose={props.onClose}
        onBack={
          canGoBack(state, open)
            ? () => {
                setWay('back');
                keep(back(state, open));
              }
            : null
        }
        onUndo={undoes(state) ? () => void undo() : null}
      />
      <View style={styles.track}>
        <Animated.View style={[styles.fill, fill]} />
      </View>
      <View style={styles.stage}>
        <Animated.View
          key={key}
          entering={(way === 'next' ? SlideInRight : SlideInLeft).duration(duration.page)}
          exiting={(way === 'next' ? SlideOutLeft : SlideOutRight).duration(duration.state)}
          style={styles.card}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.cardText}
            style={styles.grow}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityHint="Opens the task"
              onPress={() => props.onOpen(task)}
              style={({ pressed }) => [styles.cardPress, pressed && styles.pressed]}
            >
              {captured !== null && <Text style={styles.when}>{captured}</Text>}
              <Text style={styles.title}>{task.title}</Text>
              {task.body.trim() !== '' && (
                <NotesPreview text={task.body} onOpenFile={props.onOpenFile} />
              )}
              {subtasks.length > 0 && (
                <View style={styles.subtasks}>
                  <Label>
                    Subtasks · {subtasks.filter(({ done }) => done).length} of {subtasks.length}
                  </Label>
                  {subtasks.map((each) => (
                    <Text key={each.key} style={[styles.subtask, each.done && styles.subtaskDone]}>
                      {each.title}
                    </Text>
                  ))}
                </View>
              )}
            </Pressable>
          </ScrollView>
          <Animated.View layout={LinearTransition.duration(duration.state)} style={styles.chips}>
            <Chip
              large
              empty={!priority}
              label={`Priority: ${priority ?? 'none'}`}
              text={priority ? priority[0]?.toUpperCase() + priority.slice(1) : 'Priority'}
              mark={
                priority ? (
                  <PriorityMark priority={priority} />
                ) : (
                  <Icon name="flag" size={14} color={color.textSecondary} weight={2} />
                )
              }
              onPress={() => setSheet('priority')}
            />
            <Chip
              large
              empty={!pinned}
              label={pinned ? 'Unpin from Today' : 'Pin to Today'}
              text={pinned ? 'Pinned' : 'Pin'}
              mark={
                <Icon
                  name="pin"
                  size={14}
                  color={pinned ? color.textPrimary : color.textSecondary}
                  weight={2}
                />
              }
              onPress={() => void step(null, (flint, at) => flint.setPinned(key, !pinned, at))}
            />
            <Chip
              large
              empty={!reminder || reminder.state === 'off'}
              label={`Reminder: ${reminder?.label ?? 'none'}`}
              text={reminder?.label ?? 'Reminder'}
              mark={
                <Icon
                  name="bell"
                  size={14}
                  color={reminder ? color.textPrimary : color.textSecondary}
                  weight={2}
                />
              }
              onPress={() => setSheet('reminder')}
            />
          </Animated.View>
        </Animated.View>
      </View>
      <View style={styles.dock}>
        <Label>Move to</Label>
        <View style={styles.lists}>
          {lists.map(({ id, name }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={`Move to ${name}`}
              onPress={() => moveTo(id)}
              style={({ pressed }) => [styles.list, pressed && styles.pressed]}
            >
              <Icon name="hash" size={17} color={color.textMuted} />
              <Text numberOfLines={1} style={styles.listText}>
                {name}
              </Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() => setSheet('lists')}
            style={({ pressed }) => [styles.list, styles.all, pressed && styles.pressed]}
          >
            <Icon name="lists" size={17} color={color.textMuted} />
            <Text numberOfLines={1} style={[styles.listText, styles.allText]}>
              {lists.length === 0 ? 'Choose or name a list…' : 'All lists…'}
            </Text>
          </Pressable>
        </View>
        <View style={styles.acts}>
          <Act
            icon="trash"
            label="Delete"
            onPress={() => void step('deleted', (flint, at) => flint.deleteTask(key, at))}
          />
          <Act
            icon="check"
            label="Done"
            onPress={() => void step('done', (flint, at) => flint.setDone(key, true, at))}
          />
          <Act icon="move" label="Keep" onPress={() => void step('kept')} />
        </View>
      </View>
      {/* Over the whole window, as the app's other sheets. */}
      {sheet !== null && (
        <View
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, { top: -insets.top, bottom: -insets.bottom }]}
        >
          {sheet === 'lists' && (
            <MoveSheet
              from={INBOX}
              onClose={() => setSheet(null)}
              onPick={(to) => {
                setSheet(null);
                moveTo(to);
              }}
            />
          )}
          {sheet === 'priority' && (
            <PrioritySheet
              now={priority}
              onClose={() => setSheet(null)}
              onPick={(next) => {
                setSheet(null);
                if (next !== priority)
                  void step(null, (flint, at) => flint.setPriority(key, next, at));
              }}
            />
          )}
          {sheet === 'reminder' && (
            <ReminderSheet
              has={reminder !== null}
              off={reminder?.state === 'off'}
              at={reminder?.at ?? null}
              onClose={() => setSheet(null)}
              onPick={(when) => {
                setSheet(null);
                void step(null, (flint, at) => flint.setReminder(key, when, at));
              }}
              onMute={(off) => {
                setSheet(null);
                void step(null, (flint, at) => flint.setMuted(key, off, at));
              }}
            />
          )}
        </View>
      )}
    </View>
  );
}

function Header(props: {
  readonly count?: string;
  readonly onClose: () => void;
  readonly onBack?: (() => void) | null;
  /** Null: there is nothing to undo here. */
  readonly onUndo: (() => void) | null;
}): ReactElement {
  return (
    <View style={styles.header}>
      <View style={styles.side}>
        <IconButton icon="close" label="Close Triage" onPress={props.onClose} />
        {props.onBack && (
          <Animated.View
            entering={FadeIn.duration(duration.base)}
            exiting={FadeOut.duration(duration.fast)}
          >
            <IconButton icon="back" label="The task before" onPress={props.onBack} />
          </Animated.View>
        )}
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.count}>
        {props.count}
      </Text>
      <View style={[styles.side, styles.sideEnd]}>
        {props.onUndo && (
          <Animated.View
            entering={FadeIn.duration(duration.base)}
            exiting={FadeOut.duration(duration.fast)}
          >
            <Pressable
              accessibilityRole="button"
              onPress={props.onUndo}
              style={({ pressed }) => [styles.undo, pressed && styles.pressed]}
            >
              <Text style={styles.undoText}>Undo</Text>
            </Pressable>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

function Act(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [styles.act, pressed && styles.pressed]}
    >
      <Icon name={props.icon} size={20} />
      <Text style={styles.actText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  pressed: { opacity: 0.6 },
  strong: { color: color.textHighlight },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 12 },
  side: { width: 92, height: 44, flexDirection: 'row' },
  sideEnd: { justifyContent: 'flex-end' },
  count: {
    flex: 1,
    textAlign: 'center',
    fontFamily: font.mono,
    fontSize: 13.5,
    color: color.textIcon,
  },
  undo: { height: 44, justifyContent: 'center', paddingHorizontal: 12 },
  undoText: { fontFamily: font.semibold, fontSize: 15, color: color.textHighlight },
  track: {
    height: 3,
    marginTop: 6,
    marginHorizontal: 20,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: color.groundTile,
  },
  fill: { height: '100%', borderRadius: 2, backgroundColor: color.strongBg },
  stage: { flex: 1, overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 16 },
  card: {
    flex: 1,
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  cardText: { flexGrow: 1 },
  cardPress: { flexGrow: 1, gap: 10, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12 },
  when: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  title: {
    fontFamily: font.semibold,
    fontSize: 22,
    lineHeight: 28.6,
    letterSpacing: -0.22,
    color: color.textHighlight,
  },
  subtasks: { gap: 8, paddingTop: 6 },
  subtask: { fontFamily: font.regular, fontSize: 15, color: color.textBody },
  subtaskDone: { color: color.textFaint, textDecorationLine: 'line-through' },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 16,
  },
  dock: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopColor: color.edgeDivider,
    backgroundColor: color.groundSidebar,
  },
  lists: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  list: {
    flexGrow: 1,
    flexBasis: '45%',
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  listText: { flex: 1, fontFamily: font.regular, fontSize: 15.5, color: color.textHighlight },
  all: { backgroundColor: 'transparent' },
  allText: { color: color.textSecondary },
  acts: { flexDirection: 'row', gap: 8, marginTop: 6 },
  act: {
    flex: 1,
    height: 68,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: radius.bar,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  actText: { fontFamily: font.regular, fontSize: 13, color: color.textIcon },
  end: { flex: 1, justifyContent: 'center', gap: 24, paddingHorizontal: 28 },
  endTitle: {
    fontFamily: font.bold,
    fontSize: size.greeting,
    letterSpacing: -0.9,
    color: color.textHeadingSoft,
  },
  sum: {
    paddingVertical: 4,
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  sumRow: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 18,
  },
  sumLine: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  sumText: { flex: 1, fontFamily: font.regular, fontSize: 16, color: color.textBody },
  sumCount: { fontFamily: font.mono, fontSize: 16, color: color.textHighlight },
  foot: { paddingHorizontal: 16, paddingBottom: 14 },
});
