import { useEffect, useState, type ReactElement } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useFlint } from '../flint';
import { color, font, radius, shadow, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button, IconButton, Label } from '../ui/parts';
import { Come, Rows } from '../ui/presence';
import { SpaceLetter } from '../ui/SpaceLetter';
import { clock } from '../ui/TaskRow';
import { shownName } from '../workspace/names';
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
  /** `Task · Unicorn · 10:21`; before today, without the time. */
  const about = ({ kind, from, tasks, at }: TrashItem): string =>
    [
      { task: 'Task', list: 'List', note: 'Note' }[kind],
      from,
      tasks === null ? null : `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`,
      at >= midnight ? clock(at) : null,
    ]
      .filter(Boolean)
      .join(' · ');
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
        <Come on={items !== null && items.length > 0}>
          <Pressable
            accessibilityRole="button"
            hitSlop={4}
            onPress={() =>
              forever(
                'Empty Trash?',
                (items ?? []).map(({ file }) => file),
              )
            }
            style={({ pressed }) => [styles.empty, pressed && styles.pressed]}
          >
            <Text style={styles.emptyText}>Empty Trash</Text>
          </Pressable>
        </Come>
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
        {/* Once they are known: what loads isn't new. */}
        {items !== null && (
          <Rows items={[...days].map(([id, group]) => ({ id, group }))}>
            {({ item: { id: day, group } }, place) => (
              <View>
                <View style={[styles.day, place > 0 && styles.dayNext]}>
                  <Label>{day}</Label>
                </View>
                <View style={styles.card}>
                  <Rows items={group.map((item) => ({ id: item.file, item }))}>
                    {({ item: { item } }, index) => {
                      const title = item.kind === 'note' ? shownName(item.title, now) : item.title;
                      return (
                        <Pressable
                          onLongPress={() => forever(`Delete “${title}” now?`, [item.file])}
                          accessibilityHint="Hold to delete it now"
                          style={[styles.item, index > 0 && styles.itemLine]}
                        >
                          <View style={styles.kind}>
                            <Icon
                              name={
                                item.kind === 'task'
                                  ? 'task'
                                  : item.kind === 'list'
                                    ? 'lists'
                                    : 'file'
                              }
                              size={15}
                              color={color.textHeadingSoft}
                              weight={2}
                            />
                          </View>
                          <View style={styles.grow}>
                            <Text numberOfLines={1} style={styles.name}>
                              {title}
                            </Text>
                            <Text numberOfLines={1} style={styles.meta}>
                              {about(item)}
                            </Text>
                          </View>
                          {item.space !== undefined && <SpaceLetter name={item.space} />}
                          <Button
                            size="small"
                            tight
                            label="Restore"
                            hint={`Restore ${title}`}
                            onPress={() => void act((flint, at) => flint.restore(item.file, at))}
                          />
                        </Pressable>
                      );
                    }}
                  </Rows>
                </View>
              </View>
            )}
          </Rows>
        )}
        {days.size > 0 && (
          <Text style={styles.foot}>
            Long-press an item for Delete now. Things deleted on a PC show here when they were
            synced.
          </Text>
        )}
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
  dayNext: { paddingTop: 22 },
  card: {
    marginHorizontal: 16,
    overflow: 'hidden',
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingLeft: 16,
    paddingRight: 8,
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
  name: { fontFamily: font.regular, fontSize: 15.5, lineHeight: 20, color: color.textBody },
  meta: { marginTop: 3, fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  foot: {
    marginHorizontal: 20,
    marginTop: 16,
    fontFamily: font.regular,
    fontSize: 12.5,
    lineHeight: 18.75,
    color: color.textMuted,
  },
});
