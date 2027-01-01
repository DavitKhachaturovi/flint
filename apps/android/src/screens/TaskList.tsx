import { useCallback, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  FadeIn,
  LinearTransition,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import { EditBar, EditButton } from '../ui/EditBar';
import { Icon } from '../ui/icons';
import { IconButton } from '../ui/parts';
import { SyncButton } from './Sync';
import { Come, Reveal, useGliding, usePresence } from '../ui/presence';
import { ReorderCopy, ReorderRow, useReorder } from '../ui/reorder';
import { useSpot } from '../ui/spots';
import { TaskRow, type RowActions } from '../ui/TaskRow';
import { sortTasks, type ListItem, type TaskSort } from '../workspace/views';

type Item =
  | { readonly id: string; readonly part: ListItem }
  | { readonly id: 'completed'; readonly count: number };

const SORTED: Readonly<Record<TaskSort, string>> = {
  priority: 'Sorted by priority',
  reminder: 'Sorted by reminder time',
  added: 'Sorted by date added',
};

/** How many rows reach that far down (the lowest is 56 high); very far down, it opens higher. */
const firstRows = (to: number): number => Math.min(200, Math.max(14, Math.ceil(to / 56)));

/** A task list as a screen (MOB-05), Inbox too: the open tasks in a card, Completed under them. */
export function TaskList(props: {
  readonly id: string;
  readonly actions: RowActions;
  readonly onMore: () => void;
  readonly onBack?: () => void;
  /** TASK-08: a temporary order, for this look at the list only. */
  readonly sort: TaskSort | null;
  readonly onSort: (sort: TaskSort | null) => void;
  readonly onSortMenu: () => void;
  readonly onSync: () => void;
  /** Inbox: how rows are swiped, until one was. */
  readonly hint?: boolean;
  /** Inbox: Get started, over its tasks (MOB-12). */
  readonly guide?: ReactElement;
  /** Inbox: one task at a time (MOB-16). */
  readonly onTriage?: () => void;
  /** Inbox: its own way to the search, as Today has (MOB-19). */
  readonly onSearch?: () => void;
  /** The tasks marked in the edit mode (MOB-17, MOB-19); null while not editing. */
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (keys: ReadonlySet<string> | null) => void;
}): ReactElement {
  const { workspace, now, act, syncView } = useFlint();
  const { sort, selected, onSelect } = props;
  const [shown, setShown] = useState(false);
  const list = workspace.list(props.id, now);
  const turn = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(shown ? '90deg' : '0deg', { duration: duration.base }) }],
  }));

  const card = (parts: readonly ListItem[], prefix: string): Item[] =>
    parts.map((part, index) => ({
      // A completed task's row under Completed is another one than the row that left the list.
      id:
        part.kind === 'task'
          ? `${prefix === 'done' ? 'done:' : ''}${part.task.key}`
          : `${prefix}${index}`,
      part,
    }));
  // Sorted, only the tasks show: headings and text have no place in that order (TASK-08).
  const shownItems: readonly ListItem[] = !list
    ? []
    : sort
      ? sortTasks(
          list.items.flatMap((item) => (item.kind === 'task' ? [item.task] : [])),
          sort,
        ).map((task) => ({ kind: 'task', task }))
      : list.items;
  const open = card(shownItems, 'text');
  const keys = open.map(({ id }) => id);
  const joined = keys.join('\n');
  const isTask = new Set(
    open.flatMap((item) => ('part' in item && item.part.kind === 'task' ? [item.id] : [])),
  );
  const tasks = [...isTask].join('\n');
  // Dropped between other tasks; headings and text between them stay where they are (D-22).
  const onDrop = useCallback(
    (key: string, to: number): Promise<unknown> => {
      const all = joined.split('\n');
      const known = new Set(tasks.split('\n'));
      const from = all.indexOf(key);
      if (from === to) return Promise.resolve();
      const rest = all.filter((id) => id !== key);
      const above = rest.slice(0, to).findLast((id) => known.has(id));
      const below = rest.slice(to).find((id) => known.has(id));
      const [at, other] =
        to > from ? (['after', above] as const) : (['before', below ?? above] as const);
      if (other === undefined) return Promise.resolve();
      return act((flint, now) => flint.place(key, at, other, now));
    },
    [act, joined, tasks],
  );
  const reorder = useReorder(keys, onDrop);
  const movable = sort === null && list?.readOnly === null && selected !== null;
  const select = (task: { readonly key: string }): void => {
    const next = new Set(selected);
    if (!next.delete(task.key)) next.add(task.key);
    onSelect(next);
  };
  const copy = open.find(({ id }) => id === reorder.lifted);
  const items: Item[] = list
    ? [
        ...open,
        ...(list.completed.length > 0
          ? [{ id: 'completed' as const, count: list.completed.length }]
          : []),
        ...(shown
          ? card(
              list.completed.map((task) => ({ kind: 'task', task })),
              'done',
            )
          : []),
      ]
    : [];

  const { rows, gone } = usePresence(items);
  const spot = useSpot(`list:${props.id}`);
  const { height } = useWindowDimensions();
  const gliding = useGliding(items.map(({ id }) => id));
  const hasSelected = useRef(false);
  hasSelected.current ||= selected !== null;
  const had = useRef(false);
  const emptied = had.current;
  had.current ||= items.length > 0;
  const justDone = new Map(list?.completed.map((task) => [task.key, task]));

  const title = (
    <Text
      accessibilityRole="header"
      numberOfLines={props.onBack ? 2 : 1}
      style={[styles.title, !props.onBack && styles.titleTab]}
    >
      {list?.name ?? 'This list is gone'}
      {list && (
        <Text accessibilityLabel={`, ${list.open} open`} style={styles.open}>
          {' '}
          · {list.open}
          {/* A tab's title shares its line with the buttons. */}
          {props.onBack ? ' open' : ''}
        </Text>
      )}
    </Text>
  );
  return (
    <View style={styles.screen}>
      {selected ? (
        <EditBar
          key="editing"
          count={selected.size}
          onEnd={() => onSelect(null)}
          onAll={() => onSelect(new Set(isTask))}
          style={[styles.headerSelect, !props.onBack && styles.headerSelectTab]}
        />
      ) : (
        <Animated.View
          key="usual"
          {...(hasSelected.current && { entering: FadeIn.duration(duration.base) })}
          style={[styles.header, !props.onBack && styles.headerTab]}
        >
          {props.onBack ? (
            <>
              <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
              <View style={styles.grow} />
              {syncView.synced.includes(props.id) && <SyncButton onPress={props.onSync} />}
            </>
          ) : (
            title
          )}
          {props.onSearch && (
            <IconButton icon="search" label="Search" size={22} onPress={props.onSearch} />
          )}
          <IconButton icon="sort" label="Sort" on={sort !== null} onPress={props.onSortMenu} />
          {list?.readOnly === null && list.open > 0 && (
            <EditButton onPress={() => onSelect(new Set())} />
          )}
          <IconButton icon="more" label="More" onPress={props.onMore} />
        </Animated.View>
      )}
      <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
        <Animated.FlatList
          ref={reorder.scrollRef as never}
          scrollEnabled={reorder.lifted === null}
          data={rows}
          contentOffset={{ x: 0, y: spot.y }}
          onScrollEndDrag={spot.keep}
          onMomentumScrollEnd={spot.keep}
          keyExtractor={({ item }) => item.id}
          // As far as it was scrolled: a list can't open at rows it doesn't have yet.
          initialNumToRender={firstRows(spot.y + height)}
          maxToRenderPerBatch={8}
          windowSize={7}
          // Not while a row is dropped: the rows are in their new places already.
          {...(reorder.lifted === null &&
            gliding && {
              itemLayoutAnimation: LinearTransition.duration(duration.state),
            })}
          contentContainerStyle={[styles.content, !props.onBack && styles.contentTab]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View>
              {props.onBack && <Reveal on={!selected}>{title}</Reveal>}
              {props.onBack && (
                <Reveal on={selected !== null}>
                  <View style={styles.selectRoom} />
                </Reveal>
              )}
              <Reveal on={props.onTriage !== undefined && !selected && (list?.open ?? 0) > 0}>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={4}
                  onPress={props.onTriage}
                  style={({ pressed }) => [styles.triage, pressed && styles.pressed]}
                >
                  <Text style={styles.triageText}>Triage · {list?.open}</Text>
                  <Icon name="chevron" size={12} color={color.textMuted} weight={2.6} />
                </Pressable>
              </Reveal>
              <Reveal on={sort !== null && !selected}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => props.onSort(null)}
                  style={({ pressed }) => [
                    styles.sorted,
                    props.onBack && styles.sortedUnder,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.sortedText}>{sort && SORTED[sort]} · </Text>
                  <Text style={[styles.sortedText, styles.sortedBack]}>Back to manual order</Text>
                </Pressable>
              </Reveal>
              {props.guide}
              {list?.readOnly && (
                <Text style={styles.sortedText}>
                  {list.readOnly === 'newer-format'
                    ? 'Read-only: it needs a newer Flint.'
                    : 'Read-only: Flint can’t read this file safely.'}
                </Text>
              )}
            </View>
          }
          ListEmptyComponent={
            <Come on fresh={rows.length === 0 && emptied} style={styles.empty}>
              <Icon name="check" size={20} color={color.textMuted} />
              <Text style={styles.emptyText}>
                Nothing here. Tap + to write something down before it’s gone.
              </Text>
            </Come>
          }
          ListFooterComponent={
            <Reveal on={props.hint === true && !selected && open.length > 0}>
              <View style={[styles.empty, styles.hint]}>
                <Icon name="swipe" size={18} color={color.textSecondary} />
                <Text style={styles.emptyText}>
                  Swipe right to complete, left to move or delete. Tap a task for its details.
                </Text>
              </View>
            </Reveal>
          }
          renderItem={({ item: { item, on, fresh }, index }) => {
            if (item.id === 'completed' && 'count' in item)
              return (
                <Reveal on={on} fresh={fresh} onGone={() => gone(item.id)}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: shown }}
                    accessibilityLabel={`Completed, ${item.count}`}
                    onPress={() => setShown(!shown)}
                    style={({ pressed }) => [styles.completed, pressed && styles.pressed]}
                  >
                    <Animated.View style={turn}>
                      <Icon name="chevron" size={12} color={color.textMuted} weight={2.6} />
                    </Animated.View>
                    <Text style={styles.completedText}>Completed</Text>
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{item.count}</Text>
                    </View>
                  </Pressable>
                </Reveal>
              );
            if (!('part' in item)) return null;
            const inCard = (at: number): boolean => 'part' in (rows[at]?.item ?? {});
            const first = !inCard(index - 1);
            const last = !inCard(index + 1);
            // Completed: its check fills first, then it goes to Completed (D-67, D-76).
            const done =
              !on && item.part.kind === 'task' && !item.part.task.done
                ? justDone.get(item.part.task.key)
                : undefined;
            const part: ListItem =
              done && item.part.kind === 'task'
                ? { kind: 'task', task: { ...item.part.task, done: true } }
                : item.part;
            return (
              <Reveal
                on={on}
                fresh={fresh}
                live
                {...(done && { wait: duration.fast })}
                onGone={() => gone(item.id)}
              >
                {/* The whole piece of the card moves aside, its edges too. */}
                <ReorderRow
                  reorder={reorder}
                  id={item.id}
                  movable={movable && isTask.has(item.id)}
                  onMenu={
                    part.kind === 'task' && !selected
                      ? () => props.actions.menu(part.task)
                      : undefined
                  }
                >
                  {({ hold, drag }) => (
                    <View style={[styles.card, first && styles.cardFirst, last && styles.cardLast]}>
                      {!first && <View style={styles.line} />}
                      {part.kind === 'task' ? (
                        <TaskRow
                          task={part.task}
                          actions={props.actions}
                          hold={hold}
                          drag={drag}
                          leaving={!on}
                          {...(selected && {
                            selected: selected.has(part.task.key),
                            onSelect: select,
                          })}
                        />
                      ) : (
                        <Text style={part.kind === 'heading' ? styles.heading : styles.other}>
                          {part.text}
                        </Text>
                      )}
                    </View>
                  )}
                </ReorderRow>
              </Reveal>
            );
          }}
        />
        <ReorderCopy reorder={reorder}>
          {copy && 'part' in copy && copy.part.kind === 'task' && (
            <TaskRow
              task={copy.part.task}
              actions={props.actions}
              lifted
              selected={selected?.has(copy.part.task.key) ?? false}
            />
          )}
        </ReorderCopy>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  pressed: { opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingTop: 10 },
  headerTab: { paddingTop: 20, paddingBottom: 8, paddingLeft: 20, paddingRight: 8 },
  title: {
    marginHorizontal: 5,
    marginTop: 4,
    marginBottom: 15,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHeadingSoft,
  },
  titleTab: { flex: 1, marginHorizontal: 0, marginTop: 0, marginBottom: 0 },
  open: { color: color.textHighlight },
  // As high as the one it takes the place of, so that the rows stay where they are.
  headerSelect: { paddingHorizontal: 8 },
  headerSelectTab: { paddingTop: 20, paddingBottom: 8 },
  selectRoom: { height: 12 },
  triage: {
    alignSelf: 'flex-start',
    height: 40,
    marginTop: -10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
  },
  triageText: { fontFamily: font.regular, fontSize: 15, color: color.textSecondary },
  sorted: { flexDirection: 'row', minHeight: 44, alignItems: 'center' },
  sortedUnder: { marginTop: -12 },
  sortedText: {
    marginLeft: 4,
    marginBottom: 8,
    fontFamily: font.regular,
    fontSize: 14,
    color: color.textMuted,
  },
  sortedBack: { marginLeft: 0, color: color.textPrimary },
  // The card's edge is just outside its 16 px (mockup 14).
  content: { paddingHorizontal: 15, paddingBottom: 120 },
  contentTab: { paddingTop: 9 },
  card: {
    overflow: 'hidden',
    backgroundColor: color.groundCard,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: color.edgeCard,
  },
  cardFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  cardLast: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
  line: { height: 1, marginLeft: 58, backgroundColor: color.edgeDivider },
  heading: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
    fontFamily: font.semibold,
    fontSize: 14,
    color: color.textSecondary,
  },
  other: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    fontFamily: font.regular,
    fontSize: 14.5,
    lineHeight: 21,
    color: color.textMuted,
  },
  completed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 56,
    marginVertical: 14,
    marginHorizontal: 1,
    paddingHorizontal: 18,
    borderRadius: radius.card,
    boxShadow: shadow.card,
    backgroundColor: color.groundCard,
  },
  completedText: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textIcon },
  badge: {
    minWidth: 26,
    height: 26,
    paddingHorizontal: 7,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeChip,
  },
  badgeText: { fontFamily: font.mono, fontSize: 12, color: color.textPrimary },
  empty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 1,
    paddingVertical: 13,
    paddingHorizontal: 17,
    borderRadius: radius.card,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color.edgeChip,
  },
  hint: { marginTop: 17 },
  emptyText: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 18,
    color: color.textSecondary,
  },
});
