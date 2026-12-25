import { useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, size } from '../theme';
import { Icon } from '../ui/icons';
import { IconButton } from '../ui/parts';
import { TaskRow, type RowActions } from '../ui/TaskRow';
import type { ListItem } from '../workspace/views';

type Item =
  | {
      readonly id: string;
      readonly part: ListItem;
      readonly first: boolean;
      readonly last: boolean;
    }
  | { readonly id: 'completed'; readonly count: number };

/** A task list as a screen (MOB-05), Inbox too: the open tasks in a card, Completed under them. */
export function TaskList(props: {
  readonly id: string;
  readonly actions: RowActions;
  readonly onMore: () => void;
  readonly onBack?: () => void;
}): ReactElement {
  const { workspace, now } = useFlint();
  const [shown, setShown] = useState(false);
  const list = workspace.list(props.id, now);
  const turn = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(shown ? '90deg' : '0deg', { duration: duration.base }) }],
  }));

  const card = (parts: readonly ListItem[], prefix: string): Item[] =>
    parts.map((part, index) => ({
      id: part.kind === 'task' ? part.task.key : `${prefix}${index}`,
      part,
      first: index === 0,
      last: index === parts.length - 1,
    }));
  const items: Item[] = list
    ? [
        ...card(list.items, 'text'),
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

  return (
    <View style={styles.screen}>
      <View style={[styles.header, !props.onBack && styles.headerTab]}>
        {props.onBack && <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />}
        <View style={styles.grow} />
        {props.onBack && <IconButton icon="more" label="More" onPress={props.onMore} />}
      </View>
      <Animated.FlatList
        data={items}
        keyExtractor={(item) => item.id}
        itemLayoutAnimation={LinearTransition.duration(duration.state)}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
            {list?.name ?? 'This list is gone'}
            {list && <Text style={styles.open}> · {list.open} open</Text>}
          </Text>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Icon name="check" size={20} color={color.textMuted} />
            <Text style={styles.emptyText}>
              Nothing here. Tap + to write something down before it’s gone.
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          if (item.id === 'completed' && 'count' in item)
            return (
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
            );
          if (!('part' in item)) return null;
          const { part, first, last } = item;
          return (
            <Animated.View
              entering={FadeIn.duration(duration.state)}
              exiting={FadeOut.duration(duration.fast)}
              style={[styles.card, first && styles.cardFirst, last && styles.cardLast]}
            >
              {!first && <View style={styles.line} />}
              {part.kind === 'task' ? (
                <TaskRow task={part.task} actions={props.actions} />
              ) : (
                <Text style={part.kind === 'heading' ? styles.heading : styles.other}>
                  {part.text}
                </Text>
              )}
            </Animated.View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  pressed: { opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingTop: 10 },
  headerTab: { paddingTop: 16 },
  title: {
    marginHorizontal: 4,
    marginTop: 4,
    marginBottom: 16,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHeadingSoft,
  },
  open: { color: color.textHighlight },
  content: { paddingHorizontal: 16, paddingBottom: 120 },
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
    paddingHorizontal: 18,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  completedText: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textIcon },
  badge: {
    minWidth: 26,
    height: 26,
    paddingHorizontal: 8,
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
    padding: 18,
    borderRadius: radius.card,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color.edgeChip,
  },
  emptyText: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 20,
    color: color.textSecondary,
  },
});
