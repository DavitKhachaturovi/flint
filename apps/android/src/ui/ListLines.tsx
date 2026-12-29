import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { color, font, radius } from '../theme';
import { dropPlace, linesOf } from '../workspace/lists-lines';
import { shownName } from '../workspace/names';
import { dayLabel, noteLine, onlyKind } from '../workspace/notes-view';
import type { ListsSort, ListSummary } from '../workspace/views';
import { Icon } from './icons';
import { Label } from './parts';
import { Reveal, Rows } from './presence';
import { ReorderCopy, ReorderRow, useReorder } from './reorder';

export type GroupSummary = { readonly id: string; readonly name: string };

/**
 * The PC's sidebar as rows, one kind of it (MOB-01, MOB-18): the groups and what is loose between
 * them, held to move or for the menu. The Lists tab has the task lists, Notes the notes, with its
 * quick notes on top as on the PC.
 */
export function ListLines(props: {
  readonly kind: 'tasks' | 'note';
  readonly sort: ListsSort;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
  /** Said while there is nothing. */
  readonly empty: string;
  /** Room under the last row, for a + button. */
  readonly foot?: number;
}): ReactElement {
  const { workspace, act, now, syncView } = useFlint();
  const { kind, sort } = props;
  const [folded, setFolded] = useState<readonly string[]>(() => appState().folded ?? []);
  const view = onlyKind(workspace.listsView(sort), kind);
  const lines = linesOf(view, folded);
  const fold = (id: string): void => {
    const next = folded.includes(id) ? folded.filter((other) => other !== id) : [...folded, id];
    setFolded(next);
    saveAppState({ folded: next });
  };
  const onDrop = useCallback(
    (key: string, to: number): Promise<unknown> =>
      act((flint) => {
        const all = flint.listsView();
        const at = linesOf(onlyKind(all, kind), appState().folded ?? []);
        return at.findIndex(({ id }) => id === key) === to
          ? Promise.resolve(null)
          : flint.placeList(key, dropPlace(all, at, key, to));
      }),
    [act, kind],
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
    const content = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={list.mode === 'note' ? `${name}, note` : `${name}, ${list.open} open`}
        accessibilityActions={[{ name: 'longpress', label: 'More' }]}
        onAccessibilityAction={() => props.onMenu(list, null)}
        onPress={() => props.onOpen(list)}
        // A quick note doesn't move, so nothing else holds it.
        {...(!hold && { onLongPress: () => props.onMenu(list, null) })}
        style={({ pressed }) => [
          styles.item,
          kind === 'note' && styles.itemNote,
          pressed && styles.itemPressed,
        ]}
      >
        <View style={styles.tile}>
          <Icon
            name={list.quick ? 'file' : list.mode === 'note' ? 'note' : 'lists'}
            size={16}
            color={color.textHeadingSoft}
            weight={2}
          />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={1} style={styles.name}>
            {name}
          </Text>
          {kind === 'note' && <FirstLine list={list} />}
        </View>
        {words !== null && <Text style={styles.where}>{words}</Text>}
        {syncView.conflicts[list.id] !== undefined && (
          <Icon name="cloudAlert" size={18} color={color.textHighlight} />
        )}
        {kind === 'note' ? (
          <Text style={styles.count}>{dayLabel(list, sort, now)}</Text>
        ) : (
          list.open > 0 && <Text style={styles.count}>{list.open}</Text>
        )}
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
    <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
      <Animated.ScrollView
        ref={reorder.scrollRef}
        scrollEnabled={reorder.lifted === null}
        contentContainerStyle={[
          styles.content,
          props.foot !== undefined && { paddingBottom: props.foot + GAP },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.ungap} />
        <Reveal on={view.quick.length > 0}>
          <View style={styles.gap}>
            <View style={[styles.card, styles.cardFirst, styles.cardLast]}>
              <View style={styles.quickHead}>
                <Label>Quick notes</Label>
              </View>
              <Rows items={view.quick}>{({ item }) => row(item)}</Rows>
            </View>
          </View>
        </Reveal>
        <Rows items={lines} still={reorder.lifted !== null}>
          {({ item: line }, index, all) => {
            // A group that folds keeps its edges until its rows are gone.
            const [before, after] = [all[index - 1], all[index + 1]];
            const first = line.first && (before === undefined || before.on || before.item.last);
            const last = line.last && (after === undefined || after.on || after.item.first);
            return (
              <ReorderRow
                reorder={reorder}
                id={line.id}
                movable={line.kind === 'list' && sort === 'manual'}
                above={line.first ? GAP + CARD_EDGE : 0}
                onMenu={() =>
                  line.kind === 'list'
                    ? props.onMenu(line.list, line.group)
                    : props.onGroupMenu(line)
                }
              >
                {(hold) => (
                  <View style={line.first && styles.gap}>
                    <View style={[styles.card, first && styles.cardFirst, last && styles.cardLast]}>
                      {line.kind === 'list' ? (
                        row(line.list, hold)
                      ) : (
                        <GestureDetector gesture={hold}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${line.name}, group, ${line.count} ${kind === 'note' ? 'notes' : 'lists'}`}
                            accessibilityState={{ expanded: !line.closed }}
                            accessibilityActions={[{ name: 'longpress', label: 'More' }]}
                            onAccessibilityAction={() => props.onGroupMenu(line)}
                            onPress={() => fold(line.id)}
                            style={({ pressed }) => [
                              styles.groupHead,
                              pressed && styles.itemPressed,
                            ]}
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
                  </View>
                )}
              </ReorderRow>
            );
          }}
        </Rows>
        <Reveal on={lines.length === 0 && view.quick.length === 0}>
          <Text style={styles.empty}>{props.empty}</Text>
        </Reveal>
      </Animated.ScrollView>
      <ReorderCopy reorder={reorder}>{copy?.kind === 'list' && row(copy.list)}</ReorderCopy>
    </View>
  );
}

/** A note's first words under its name (MOB-18); read again only when the note changed. */
function FirstLine(props: { readonly list: ListSummary }): ReactElement {
  const { workspace } = useFlint();
  const { id, edited } = props.list;
  const line = useMemo(() => {
    void edited;
    return noteLine(workspace.noteStart(id));
  }, [workspace, id, edited]);
  return (
    <Text numberOfLines={1} style={styles.under}>
      {line}
    </Text>
  );
}

/** Above every card: a group that folds closes its rows, never the room before the next one. */
const GAP = 10;
/** A card's border and the room inside it, before its first row. */
const CARD_EDGE = 5;

const styles = StyleSheet.create({
  grow: { flex: 1 },
  content: { paddingHorizontal: 15, paddingBottom: 16 + GAP },
  gap: { paddingTop: GAP },
  ungap: { marginTop: -GAP },
  quickHead: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 12 },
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
  name: { fontFamily: font.regular, fontSize: 16, color: color.textBody },
  where: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  count: { fontFamily: font.mono, fontSize: 13, color: color.textMuted },
  empty: {
    paddingHorizontal: 5,
    fontFamily: font.regular,
    fontSize: 14.5,
    lineHeight: 21,
    color: color.textMuted,
  },
  words: { flex: 1 },
  itemNote: { height: 58 },
  under: { fontFamily: font.regular, fontSize: 12.5, lineHeight: 17, color: color.textMuted },
});
