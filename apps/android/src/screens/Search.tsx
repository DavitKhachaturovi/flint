import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import { Icon } from '../ui/icons';
import { IconButton, Label } from '../ui/parts';
import { Come, Reveal, Rows } from '../ui/presence';
import { SpaceLetter } from '../ui/SpaceLetter';
import { shownName } from '../workspace/names';
import { forgotten, recentPlaces, searched } from '../workspace/recent-places';
import type { Found, Part } from '../workspace/search';
import { INBOX } from '../workspace/workspace';

/** MOB-11: names, tasks and note texts, the words that match shown bright. */
export function Search(props: {
  readonly onBack: () => void;
  /** A list or a note; a match in a note's text opens it at that line (`found.line`). */
  readonly onList: (found: Pick<Found, 'listId' | 'mode' | 'line'>) => void;
  readonly onTask: (key: string) => void;
}): ReactElement {
  const { workspace, now } = useFlint();
  const [query, setQuery] = useState('');
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const found = useMemo(() => {
    // Looked again when a list changed (`now`).
    return workspace.search(query, now);
  }, [workspace, query, now]);
  const [searches, setSearches] = useState<readonly string[]>(() => appState().searches ?? []);
  const keep = (next: readonly string[]): void => {
    setSearches(next);
    saveAppState({ searches: next });
  };
  /** Before anything is typed, as the PC's Ctrl+K: where one was last. */
  const [places] = useState(() =>
    recentPlaces(
      appState().places ?? [],
      workspace.summaries().map((list) => ({ ...list, name: shownName(list.name, now) })),
      (key) => workspace.task(key, now),
    ),
  );
  const empty = query.trim() === '';
  // Once it has slid in: the keyboard over a moving screen stutters.
  useEffect(() => {
    const timer = setTimeout(() => field.current?.focus(), duration.page);
    return () => clearTimeout(timer);
  }, []);

  const groups = [
    { label: 'Lists and notes', items: found.lists, icon: 'lists' as const },
    { label: 'Tasks', items: found.tasks, icon: 'task' as const },
    { label: 'In notes', items: found.notes, icon: 'note' as const },
  ].filter(({ items }) => items.length > 0);

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        <View style={styles.box}>
          <TextInput
            ref={field}
            accessibilityLabel="Search lists, notes and tasks"
            placeholder="Search"
            placeholderTextColor={color.textFaint}
            cursorColor={color.accent}
            selectionColor={color.accent}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            value={query}
            onChangeText={setQuery}
            style={styles.field}
          />
          {query !== '' && (
            <IconButton
              icon="close"
              label="Clear"
              size={16}
              onPress={() => {
                setQuery('');
                field.current?.focus();
              }}
            />
          )}
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.content}
      >
        {empty && (
          <Come key="before" on fresh way="swap">
            <Reveal on={searches.length > 0}>
              <View>
                <View style={styles.label}>
                  <Label>Recent searches</Label>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear recent searches"
                    hitSlop={14}
                    onPress={() => keep([])}
                  >
                    <Text style={styles.clear}>Clear</Text>
                  </Pressable>
                </View>
                <View style={styles.card}>
                  <Rows items={searches.map((words) => ({ id: words }))}>
                    {({ item: { id: words } }, index) => (
                      <View style={[styles.again, index > 0 && styles.line]}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Search for ${words}`}
                          onPress={() => setQuery(words)}
                          style={({ pressed }) => [
                            styles.row,
                            styles.grow,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Icon name="clock" size={17} color={color.textMuted} />
                          <Text numberOfLines={1} style={[styles.title, styles.grow]}>
                            {words}
                          </Text>
                        </Pressable>
                        <IconButton
                          icon="close"
                          size={14}
                          tint={color.textMuted}
                          label={`Forget ${words}`}
                          onPress={() => keep(forgotten(searches, words))}
                        />
                      </View>
                    )}
                  </Rows>
                </View>
              </View>
            </Reveal>
            {places.length > 0 && (
              <View>
                <View style={styles.label}>
                  <Label>Recent</Label>
                </View>
                <View style={styles.card}>
                  {places.map(({ id, kind, name, detail, space }, index) => (
                    <Pressable
                      key={`${kind}:${id}`}
                      accessibilityRole="button"
                      onPress={() =>
                        kind === 'task'
                          ? props.onTask(id)
                          : props.onList({ listId: id, mode: kind, line: null })
                      }
                      style={({ pressed }) => [
                        styles.row,
                        index > 0 && styles.line,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Icon
                        name={
                          id === INBOX
                            ? 'inbox'
                            : kind === 'tasks'
                              ? 'lists'
                              : kind === 'note'
                                ? 'note'
                                : 'task'
                        }
                        size={17}
                        color={color.textMuted}
                      />
                      <View style={styles.words}>
                        <Text numberOfLines={1} style={[styles.title, styles.place]}>
                          {name}
                        </Text>
                        {detail !== null && <Text style={styles.detail}>{detail}</Text>}
                      </View>
                      {space !== undefined && <SpaceLetter name={space} />}
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
          </Come>
        )}
        {/* Together: each group's place changes with every letter. */}
        {!empty && (
          <Come key="found" on fresh way="swap">
            {groups.map(({ label, items, icon }) => (
              <View key={label}>
                <View style={styles.label}>
                  <Label>{label}</Label>
                </View>
                <View style={styles.card}>
                  {items.map((item, index) => (
                    <Pressable
                      key={`${item.listId}:${item.id}`}
                      accessibilityRole="button"
                      onPress={() => {
                        keep(searched(searches, query));
                        if (icon === 'task') props.onTask(item.id);
                        else props.onList(item);
                      }}
                      style={({ pressed }) => [
                        styles.row,
                        index > 0 && styles.line,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Icon
                        name={icon === 'lists' && item.mode === 'note' ? 'note' : icon}
                        size={17}
                        color={color.textMuted}
                      />
                      <View style={styles.words}>
                        <Text numberOfLines={2} style={[styles.title, item.done && styles.done]}>
                          <Marked parts={item.title} />
                        </Text>
                        {item.detail.length > 0 && (
                          <Text numberOfLines={2} style={styles.detail}>
                            <Marked parts={item.detail} />
                          </Text>
                        )}
                      </View>
                      {item.space !== undefined && <SpaceLetter name={item.space} />}
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
            {query.trim() !== '' && groups.length === 0 && (
              <Text style={styles.none}>Nothing has all of these words.</Text>
            )}
            {found.more && <Text style={styles.none}>More were found: add a word.</Text>}
          </Come>
        )}
      </ScrollView>
    </View>
  );
}

function Marked(props: { readonly parts: readonly Part[] }): ReactElement {
  return (
    <>
      {props.parts.map(({ text, hit }, index) => (
        <Text key={index} style={hit && styles.hit}>
          {text}
        </Text>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 4,
    paddingRight: 16,
    paddingTop: 10,
  },
  box: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 48,
    paddingLeft: 16,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  field: { flex: 1, padding: 0, fontFamily: font.regular, fontSize: 16, color: color.textPrimary },
  content: { paddingBottom: 40 },
  label: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 8,
  },
  clear: { fontFamily: font.regular, fontSize: 13, color: color.textSecondary },
  grow: { flex: 1 },
  again: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  place: { color: color.textBody },
  card: {
    marginHorizontal: 16,
    overflow: 'hidden',
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  row: {
    flexDirection: 'row',
    gap: 14,
    minHeight: 52,
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  line: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  pressed: { backgroundColor: color.groundHover },
  words: { flex: 1 },
  title: { fontFamily: font.regular, fontSize: 16, lineHeight: 22, color: color.textSecondary },
  done: { textDecorationLine: 'line-through', color: color.textFaint },
  detail: {
    marginTop: 2,
    fontFamily: font.regular,
    fontSize: 13.5,
    lineHeight: 19,
    color: color.textMuted,
  },
  hit: { fontFamily: font.semibold, color: color.textHighlight },
  none: {
    paddingHorizontal: 20,
    paddingTop: 24,
    fontFamily: font.regular,
    fontSize: 14.5,
    color: color.textMuted,
  },
});
