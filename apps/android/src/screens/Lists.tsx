import { useState, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button, IconButton, Label } from '../ui/parts';
import type { ListSummary } from '../workspace/views';

/** MOB-01: the PC's sidebar as a screen: groups, lists and notes, quick notes, Settings and Trash. */
export function Lists(props: {
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary) => void;
  readonly onNew: () => void;
  readonly onSettings: () => void;
  readonly onTrash: () => void;
}): ReactElement {
  const { workspace } = useFlint();
  const [folded, setFolded] = useState<readonly string[]>([]);
  const { items, quick, trash } = workspace.listsView();
  const row = (list: ListSummary): ReactElement => (
    <Animated.View
      key={list.id}
      entering={FadeIn.duration(duration.state)}
      exiting={FadeOut.duration(duration.fast)}
      layout={LinearTransition.duration(duration.state)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          list.mode === 'note' ? `${list.name}, note` : `${list.name}, ${list.open} open`
        }
        onPress={() => props.onOpen(list)}
        onLongPress={() => props.onMenu(list)}
        style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
      >
        <View style={styles.tile}>
          <Icon
            name={list.mode === 'note' ? 'note' : 'lists'}
            size={16}
            color={color.textHeadingSoft}
            weight={2}
          />
        </View>
        <Text numberOfLines={1} style={styles.name}>
          {list.name}
        </Text>
        {list.open > 0 && <Text style={styles.count}>{list.open}</Text>}
      </Pressable>
    </Animated.View>
  );
  const loose = items.flatMap((item) => (item.kind === 'list' ? [item.list] : []));

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Lists
        </Text>
        <IconButton icon="plus" label="New list or note" size={22} onPress={props.onNew} />
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {items.map((item) => {
          if (item.kind === 'list') return null;
          const closed = folded.includes(item.id);
          return (
            <Animated.View
              key={item.id}
              layout={LinearTransition.duration(duration.state)}
              style={styles.group}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !closed }}
                onPress={() =>
                  setFolded(closed ? folded.filter((id) => id !== item.id) : [...folded, item.id])
                }
                style={({ pressed }) => [styles.groupHead, pressed && styles.itemPressed]}
              >
                <View style={!closed && styles.turned}>
                  <Icon name="chevron" size={12} color={color.textMuted} weight={2.6} />
                </View>
                <Label>{item.name}</Label>
              </Pressable>
              {!closed && item.lists.map(row)}
            </Animated.View>
          );
        })}
        {loose.length > 0 && (
          <Animated.View layout={LinearTransition.duration(duration.state)} style={styles.group}>
            {loose.map(row)}
          </Animated.View>
        )}
        {quick.length > 0 && <View style={styles.group}>{quick.map(row)}</View>}
        {items.length === 0 && quick.length === 0 && (
          <Text style={styles.empty}>
            No lists yet. Tap + for a list or a note, or write ##name while capturing.
          </Text>
        )}
      </ScrollView>
      <View style={styles.foot}>
        <View style={styles.grow}>
          <Button label="Settings" icon="settings" onPress={props.onSettings} />
        </View>
        <View style={styles.grow}>
          <Button label="Trash" icon="trash" count={trash} onPress={props.onTrash} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 20,
    paddingBottom: 10,
    paddingLeft: 20,
    paddingRight: 8,
  },
  title: {
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  content: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  group: {
    padding: 4,
    borderRadius: radius.card,
    backgroundColor: color.groundGroup,
    borderWidth: 1,
    borderColor: color.edgeDivider,
    overflow: 'hidden',
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: radius.row,
  },
  turned: { transform: [{ rotate: '90deg' }] },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    height: 52,
    paddingHorizontal: 12,
    borderRadius: radius.row,
  },
  itemPressed: { backgroundColor: color.groundHover },
  tile: {
    width: 32,
    height: 32,
    borderRadius: radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeFloat,
  },
  name: { flex: 1, fontFamily: font.regular, fontSize: 16, color: color.textBody },
  count: { fontFamily: font.mono, fontSize: 13, color: color.textMuted },
  empty: {
    paddingHorizontal: 4,
    fontFamily: font.regular,
    fontSize: 14.5,
    lineHeight: 21,
    color: color.textMuted,
  },
  foot: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
});
