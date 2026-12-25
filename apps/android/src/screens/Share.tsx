import { useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { flintSystem, type Launch } from '../../modules/flint-system';
import { appState, saveAppState } from '../app-state';
import { attachmentBase } from '../attachments';
import { useFlint } from '../flint';
import { color, font, radius } from '../theme';
import { Icon } from '../ui/icons';
import { Button, Chip, PriorityMark } from '../ui/parts';
import { Sheet } from '../ui/Sheet';
import { LINK, readShare } from '../workspace/share';
import { INBOX } from '../workspace/workspace';
import { ChoiceSheet } from './Sheets';

type Shared = Extract<Launch, { kind: 'share' }>;
/** MOB-03: Save to Flint: a new task, or the end of a note; then back to the app it came from. */
export function Share(props: {
  readonly shared: Shared;
  readonly onClose: () => void;
}): ReactElement {
  const { shared, onClose } = props;
  const { workspace, now, act, say } = useFlint();
  const [start] = useState(() => readShare(shared));
  const [asNote, setAsNote] = useState(false);
  const [title, setTitle] = useState(start.title);
  const [listId, setListId] = useState(INBOX);
  const [choosing, setChoosing] = useState(false);
  const [saving, setSaving] = useState(false);
  const infos = workspace.listInfos();
  const notes = infos.filter(({ mode }) => mode === 'note');
  const [noteId, setNoteId] = useState(
    () => notes.find(({ id }) => id === appState().lastSharedNote)?.id ?? notes[0]?.id ?? '',
  );
  const parsed = workspace.parse(title, now);
  const target = infos.find(({ id }) => id === (asNote ? noteId : listId))?.name;
  const link = LINK.exec(start.notes)?.[0];

  const save = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      const files = (
        await flintSystem.importShared(
          shared.files.map(({ uri }) => uri),
          attachmentBase(),
        )
      ).map(({ path }) => path);
      const done = await act((flint, at) =>
        asNote
          ? flint.appendToNote(
              noteId,
              [title.trim(), start.notes, ...files.map((path) => `![](${path})`)]
                .filter((part) => part !== '')
                .join('\n\n'),
              at,
            )
          : flint.capture(title, listId, at, files, start.notes),
      );
      if (!done) {
        setSaving(false);
        return;
      }
      if (asNote) saveAppState({ lastSharedNote: noteId });
      onClose();
      flintSystem.leave();
    } catch {
      setSaving(false);
      say('That couldn’t be saved. Nothing was changed.');
    }
  };

  if (choosing)
    return (
      <ChoiceSheet
        title={asNote ? 'Add to' : 'Save in'}
        onClose={() => setChoosing(false)}
        choices={infos
          .filter(({ mode }) => mode === (asNote ? 'note' : 'tasks'))
          .map(({ id, name }) => ({
            label: name,
            icon: asNote ? 'note' : id === INBOX ? 'inbox' : 'lists',
            on: id === (asNote ? noteId : listId),
            onPress: () => (asNote ? setNoteId : setListId)(id),
          }))}
      />
    );
  return (
    <Sheet label="Save to Flint" onClose={onClose}>
      <Text style={styles.head}>Save to Flint</Text>
      <View style={styles.choice} accessibilityRole="radiogroup">
        {['New task', 'Add to a note'].map((label, index) => {
          const on = asNote === (index === 1);
          const off = index === 1 && notes.length === 0;
          return (
            <Pressable
              key={label}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: off }}
              disabled={off}
              onPress={() => setAsNote(index === 1)}
              style={[styles.option, on && styles.optionOn]}
            >
              <Text style={[styles.optionText, on && styles.optionTextOn, off && styles.off]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.card}>
        <TextInput
          accessibilityLabel={asNote ? 'Text' : 'Title'}
          multiline
          placeholder={asNote ? 'Add a line, if you like' : 'What is it about?'}
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          value={title}
          onChangeText={setTitle}
          style={styles.title}
        />
        {!asNote && (parsed.priority || parsed.reminderLabel !== null) && (
          <View style={styles.chips}>
            {parsed.priority && (
              <Chip text={parsed.priority} mark={<PriorityMark priority={parsed.priority} />} />
            )}
            {parsed.reminderLabel !== null && <Chip text={parsed.reminderLabel} />}
          </View>
        )}
        {start.notes !== '' && (
          <View style={styles.well}>
            <Icon name={link ? 'link' : 'text'} size={18} color={color.textSecondary} />
            <Text numberOfLines={3} style={styles.wellText}>
              {link && start.notes === link ? link.replace(/^https?:\/\//, '') : start.notes}
            </Text>
          </View>
        )}
        {shared.files.map(({ uri, name }) => (
          <View key={uri} style={styles.well}>
            <Icon name="file" size={18} color={color.textSecondary} />
            <Text numberOfLines={1} style={styles.wellText}>
              {name || 'A file'}
            </Text>
          </View>
        ))}
        {!asNote && (start.notes !== '' || shared.files.length > 0) && (
          <Text style={styles.small}>This goes into the task’s notes.</Text>
        )}
      </View>
      <View style={styles.foot}>
        <Text style={styles.to}>to</Text>
        <Chip large text={target ?? ''} onPress={() => setChoosing(true)} />
        <View style={styles.grow} />
        <Button label={saving ? 'Saving…' : 'Save'} primary onPress={() => void save()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  head: { fontFamily: font.semibold, fontSize: 18, color: color.textHighlight },
  choice: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: radius.bar,
    backgroundColor: color.groundWell,
  },
  option: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
  },
  optionOn: { backgroundColor: color.groundAction },
  optionText: { fontFamily: font.regular, fontSize: 15, color: color.textSecondary },
  optionTextOn: { fontFamily: font.medium, color: color.textHighlight },
  off: { color: color.textFaint },
  card: {
    gap: 12,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  title: {
    maxHeight: 130,
    padding: 0,
    textAlignVertical: 'top',
    fontFamily: font.regular,
    fontSize: 17,
    lineHeight: 24.6,
    color: color.textHighlight,
  },
  chips: { flexDirection: 'row', gap: 8 },
  well: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
  },
  wellText: { flex: 1, fontFamily: font.regular, fontSize: 13.5, color: color.textSecondary },
  small: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  to: { fontFamily: font.regular, fontSize: 14.5, color: color.textSecondary },
  grow: { flex: 1 },
});
