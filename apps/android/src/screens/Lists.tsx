import { useCallback, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button, IconButton, Label } from '../ui/parts';
import { ReorderCopy, ReorderRow, useReorder } from '../ui/reorder';
import { dropPlace, linesOf } from '../workspace/lists-lines';
import { isUntitled, shownName } from '../workspace/names';
import type { ListsSort, ListSummary } from '../workspace/views';
import { SyncButton } from './Sync';

export type GroupSummary = { readonly id: string; readonly name: string };

/** MOB-01: the PC's sidebar as a screen: groups, lists and notes, quick notes, Settings and Trash. */
export function Lists(props: {
  readonly sort: ListsSort;
  readonly onSort: () => void;
  readonly onSearch: () => void;
  readonly onSync: () => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
  readonly onNew: () => void;
  readonly onSettings: () => void;
  readonly onTrash: () => void;
}): ReactElement {
  const { workspace, act, now, syncView } = useFlint();
  const { sort } = props;
  const [folded, setFolded] = useState<readonly string[]>(() => appState().folded ?? []);
  const view = workspace.listsView(sort);
  const lines = linesOf(view, folded);
  const fold = (id: string): void => {
    const next = folded.includes(id) ? folded.filter((other) => other !== id) : [...folded, id];
    setFolded(next);
    saveAppState({ folded: next });
  };
  const onDrop = useCallback(
    (key: string, to: number): Promise<unknown> =>
      act((flint) => {
        const now = flint.listsView();
        const at = linesOf(now, appState().folded ?? []);
        return at.findIndex(({ id }) => id === key) === to
          ? Promise.resolve(null)
          : flint.placeList(key, dropPlace(now, at, key, to));
      }),
    [act],
  );
  const reorder = useReorder(
    lines.map(({ id }) => id),
    onDrop,
  );
  const copy = lines.find(({ id }) => id === reorder.lifted);

  const connected = syncView.mode !== null && syncView.phase !== 'moved';
  const row = (list: ListSummary, hold?: GestureType): ReactElement => {
    // MOB-01: what syncs carries no mark; what doesn't says so while the rest does.
    const words =
      !connected || syncView.synced.includes(list.id)
        ? null
        : syncView.notices.includes(list.id)
          ? 'no longer synced'
          : syncView.lastSync === null
            ? null
            : 'on this phone';
    const name = list.quick ? shownName(list.name, now) : list.name;
    const untitled = list.quick && isUntitled(list.name);
    const content = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={list.mode === 'note' ? `${name}, note` : `${name}, ${list.open} open`}
        accessibilityActions={[{ name: 'longpress', label: 'More' }]}
        onAccessibilityAction={() => props.onMenu(list, null)}
        onPress={() => props.onOpen(list)}
        style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
      >
        <View style={styles.tile}>
          <Icon
            name={list.quick ? 'file' : list.mode === 'note' ? 'note' : 'lists'}
            size={16}
            color={color.textHeadingSoft}
            weight={2}
          />
        </View>
        <Text numberOfLines={1} style={styles.name}>
          {name}
        </Text>
        {(untitled || words !== null) && (
          <Text style={styles.where}>
            {[untitled ? 'untitled' : null, words].filter(Boolean).join(' · ')}
          </Text>
        )}
        {syncView.conflicts[list.id] !== undefined && (
          <Icon name="cloudAlert" size={18} color={color.textHighlight} />
        )}
        {list.open > 0 && <Text style={styles.count}>{list.open}</Text>}
      </Pressable>
    );
    if (!hold) return content;
    return (
      <GestureDetector gesture={hold}>
        <View collapsable={false}>{content}</View>
      </GestureDetector>
    );
  };

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Lists
        </Text>
        <View style={styles.tools}>
          <SyncButton onPress={props.onSync} />
          <IconButton icon="plus" label="New list or note" size={22} onPress={props.onNew} />
          <IconButton
            icon="sort"
            label="Sort lists"
            on={sort !== 'manual'}
            onPress={props.onSort}
          />
        </View>
      </View>
      <Pressable
        accessibilityRole="search"
        accessibilityLabel="Search lists, notes and tasks"
        onPress={props.onSearch}
        style={({ pressed }) => [styles.search, pressed && styles.itemPressed]}
      >
        <Icon name="search" size={19} color={color.textMuted} />
        <Text style={styles.searchText}>Search lists, notes and tasks</Text>
      </Pressable>
      <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
        <Animated.ScrollView
          ref={reorder.scrollRef}
          scrollEnabled={reorder.lifted === null}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {lines.map((line) => (
            <Animated.View
              key={line.id}
              entering={FadeIn.duration(duration.state)}
              exiting={FadeOut.duration(duration.fast)}
              {...(reorder.lifted === null && {
                layout: LinearTransition.duration(duration.state),
              })}
            >
              <ReorderRow
                reorder={reorder}
                id={line.id}
                movable={line.kind === 'list' && sort === 'manual'}
                onMenu={() =>
                  line.kind === 'list'
                    ? props.onMenu(line.list, line.group)
                    : props.onGroupMenu(line)
                }
              >
                {(hold) => (
                  <View
                    style={[
                      styles.card,
                      line.first && styles.cardFirst,
                      line.last && styles.cardLast,
                    ]}
                  >
                    {line.kind === 'list' ? (
                      row(line.list, hold)
                    ) : (
                      <GestureDetector gesture={hold}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${line.name}, group, ${line.count} lists`}
                          accessibilityState={{ expanded: !line.closed }}
                          accessibilityActions={[{ name: 'longpress', label: 'More' }]}
                          onAccessibilityAction={() => props.onGroupMenu(line)}
                          onPress={() => fold(line.id)}
                          style={({ pressed }) => [styles.groupHead, pressed && styles.itemPressed]}
                        >
                          <View style={!line.closed && styles.turned}>
                            <Icon name="chevron" size={12} color={color.textMuted} weight={2.6} />
                          </View>
                          <View style={styles.grow}>
                            <Label>{line.name}</Label>
                          </View>
                          {line.closed && <Text style={styles.count}>{line.count}</Text>}
                        </Pressable>
                      </GestureDetector>
                    )}
                  </View>
                )}
              </ReorderRow>
            </Animated.View>
          ))}
          {view.quick.length > 0 && (
            <View style={styles.quick}>
              {view.quick.map((list) => (
                <View key={list.id}>{row(list)}</View>
              ))}
            </View>
          )}
          {lines.length === 0 && view.quick.length === 0 && (
            <Text style={styles.empty}>
              No lists yet. Tap + for a list or a note, or write ##name while capturing.
            </Text>
          )}
        </Animated.ScrollView>
        <ReorderCopy reorder={reorder}>{copy?.kind === 'list' && row(copy.list)}</ReorderCopy>
      </View>
      <View style={styles.foot}>
        <View style={styles.grow}>
          <Button label="Settings" icon="settings" onPress={props.onSettings} />
        </View>
        <View style={styles.grow}>
          <Button label="Trash" icon="trash" count={view.trash} onPress={props.onTrash} />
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
  tools: { flexDirection: 'row' },
  title: {
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 48,
    marginHorizontal: 16,
    marginBottom: 15,
    paddingHorizontal: 16,
    borderRadius: radius.bar,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  searchText: { fontFamily: font.regular, fontSize: 15.5, color: color.textMuted },
  // The groups' edges are just outside their 16 px (mockup 14).
  content: { paddingHorizontal: 15, paddingBottom: 16 },
  quick: { marginTop: 4, marginHorizontal: 1, padding: 4 },
  card: {
    paddingHorizontal: 4,
    backgroundColor: color.groundGroup,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: color.edgeDivider,
  },
  cardFirst: {
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  cardLast: {
    paddingBottom: 4,
    marginBottom: 10,
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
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
  where: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  count: { fontFamily: font.mono, fontSize: 13, color: color.textMuted },
  empty: {
    paddingHorizontal: 5,
    fontFamily: font.regular,
    fontSize: 14.5,
    lineHeight: 21,
    color: color.textMuted,
  },
  foot: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
});
