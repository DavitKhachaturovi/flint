import { useEffect, useState, type ReactElement } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, size } from '../theme';
import { Icon } from '../ui/icons';
import { IconButton, Label } from '../ui/parts';
import { clock } from '../ui/TaskRow';
import type { TrashItem } from '../workspace/views';

/** MOB-10 (DATA-02): what was deleted, by day, newest first. */
export function Trash(props: { readonly onBack: () => void }): ReactElement {
  const { workspace, now, act } = useFlint();
  const [items, setItems] = useState<readonly TrashItem[] | null>(null);
  const { version } = workspace;
  useEffect(() => {
    let current = true;
    void workspace.trash().then((found) => {
      if (current) setItems(found);
    });
    return () => {
      current = false;
    };
  }, [workspace, version]);

  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayOf = (at: number): string => {
    const days = Math.ceil((midnight - at) / 86_400_000);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`;
  };
  const days = new Map<string, TrashItem[]>();
  for (const item of items ?? []) {
    const day = dayOf(item.at);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  const forever = (title: string, files: readonly string[]): void =>
    Alert.alert(title, 'It can’t be brought back.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete for good',
        style: 'destructive',
        onPress: () => void act((flint) => flint.deleteForever(files).then(() => null)),
      },
    ]);

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        <View style={styles.grow} />
        {items !== null && items.length > 0 && (
          <Pressable
            accessibilityRole="button"
            hitSlop={4}
            onPress={() =>
              forever(
                'Empty Trash?',
                items.map(({ file }) => file),
              )
            }
            style={({ pressed }) => [styles.empty, pressed && styles.pressed]}
          >
            <Text style={styles.emptyText}>Empty Trash</Text>
          </Pressable>
        )}
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text accessibilityRole="header" style={styles.title}>
          Trash
        </Text>
        <Text style={styles.line}>
          {items?.length === 0
            ? 'Empty. What you delete is kept here for 30 days.'
            : 'Kept for 30 days, then deleted for good.'}
        </Text>
        {[...days].map(([day, group]) => (
          <View key={day}>
            <View style={styles.day}>
              <Label>{day}</Label>
            </View>
            <View style={styles.card}>
              {group.map((item, index) => (
                <Animated.View
                  key={item.file}
                  entering={FadeIn.duration(duration.state)}
                  exiting={FadeOut.duration(duration.fast)}
                  layout={LinearTransition.duration(duration.state)}
                >
                  <Pressable
                    onLongPress={() => forever(`Delete “${item.title}” now?`, [item.file])}
                    accessibilityHint="Hold to delete it now"
                    style={[styles.item, index > 0 && styles.itemLine]}
                  >
                    <View style={styles.kind}>
                      <Icon
                        name={
                          item.kind === 'task' ? 'task' : item.kind === 'list' ? 'lists' : 'note'
                        }
                        size={15}
                        color={color.textHeadingSoft}
                        weight={2}
                      />
                    </View>
                    <View style={styles.grow}>
                      <Text numberOfLines={1} style={styles.name}>
                        {item.title}
                      </Text>
                      <Text numberOfLines={1} style={styles.meta}>
                        {[
                          { task: 'Task', list: 'List', note: 'Note' }[item.kind],
                          item.from,
                          clock(item.at),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Restore ${item.title}`}
                      hitSlop={6}
                      onPress={() => void act((flint, at) => flint.restore(item.file, at))}
                      style={({ pressed }) => [styles.restore, pressed && styles.pressed]}
                    >
                      <Text style={styles.restoreText}>Restore</Text>
                    </Pressable>
                  </Pressable>
                </Animated.View>
              ))}
            </View>
          </View>
        ))}
        {days.size > 0 && <Text style={styles.foot}>Hold an item to delete it now.</Text>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  pressed: { opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingTop: 10 },
  empty: { height: 44, justifyContent: 'center', paddingHorizontal: 14 },
  emptyText: { fontFamily: font.regular, fontSize: 14.5, color: color.textIcon },
  content: { paddingBottom: 90 },
  title: {
    marginHorizontal: 20,
    marginTop: 4,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  line: {
    marginHorizontal: 20,
    marginTop: 4,
    fontFamily: font.regular,
    fontSize: 14,
    color: color.textMuted,
  },
  day: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8 },
  card: {
    marginHorizontal: 16,
    overflow: 'hidden',
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 14,
  },
  itemLine: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  kind: {
    width: 32,
    height: 32,
    borderRadius: radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeFloat,
  },
  name: { fontFamily: font.regular, fontSize: 15.5, color: color.textBody },
  meta: { marginTop: 2, fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  restore: {
    height: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: radius.button,
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeChip,
  },
  restoreText: { fontFamily: font.regular, fontSize: 13.5, color: color.textPrimary },
  foot: {
    marginHorizontal: 20,
    marginTop: 16,
    fontFamily: font.regular,
    fontSize: 12.5,
    color: color.textMuted,
  },
});
