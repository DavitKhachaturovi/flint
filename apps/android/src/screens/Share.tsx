import { useState, type ReactElement } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import icon from '../../assets/icon.png';
import { flintSystem, type Launch } from '../../modules/flint-system';
import { appState, saveAppState } from '../app-state';
import { attachmentBase } from '../attachments';
import { useFlint } from '../flint';
import { color, font, radius, shadow } from '../theme';
import { Icon } from '../ui/icons';
import { Chip, PriorityMark } from '../ui/parts';
import { Reveal } from '../ui/presence';
import { Sheet } from '../ui/Sheet';
import { shownName } from '../workspace/names';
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
  // (NOTE-11: nothing is written into a note you can't see.)
  const notes = infos.filter(({ id, mode }) => mode === 'note' && !workspace.isLocked(id));
  const [noteId, setNoteId] = useState(
    () => notes.find(({ id }) => id === appState().lastSharedNote)?.id ?? notes[0]?.id ?? '',
  );
  const parsed = workspace.parse(title, now);
  const target = shownName(
    infos.find(({ id }) => id === (asNote ? noteId : listId))?.name ?? '',
    now,
  );
  const link = LINK.exec(start.notes)?.[0];
  const onlyLink = link !== undefined && start.notes === link;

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
            label: shownName(name, now),
            icon: asNote ? 'note' : id === INBOX ? 'inbox' : 'lists',
            on: id === (asNote ? noteId : listId),
            onPress: () => (asNote ? setNoteId : setListId)(id),
          }))}
      />
    );
  return (
    <Sheet label="Save to Flint" onClose={onClose} foot={26}>
      <View style={styles.page}>
        <View style={styles.head}>
          <Image accessibilityIgnoresInvertColors source={icon} style={styles.icon} />
          <Text style={styles.headText}>Save to Flint</Text>
        </View>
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
                hitSlop={{ top: 6, bottom: 6 }}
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
            onChangeText={setTitle}
            style={styles.title}
            value={title}
          />
          <Reveal
            on={!asNote && (parsed.priority !== null || parsed.reminderLabel !== null)}
            gap={12}
          >
            <View style={styles.chips}>
              {parsed.priority && (
                <Chip
                  text={parsed.priority[0]?.toUpperCase() + parsed.priority.slice(1)}
                  mark={<PriorityMark priority={parsed.priority} />}
                />
              )}
              {parsed.reminderLabel !== null && (
                <Chip
                  text={parsed.reminderLabel}
                  mark={<Icon name="bell" size={12} color={color.textIcon} weight={2} />}
                />
              )}
            </View>
          </Reveal>
          {start.notes !== '' && (
            <View style={styles.well}>
              <Icon name={link ? 'link' : 'text'} size={18} color={color.textSecondary} />
              {onlyLink ? (
                <View style={styles.grow}>
                  {shared.subject.trim() !== '' && (
                    <Text numberOfLines={1} style={styles.linkTitle}>
                      {shared.subject.trim()}
                    </Text>
                  )}
                  <Text numberOfLines={1} style={styles.address}>
                    {start.notes.replace(/^https?:\/\//, '')}
                  </Text>
                </View>
              ) : (
                <Text numberOfLines={3} style={styles.wellText}>
                  {start.notes}
                </Text>
              )}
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
            <Text style={styles.small}>
              {onlyLink
                ? 'The link goes into the task’s notes.'
                : 'This goes into the task’s notes.'}
            </Text>
          )}
        </View>
        <View style={styles.foot}>
          <Text style={styles.to}>to</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`To ${target}`}
            hitSlop={4}
            onPress={() => setChoosing(true)}
            style={({ pressed }) => [styles.target, pressed && styles.pressed]}
          >
            <Text numberOfLines={1} style={styles.targetText}>
              {target}
            </Text>
            <Icon name="down" size={12} color={color.textPrimary} weight={2.4} />
          </Pressable>
          <View style={styles.grow} />
          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={() => void save()}
            style={({ pressed }) => [styles.save, (pressed || saving) && styles.pressed]}
          >
            <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save'}</Text>
          </Pressable>
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  page: { marginHorizontal: 2, marginTop: 2, gap: 16 },
  pressed: { opacity: 0.6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: {
    width: 32,
    height: 32,
    borderRadius: radius.tile,
    borderWidth: 1,
    borderColor: color.edgeFloat,
  },
  headText: { fontFamily: font.semibold, fontSize: 18, color: color.textHighlight },
  choice: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
  },
  option: {
    flex: 1,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.button,
  },
  optionOn: { backgroundColor: color.strongBg },
  optionText: { fontFamily: font.regular, fontSize: 14.5, color: color.textSecondary },
  optionTextOn: { fontFamily: font.medium, color: color.strongFg },
  off: { color: color.textFaint },
  card: {
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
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
    paddingVertical: 9,
    paddingHorizontal: 11,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
  },
  wellText: { flex: 1, fontFamily: font.regular, fontSize: 13.5, color: color.textSecondary },
  linkTitle: { fontFamily: font.regular, fontSize: 14, lineHeight: 18, color: color.textBody },
  address: { fontFamily: font.mono, fontSize: 12, lineHeight: 16, color: color.textMuted },
  small: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  to: { fontFamily: font.regular, fontSize: 14.5, color: color.textSecondary },
  target: {
    height: 40,
    maxWidth: 200,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 13,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  targetText: {
    flexShrink: 1,
    fontFamily: font.regular,
    fontSize: 14.5,
    color: color.textPrimary,
  },
  save: {
    height: 48,
    justifyContent: 'center',
    paddingHorizontal: 24,
    borderRadius: radius.bar,
    backgroundColor: color.strongBg,
    boxShadow: shadow.primary,
  },
  saveText: { fontFamily: font.semibold, fontSize: 15.5, color: color.strongFg },
  grow: { flex: 1 },
});
