import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, useAnimatedReaction } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { appState, saveAppState } from '../app-state';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import { dropPlace, groupUnder, linesOf } from '../workspace/lists-lines';
import { shownName } from '../workspace/names';
import { dayLabel, noteLine, onlyKind } from '../workspace/notes-view';
import type { ListsSort, ListSummary } from '../workspace/views';
import { Handle } from './EditBar';
import { Icon } from './icons';
import { Label, Mark } from './parts';
import { Reveal, Rows } from './presence';
import { ReorderCopy, ReorderRow, useReorder, type RowGestures } from './reorder';

export type GroupSummary = { readonly id: string; readonly name: string };

/**
 * The PC's sidebar as rows, one kind of it (MOB-01, MOB-18): the groups and what is loose between
 * them, held for the menu, moved in the edit mode (MOB-19). The Lists tab has the task lists, Notes the notes, with its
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
  /** The lists marked in the edit mode; null while not editing. */
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (ids: ReadonlySet<string>) => void;
}): ReactElement {
  const { workspace, act, now, syncView } = useFlint();
  const { kind, sort, selected } = props;
  const editing = selected !== null;
  const [folded, setFolded] = useState<readonly string[]>(() => appState().folded ?? []);
  const view = onlyKind(workspace.listsView(sort), kind, editing);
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
        const at = // Only the edit mode drags, and it shows every group.
          linesOf(onlyKind(all, kind, true), appState().folded ?? []);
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
  /** The group that what is dragged would go into: it lights up (D-80). */
  const [into, setInto] = useState<string | null>(null);
  const { active, to: place } = reorder.shared;
  const over = (key: string, to: number): void => {
    const next = groupUnder(workspace.listsView(), lines, key, to);
    if (next !== into && next !== null) tick();
    setInto(next);
  };
  useAnimatedReaction(
    () => (active.value === '' ? null : { key: active.value, to: place.value }),
    (now, before) => {
      if (now && (now.key !== before?.key || now.to !== before.to))
        scheduleOnRN(over, now.key, now.to);
    },
  );
  const { lifted } = reorder;
  useEffect(() => {
    if (lifted === null) setInto(null);
  }, [lifted]);
  const select = (id: string): void => {
    tick();
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    props.onSelect(next);
  };

  const connected = syncView.mode !== null && syncView.phase !== 'moved';
  const row = (list: ListSummary, gestures?: RowGestures, copied = false): ReactElement => {
    const marked = selected?.has(list.id) ?? false;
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
        accessibilityRole={editing ? 'checkbox' : 'button'}
        accessibilityLabel={list.mode === 'note' ? `${name}, note` : `${name}, ${list.open} open`}
        {...(editing
          ? { accessibilityState: { checked: marked } }
          : {
              accessibilityActions: [{ name: 'longpress', label: 'More' }],
              onAccessibilityAction: () => props.onMenu(list, null),
            })}
        onPress={() => (editing ? select(list.id) : props.onOpen(list))}
        // A quick note doesn't move, so it has no gestures of its own.
        {...(!gestures && !editing && { onLongPress: () => props.onMenu(list, null) })}
        style={({ pressed }) => [
          styles.item,
          kind === 'note' && styles.itemNote,
          marked && styles.itemMarked,
          pressed && styles.itemPressed,
        ]}
      >
        {editing && <Mark on={marked} />}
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
        {(gestures?.drag !== undefined || copied) && (
          <Handle {...(gestures?.drag && { drag: gestures.drag })} />
        )}
      </Pressable>
    );
    if (!gestures) return content;
    return (
      <GestureDetector gesture={gestures.hold}>
        <View collapsable={false}>{content}</View>
      </GestureDetector>
    );
  };

  return (
    <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
      <Animated.ScrollView
        ref={reorder.scrollRef}
        scrollEnabled={reorder.lifted === null}
        contentContainerStyle={styles.content}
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
                movable={editing && line.kind === 'list' && sort === 'manual'}
                above={line.first ? GAP + CARD_EDGE : 0}
                onMenu={
                  editing
                    ? undefined
                    : () =>
                        line.kind === 'list'
                          ? props.onMenu(line.list, line.group)
                          : props.onGroupMenu(line)
                }
              >
                {(gestures) => (
                  <View style={line.first && styles.gap}>
                    <View
                      style={[
                        styles.card,
                        first && styles.cardFirst,
                        last && styles.cardLast,
                        into !== null &&
                          into === (line.kind === 'group' ? line.id : line.group) &&
                          styles.cardInto,
                      ]}
                    >
                      {line.kind === 'list' ? (
                        row(line.list, gestures)
                      ) : (
                        <GestureDetector gesture={gestures.hold}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${line.name}, group, ${line.count} ${kind === 'note' ? 'notes' : 'lists'}`}
                            accessibilityState={{ expanded: !line.closed }}
                            {...(!editing && {
                              accessibilityActions: [{ name: 'longpress', label: 'More' }],
                              onAccessibilityAction: () => props.onGroupMenu(line),
                            })}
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
                            {into === line.id ? (
                              <Animated.Text
                                entering={FadeIn.duration(duration.fast)}
                                exiting={FadeOut.duration(duration.fast)}
                                style={styles.dropHere}
                              >
                                Drop to add
                              </Animated.Text>
                            ) : line.count === 0 && line.others > 0 ? (
                              <Text style={styles.where}>
                                {kind === 'note' ? 'Only lists so far' : 'Only notes so far'}
                              </Text>
                            ) : (
                              line.closed && <Text style={styles.count}>{line.count}</Text>
                            )}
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
      <ReorderCopy reorder={reorder}>
        {copy?.kind === 'list' && row(copy.list, undefined, true)}
      </ReorderCopy>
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
  // Room for the + button under the last row.
  content: { paddingHorizontal: 15, paddingBottom: 100 + GAP },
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
  cardInto: { borderColor: color.textHighlight, backgroundColor: color.groundTile },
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
  itemMarked: { backgroundColor: color.groundTile },
  dropHere: { fontFamily: font.medium, fontSize: 12.5, color: color.textHighlight },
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
