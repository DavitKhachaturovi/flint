import { useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import { ListLines, type GroupSummary } from '../ui/ListLines';
import { NoteCard } from '../ui/NoteCard';
import { PageTop } from '../ui/PageTop';
import { IconButton } from '../ui/parts';
import { shownName } from '../workspace/names';
import {
  cardRows,
  dayLabel,
  noteGroups,
  type CardNote,
  type CardRow,
  type NotesFilter,
} from '../workspace/notes-view';
import type { ListsSort, ListSummary } from '../workspace/views';
import { SyncButton } from './Sync';

/** Room for the + button under the last row. */
const FOOT = 100;

/** MOB-18, mockup 21: the notes and quick notes, as cards by month or as the sidebar's rows. */
export function Notes(props: {
  readonly sort: ListsSort;
  readonly onSort: (cards: boolean) => void;
  readonly onSearch: () => void;
  readonly onSync: () => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
}): ReactElement {
  const { sort } = props;
  const [cards, setCards] = useState(() => appState().notesView !== 'compact');
  return (
    <View style={styles.screen}>
      <PageTop title="Notes" onSearch={props.onSearch}>
        <SyncButton onPress={props.onSync} />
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
      </PageTop>
      <Animated.View
        key={cards ? 'cards' : 'compact'}
        entering={FadeIn.duration(duration.state)}
        style={styles.screen}
      >
        {cards ? (
          <Cards {...props} />
        ) : (
          <ListLines
            kind="note"
            sort={sort}
            onOpen={props.onOpen}
            onMenu={props.onMenu}
            onGroupMenu={props.onGroupMenu}
            empty={EMPTY}
            foot={FOOT}
          />
        )}
      </Animated.View>
    </View>
  );
}

const EMPTY = 'No notes yet. Tap + to write one.';

function Cards(props: {
  readonly sort: ListsSort;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
}): ReactElement {
  const { workspace, now, syncView } = useFlint();
  const { sort } = props;
  const [filter, setFilter] = useState<NotesFilter>('all');
  const view = workspace.listsView();
  const groups = noteGroups(view);
  // A group that is gone, or has no notes any more, filters nothing.
  const chosen: NotesFilter =
    typeof filter === 'object' && !groups.some(({ id }) => id === filter.group)
      ? 'all'
      : filter === 'quick' && view.quick.length === 0
        ? 'all'
        : filter;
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
    !connected || syncView.synced.includes(id)
      ? null
      : syncView.notices.includes(id)
        ? 'no longer synced'
        : 'on this phone';
  return (
    <FlatList<CardRow>
      data={rows}
      keyExtractor={({ id }) => id}
      initialNumToRender={5}
      windowSize={7}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.cards}
      ListHeaderComponent={
        choices.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filter}
          >
            {choices.map(([key, name, next]) => (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected: key === on }}
                hitSlop={6}
                onPress={() => setFilter(next)}
                style={({ pressed }) => [
                  styles.choice,
                  key === on && styles.choiceOn,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.choiceText, key === on && styles.choiceTextOn]}>{name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : undefined
      }
      ListEmptyComponent={<Text style={styles.empty}>{EMPTY}</Text>}
      renderItem={({ item }) =>
        item.kind === 'month' ? (
          <Text accessibilityRole="header" style={styles.month}>
            {item.name}
          </Text>
        ) : (
          <Animated.View entering={FadeIn.duration(duration.base)} style={styles.pair}>
            {item.notes.map((note) => (
              <Card
                key={note.list.id}
                note={note}
                day={dayLabel(note.list, sort, now)}
                where={whereOf(note.list.id)}
                conflict={syncView.conflicts[note.list.id] !== undefined}
                onOpen={props.onOpen}
                onMenu={props.onMenu}
              />
            ))}
            {item.notes.length === 1 && <View style={styles.screen} />}
          </Animated.View>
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
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
}): ReactElement {
  const { workspace, now } = useFlint();
  const { list, group } = props.note;
  const { id, edited } = list;
  const text = useMemo(() => {
    void edited;
    return workspace.noteStart(id).text;
  }, [workspace, id, edited]);
  return (
    <NoteCard
      name={list.quick ? shownName(list.name, now) : list.name}
      day={props.day}
      where={props.where}
      conflict={props.conflict}
      text={text}
      onPress={() => props.onOpen(list)}
      onHold={() => props.onMenu(list, group)}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pressed: { opacity: 0.6 },
  cards: { paddingBottom: FOOT },
  filter: { gap: 8, paddingHorizontal: 16 },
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
