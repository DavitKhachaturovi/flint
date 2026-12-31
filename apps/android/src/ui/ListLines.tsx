import { PERSONAL_SPACE } from '@flint/core/spaces';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated, { FadeIn } from 'react-native-reanimated';
import { appState, saveAppState } from '../app-state';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import {
  dropsOf,
  layoutOf,
  linesOf,
  placeAt,
  traveller,
  type Line,
} from '../workspace/lists-lines';
import { shownName } from '../workspace/names';
import { dayLabel, noteLine, onlyKind } from '../workspace/notes-view';
import type { ListsSort, ListSummary } from '../workspace/views';
import { Handle } from './EditBar';
import { Icon } from './icons';
import { Label, Mark } from './parts';
import { PlacedArea, PlacedCard, PlacedRow, useListDrag } from './listDrag';
import { Reveal, Rows, usePresence } from './presence';
import { useHold } from './reorder';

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
  const { workspace, act, now, syncView, spaces, space } = useFlint();
  const { kind, sort, selected } = props;
  const editing = selected !== null;
  const [folded, setFolded] = useState<readonly string[]>(() => appState().folded ?? []);
  const view = onlyKind(workspace.listsView(sort, space), kind, editing);
  const lines = linesOf(view, folded);
  const fold = (id: string): void => {
    const next = folded.includes(id) ? folded.filter((other) => other !== id) : [...folded, id];
    setFolded(next);
    saveAppState({ folded: next });
  };
  const sizes = SIZES[kind];
  const drag = useListDrag({
    // Only the edit mode drags, and it shows every group.
    drops: (key) => {
      const drops = dropsOf(workspace.listsView('manual', space), kind, folded, key, sizes);
      const own = orderOf(lines);
      return {
        drops,
        at: Math.max(
          0,
          drops.findIndex((drop) => orderOf(drop.lines) === own),
        ),
      };
    },
    onDrop: (key, slot) =>
      act((flint) => {
        const to = placeAt(flint.listsView('manual', space), key, slot);
        return to ? flint.placeList(key, to) : Promise.resolve(null);
      }),
  });
  // Over a place, the others lie as they will once it is dropped there.
  const shown = drag.drop?.lines ?? lines;
  const { rows: places, cards: surfaces, height } = layoutOf(shown, sizes);
  const placed = shown.flatMap((line, index) => {
    const place = places[index];
    return place ? [{ id: line.id, line, place }] : [];
  });
  const dragged = drag.key === null ? undefined : lines.find(({ id }) => id === drag.key);
  // Over a folded group it has no line of its own, and still follows the finger.
  if (dragged && drag.drop?.folded)
    placed.push({
      id: dragged.id,
      line: dragged,
      place: { id: dragged.id, top: drag.drop.top, height: sizes.row },
    });
  // Drawn in the order the lists have, also while one is dragged: only their places change, and the
  // finger keeps the row it holds.
  const order = new Map(lines.map(({ id }, index) => [id, index]));
  placed.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  // One that went elsewhere by itself (Undo, Move to the top) rises over those it passes.
  const ids = shown.map(({ id }) => id);
  const travels = useRef<{
    readonly ids: readonly string[];
    readonly key: string | null;
    readonly turn: number;
  }>({
    ids,
    key: null,
    turn: 0,
  });
  if (travels.current.ids.join('\n') !== ids.join('\n')) {
    const key = drag.key === null ? traveller(travels.current.ids, ids) : null;
    const { turn } = travels.current;
    travels.current = { ids, key, turn: key === null ? turn : turn + 1 };
  }
  const { key: travelling, turn } = travels.current;
  const rows = usePresence(placed);
  const cards = usePresence(surfaces);
  const late = rows.rows.some(({ on }) => !on);
  const into = drag.drop?.into ?? null;
  const select = (id: string): void => {
    tick();
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    props.onSelect(next);
  };

  const connected = syncView.mode !== null && syncView.phase !== 'moved';
  /** `handle`: the one it is dragged by, while it can be. */
  const row = (list: ListSummary, quick: boolean, handle?: GestureType): ReactElement => {
    const marked = selected?.has(list.id) ?? false;
    // MOB-01: what syncs carries no mark; what doesn't says so while the rest does.
    const words =
      !connected || space !== PERSONAL_SPACE || syncView.synced.includes(list.id)
        ? null
        : syncView.notices.includes(list.id)
          ? 'no longer synced'
          : syncView.lastSync === null
            ? null
            : 'on this phone';
    const name = list.quick ? shownName(list.name, now) : list.name;
    return (
      <Pressable
        accessibilityRole={editing ? 'checkbox' : 'button'}
        accessibilityLabel={
          list.mode === 'note'
            ? `${name}, ${list.locked ? 'locked ' : ''}note`
            : `${name}, ${list.open} open`
        }
        {...(editing
          ? { accessibilityState: { checked: marked } }
          : {
              accessibilityActions: [{ name: 'longpress', label: 'More' }],
              onAccessibilityAction: () => props.onMenu(list, null),
            })}
        onPress={() => (editing ? select(list.id) : props.onOpen(list))}
        // A quick note doesn't move, so it has no gestures of its own.
        {...(quick && !editing && { onLongPress: () => props.onMenu(list, null) })}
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
            name={
              list.locked ? 'lock' : list.quick ? 'file' : list.mode === 'note' ? 'note' : 'lists'
            }
            size={16}
            color={color.textHeadingSoft}
            weight={2}
          />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={1} style={styles.name}>
            {name}
          </Text>
          {kind === 'note' && !list.locked && <FirstLine list={list} />}
        </View>
        {words !== null && <Text style={styles.where}>{words}</Text>}
        {(syncView.conflicts[list.id] !== undefined || spaces.conflicts.has(list.id)) && (
          <Icon name="cloudAlert" size={18} color={color.textHighlight} />
        )}
        {kind === 'note' ? (
          <Text style={styles.count}>{dayLabel(list, sort, now)}</Text>
        ) : (
          list.open > 0 && <Text style={styles.count}>{list.open}</Text>
        )}
        {handle && <Handle drag={handle} />}
      </Pressable>
    );
  };

  return (
    <View ref={drag.areaRef} collapsable={false} style={styles.grow}>
      <Animated.ScrollView
        ref={drag.scrollRef}
        scrollEnabled={drag.key === null}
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
              <Rows items={view.quick}>{({ item }) => row(item, true)}</Rows>
            </View>
          </View>
        </Reveal>
        <View style={styles.gap}>
          <PlacedArea height={height} late={late}>
            {cards.rows.map(({ item, on, fresh }) => (
              <PlacedCard
                key={item.id}
                place={item}
                lit={into !== null && item.id === into}
                late={late}
                on={on}
                fresh={fresh}
                onGone={() => cards.gone(item.id)}
              />
            ))}
            {rows.rows.map(({ item: { id, line, place }, on, fresh }) => (
              <PlacedRow
                key={id}
                drag={drag}
                place={place}
                rise={id === travelling ? turn : 0}
                late={late}
                on={on}
                fresh={fresh}
                onGone={() => rows.gone(id)}
              >
                {(handle) =>
                  line.kind === 'list' ? (
                    <Holds onMenu={editing ? undefined : () => props.onMenu(line.list, line.group)}>
                      {row(line.list, false, editing && sort === 'manual' ? handle : undefined)}
                    </Holds>
                  ) : (
                    <Holds onMenu={editing ? undefined : () => props.onGroupMenu(line)}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${line.name}, group, ${line.count} ${kind === 'note' ? 'notes' : 'lists'}`}
                        accessibilityState={{ expanded: !line.closed }}
                        {...(!editing && {
                          accessibilityActions: [{ name: 'longpress', label: 'More' }],
                          onAccessibilityAction: () => props.onGroupMenu(line),
                        })}
                        onPress={() => fold(line.id)}
                        style={({ pressed }) => [styles.groupHead, pressed && styles.itemPressed]}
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
                    </Holds>
                  )
                }
              </PlacedRow>
            ))}
          </PlacedArea>
        </View>
        <Reveal on={lines.length === 0 && view.quick.length === 0}>
          <Text style={styles.empty}>{props.empty}</Text>
        </Reveal>
      </Animated.ScrollView>
    </View>
  );
}

/** Holding a row opens its menu (MOB-19). */
function Holds(props: {
  readonly onMenu: (() => void) | undefined;
  readonly children: ReactElement;
}): ReactElement {
  const hold = useHold(props.onMenu);
  return (
    <GestureDetector gesture={hold}>
      <View collapsable={false}>{props.children}</View>
    </GestureDetector>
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

/** Between two cards. */
const GAP = 10;
/** A row, a group's name, a card's border with the room inside it, and the gap between cards. */
const SIZES = {
  tasks: { row: 52, head: 40, edge: 5, gap: GAP },
  note: { row: 58, head: 40, edge: 5, gap: GAP },
} as const;

/** What is where, to compare: the same lists in the same groups. */
const orderOf = (lines: readonly Line[]): string =>
  lines.map((line) => `${line.kind === 'list' ? (line.group ?? '') : ''}/${line.id}`).join(' ');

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
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 40,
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
