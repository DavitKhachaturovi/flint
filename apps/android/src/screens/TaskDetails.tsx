import { useRef, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { tick, useFlint } from '../flint';
import { color, duration, font, shadow } from '../theme';
import { Icon } from '../ui/icons';
import { Check, Chip, IconButton, Label, PriorityMark } from '../ui/parts';
import { NotesPreview } from '../ui/NotesPreview';
import type { TaskRow } from '../workspace/views';

export type Picker = 'priority' | 'move' | 'reminder' | 'menu';

/** MOB-06: the notes are the main part; the title and chips above them, subtasks below. */
export function TaskDetails(props: {
  readonly taskKey: string;
  readonly onBack: () => void;
  readonly onNotes: () => void;
  readonly onPick: (picker: Picker, task: TaskRow) => void;
  readonly onOpenFile: (link: string) => void;
}): ReactElement {
  const { workspace, now, act } = useFlint();
  const task = workspace.task(props.taskKey, now);
  /** The title being edited, as written in the file (LIST-02): what it was, and what it is now. */
  const [editing, setEditing] = useState<{ readonly from: string; readonly text: string } | null>(
    null,
  );
  const edit = useRef(0);
  const [subtask, setSubtask] = useState('');

  if (!task)
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        </View>
        <Text style={styles.gone}>This task isn’t here any more.</Text>
      </View>
    );

  const { key, priority, reminder, subtasks } = task;
  const toggle = (row: TaskRow): void => {
    tick();
    void act((flint, at) => flint.setDone(row.key, !row.done, at));
  };
  const rename = (): void => {
    if (!editing) return;
    if (editing.text.trim() === editing.from) {
      setEditing(null);
      return;
    }
    // The new text stays until it is saved, or the old title would flash.
    const turn = edit.current;
    void act((flint, at) => flint.editTitle(key, editing.text, at)).then(() => {
      if (edit.current === turn) setEditing(null);
    });
  };
  const add = (): void => {
    if (subtask.trim() === '') return;
    void act((flint, at) => flint.addSubtask(key, subtask, at)).then((done) => {
      if (done) setSubtask('');
    });
  };
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        <View style={styles.grow} />
        <IconButton
          icon="pin"
          label={task.pinned ? 'Unpin from Today' : 'Pin to Today'}
          size={20}
          on={task.pinned}
          onPress={() => void act((flint, at) => flint.setPinned(key, !task.pinned, at))}
        />
        <IconButton icon="more" label="More" onPress={() => props.onPick('menu', task)} />
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.head}>
          <View style={styles.headCheck}>
            <Check on={task.done} size={26} label={task.title} onPress={() => toggle(task)} />
          </View>
          <TextInput
            accessibilityLabel="Title"
            // Without its markdown to read, with it to edit: links and formatting stay.
            value={editing?.text ?? task.title}
            onFocus={() => {
              edit.current += 1;
              setEditing({ from: task.source, text: task.source });
            }}
            onChangeText={(text) => setEditing((now) => now && { ...now, text })}
            // The keyboard's Done leaves the field too.
            onBlur={rename}
            multiline
            submitBehavior="blurAndSubmit"
            returnKeyType="done"
            cursorColor={color.accent}
            selectionColor={color.accent}
            style={[styles.title, task.done && styles.titleDone]}
          />
        </View>
        <View style={styles.chips}>
          <Chip
            large
            empty={!priority}
            label={`Priority: ${priority ?? 'none'}`}
            text={priority ? priority[0]?.toUpperCase() + priority.slice(1) : 'Priority'}
            {...(priority && { mark: <PriorityMark priority={priority} /> })}
            onPress={() => props.onPick('priority', task)}
          />
          <Chip
            large
            label={`List: ${task.listName}`}
            text={`# ${task.listName}`}
            onPress={() => props.onPick('move', task)}
          />
          <Chip
            large
            empty={!reminder || reminder.state === 'off'}
            label={`Reminder: ${reminder?.label ?? 'none'}`}
            text={reminder?.label ?? 'Reminder'}
            mark={
              <Icon
                name="bell"
                size={14}
                color={reminder ? color.textPrimary : color.textSecondary}
                weight={2}
              />
            }
            onPress={() => props.onPick('reminder', task)}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Notes, tap to edit"
          onPress={props.onNotes}
          style={({ pressed }) => [styles.notes, pressed && styles.pressed]}
        >
          {task.body.trim() === '' ? (
            <Text style={styles.none}>No notes yet.</Text>
          ) : (
            <NotesPreview text={task.body} onOpenFile={props.onOpenFile} />
          )}
          <View style={styles.edit}>
            <Icon name="pencil" size={13} color={color.textMuted} weight={2} />
            <Text style={styles.editText}>Tap to edit</Text>
          </View>
        </Pressable>
        {!task.isSubtask && (
          <View style={styles.subtasks}>
            <View style={styles.subtasksLabel}>
              <Label>
                {subtasks.length === 0
                  ? 'Subtasks'
                  : `Subtasks · ${subtasks.filter(({ done }) => done).length} of ${subtasks.length}`}
              </Label>
            </View>
            <View style={styles.subtasksCard}>
              {subtasks.map((each, index) => (
                <Animated.View
                  key={each.key}
                  entering={FadeIn.duration(duration.state)}
                  exiting={FadeOut.duration(duration.fast)}
                  layout={LinearTransition.duration(duration.state)}
                  style={[styles.subtask, index > 0 && styles.subtaskLine]}
                >
                  <Check on={each.done} size={22} label={each.title} onPress={() => toggle(each)} />
                  <Text style={[styles.subtaskText, each.done && styles.subtaskDone]}>
                    {each.title}
                  </Text>
                </Animated.View>
              ))}
              <View style={[styles.subtask, subtasks.length > 0 && styles.subtaskLine]}>
                <Icon name="plus" size={22} color={color.textMuted} weight={1.8} />
                <TextInput
                  accessibilityLabel="Add a subtask"
                  placeholder="Add a subtask"
                  placeholderTextColor={color.textFaint}
                  cursorColor={color.accent}
                  selectionColor={color.accent}
                  returnKeyType="done"
                  submitBehavior="submit"
                  value={subtask}
                  onChangeText={setSubtask}
                  onSubmitEditing={add}
                  onBlur={add}
                  style={[styles.subtaskText, styles.subtaskField]}
                />
              </View>
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  pressed: { opacity: 0.8 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingTop: 10 },
  gone: {
    padding: 20,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.textMuted,
  },
  content: { flexGrow: 1, paddingBottom: 90 },
  head: { flexDirection: 'row', gap: 14, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 14 },
  headCheck: { marginTop: 3 },
  title: {
    flex: 1,
    padding: 0,
    fontFamily: font.semibold,
    fontSize: 22,
    lineHeight: 28.6,
    letterSpacing: -0.22,
    color: color.textHighlight,
  },
  titleDone: { color: color.textFaint, textDecorationLine: 'line-through' },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingLeft: 60,
    paddingRight: 20,
    paddingBottom: 18,
  },
  notes: {
    flexGrow: 1,
    minHeight: 240,
    marginHorizontal: 16,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 48,
    borderRadius: 20,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  none: { fontFamily: font.regular, fontSize: 16, color: color.textFaint },
  edit: {
    position: 'absolute',
    right: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  editText: { fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  subtasks: { marginHorizontal: 16 },
  subtasksLabel: { paddingHorizontal: 4, paddingTop: 18, paddingBottom: 8 },
  subtasksCard: {
    borderRadius: 16,
    backgroundColor: color.groundGroup,
    boxShadow: shadow.ringGroup,
  },
  subtask: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  subtaskLine: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  subtaskText: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textBody },
  subtaskField: { minHeight: 40, padding: 0 },
  subtaskDone: {
    color: color.textFaint,
    textDecorationLine: 'line-through',
    textDecorationColor: color.checkboxBorder,
  },
});
