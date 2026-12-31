import { PERSONAL_SPACE } from '@flint/core/spaces';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { appState, saveAppState } from '../app-state';
import { tick, useFlint } from '../flint';
import { color, font, radius } from '../theme';
import { EditButton } from '../ui/EditBar';
import { ListLines, type GroupSummary } from '../ui/ListLines';
import { NoteCard } from '../ui/NoteCard';
import { PageTop } from '../ui/PageTop';
import { ChoiceRow } from '../ui/ChoiceRow';
import { IconButton } from '../ui/parts';
import { Come } from '../ui/presence';
import { linkFolder, SpaceFolder } from '../ui/space-folder';
import { shownName } from '../workspace/names';
import {
  cardRows,
  dayLabel,
  idsOf,
  noteGroups,
  onlyKind,
  type CardNote,
  type CardRow,
  type NotesFilter,
} from '../workspace/notes-view';
import type { ListsSort, ListsView, ListSummary } from '../workspace/views';
import { SpaceLine, useSpaceName } from './Spaces';
import { SyncButton } from './Sync';

/** Room for the + button under the last row. */
const FOOT = 100;

/** MOB-18, mockup 21: the notes and quick notes, as cards by month or as the sidebar's rows. */
export function Notes(props: {
  readonly sort: ListsSort;
  readonly onSort: (cards: boolean) => void;
  readonly onSearch: () => void;
  readonly onSync: () => void;
  /** The switcher (SPACE-11). */
  readonly onSpaces: () => void;
  /** The space shown ended: what happens to it (SPACE-08). */
  readonly notice: ReactNode;
  readonly onSpace: (id: string) => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
  /** The notes marked in the edit mode (MOB-19); null while not editing. */
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (ids: ReadonlySet<string> | null) => void;
}): ReactElement {
  const { workspace, now, space } = useFlint();
  const name = useSpaceName();
  const { sort, selected, onSelect } = props;
  const [filter, setFilter] = useState<NotesFilter>('all');
  const [cards, setCards] = useState(() => appState().notesView !== 'compact');
  const view = workspace.listsView('manual', space);
  const ids = idsOf(onlyKind(view, 'note'));
  /** All that can be seen: a filter leaves the others out. */
  const all = (): string[] =>
    cards
      ? cardRows(view, shownFilter(view, filter), sort, now).flatMap((row) =>
          row.kind === 'pair' ? row.notes.map(({ list }) => list.id) : [],
        )
      : ids;
  return (
    <View style={styles.screen}>
      <PageTop
        title="Notes"
        space={{ name, onPress: props.onSpaces }}
        under={
          <>
            <SpaceLine onPress={props.onSpace} />
            {props.notice}
          </>
        }
        onSearch={props.onSearch}
        editing={
          selected && {
            count: selected.size,
            onEnd: () => onSelect(null),
            onAll: () => onSelect(new Set(all())),
          }
        }
      >
        {name === null && <SyncButton onPress={props.onSync} />}
        <IconButton
          icon={cards ? 'viewRows' : 'viewCards'}
          label={cards ? 'Show as a list' : 'Show as cards'}
          onPress={() => {
            setCards(!cards);
            saveAppState({ notesView: cards ? 'compact' : 'cards' });
          }}
        />
        <IconButton
          icon="sort"
          label="Sort notes"
          on={sort !== 'manual'}
          onPress={() => props.onSort(cards)}
        />
        {ids.length > 0 && <EditButton onPress={() => onSelect(new Set())} />}
      </PageTop>
      <Come
        key={`${cards ? 'cards' : 'compact'} ${space}`}
        on
        fresh
        way="swap"
        style={styles.screen}
      >
        {cards ? (
          <Cards {...props} filter={filter} onFilter={setFilter} />
        ) : (
          <ListLines
            kind="note"
            sort={sort}
            onOpen={props.onOpen}
            onMenu={props.onMenu}
            onGroupMenu={props.onGroupMenu}
            selected={selected}
            onSelect={onSelect}
            empty={EMPTY}
          />
        )}
      </Come>
    </View>
  );
}

const EMPTY = 'No notes yet. Tap + to write one.';

/** A group that is gone, or has no notes any more, filters nothing. */
const shownFilter = (view: ListsView, filter: NotesFilter): NotesFilter =>
  typeof filter === 'object' && !noteGroups(view).some(({ id }) => id === filter.group)
    ? 'all'
    : filter === 'quick' && view.quick.length === 0
      ? 'all'
      : filter;

function Cards(props: {
  readonly sort: ListsSort;
  readonly filter: NotesFilter;
  readonly onFilter: (filter: NotesFilter) => void;
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (ids: ReadonlySet<string>) => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
}): ReactElement {
  const { workspace, now, syncView, spaces, space } = useFlint();
  const { sort, selected } = props;
  const view = workspace.listsView('manual', space);
  const groups = noteGroups(view);
  const chosen = shownFilter(view, props.filter);
  const rows = cardRows(view, chosen, sort, now);
  const choices: readonly (readonly [string, string, NotesFilter])[] = [
    ['all', 'All', 'all'],
    ...(view.quick.length > 0 ? ([['quick', 'Quick notes', 'quick']] as const) : []),
    ...groups.map(({ id, name }) => [`group:${id}`, name, { group: id }] as const),
  ];
  const on = typeof chosen === 'object' ? `group:${chosen.group}` : chosen;
  const connected =
    syncView.mode !== null && syncView.phase !== 'moved' && syncView.lastSync !== null;
  const whereOf = (id: string): string | null =>
    !connected || space !== PERSONAL_SPACE || syncView.synced.includes(id)
      ? null
      : syncView.notices.includes(id)
        ? 'no longer synced'
        : 'on this phone';
  return (
    <FlatList<CardRow>
      data={rows}
      extraData={selected}
      keyExtractor={({ id }) => id}
      initialNumToRender={5}
      windowSize={7}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.cards}
      ListHeaderComponent={
        choices.length > 1 ? (
          <ChoiceRow bleed={0} ground={color.groundWindow}>
            {choices.map(([key, name, next]) => (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected: key === on }}
                hitSlop={6}
                onPress={() => props.onFilter(next)}
                style={({ pressed }) => [
                  styles.choice,
                  key === on && styles.choiceOn,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.choiceText, key === on && styles.choiceTextOn]}>{name}</Text>
              </Pressable>
            ))}
          </ChoiceRow>
        ) : undefined
      }
      ListEmptyComponent={<Text style={styles.empty}>{EMPTY}</Text>}
      renderItem={({ item }) =>
        item.kind === 'month' ? (
          <Text accessibilityRole="header" style={styles.month}>
            {item.name}
          </Text>
        ) : (
          <Come on fresh way="swap" style={styles.pair}>
            {item.notes.map((note) => (
              <Card
                key={note.list.id}
                note={note}
                day={dayLabel(note.list, sort, now)}
                where={whereOf(note.list.id)}
                conflict={
                  syncView.conflicts[note.list.id] !== undefined ||
                  spaces.conflicts.has(note.list.id)
                }
                selected={selected?.has(note.list.id)}
                onOpen={
                  selected
                    ? ({ id }) => {
                        tick();
                        const next = new Set(selected);
                        if (!next.delete(id)) next.add(id);
                        props.onSelect(next);
                      }
                    : props.onOpen
                }
                onMenu={props.onMenu}
              />
            ))}
            {item.notes.length === 1 && <View style={styles.screen} />}
          </Come>
        )
      }
    />
  );
}

/** A note's card; its text is read again only when the note changed. */
function Card(props: {
  readonly note: CardNote;
  readonly day: string;
  readonly where: string | null;
  readonly conflict: boolean;
  readonly selected: boolean | undefined;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
}): ReactElement {
  const { workspace, now } = useFlint();
  const { list, group } = props.note;
  const { id, edited, locked = false } = list;
  const folder = linkFolder(workspace.folderOf(id));
  const text = useMemo(() => {
    void [edited, locked];
    return workspace.noteStart(id).text;
  }, [workspace, id, edited, locked]);
  return (
    <SpaceFolder.Provider value={folder}>
      <NoteCard
        locked={locked}
        name={list.quick ? shownName(list.name, now) : list.name}
        day={props.day}
        where={props.where}
        conflict={props.conflict}
        text={text}
        selected={props.selected}
        onPress={() => props.onOpen(list)}
        onHold={() => props.onMenu(list, group)}
      />
    </SpaceFolder.Provider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pressed: { opacity: 0.6 },
  cards: { paddingBottom: FOOT },
  choice: {
    height: 36,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: color.edgeFloat,
  },
  choiceOn: { backgroundColor: color.strongBg, borderColor: color.strongBg },
  choiceText: { fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  choiceTextOn: { fontFamily: font.medium, color: color.strongFg },
  month: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 10,
    fontFamily: font.semibold,
    fontSize: 15,
    color: color.textHeadingSoft,
  },
  pair: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingBottom: 18 },
  empty: {
    paddingHorizontal: 20,
    paddingTop: 8,
    fontFamily: font.regular,
    fontSize: 14.5,
    color: color.textMuted,
  },
});
