import { titleLinks } from '@flint/core/markdown';
import type { Picked } from '@flint/core/shorthand';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { rememberList } from '../app-state';
import { tick, useFlint } from '../flint';
import { color, duration, font, shadow } from '../theme';
import { Icon } from '../ui/icons';
import { LIST_TYPED, ListChoices } from '../ui/ListChoices';
import { Check, Chip, IconButton, Label, PriorityMark, Stripe } from '../ui/parts';
import { NotesPreview } from '../ui/NotesPreview';
import { linkFolder, SpaceFolder } from '../ui/space-folder';
import { SpaceLetter } from '../ui/SpaceLetter';
import { Reveal, Rows } from '../ui/presence';
import { FadeDown } from '../ui/ChoiceRow';
import { Handle, Word } from '../ui/EditBar';
import { useSpot } from '../ui/spots';
import { ReorderCopy, ReorderRow, useReorder } from '../ui/reorder';
import { Meta } from '../ui/TaskRow';
import { readEdit, startEdit, toSave, typed, type TitleEdit } from '../workspace/title-edit';
import type { TaskRow } from '../workspace/views';

export type Picker = 'priority' | 'move' | 'reminder' | 'menu';

/** MOB-06: the notes are the main part; the title and chips above them, subtasks below. */
export function TaskDetails(props: {
  readonly taskKey: string;
  readonly onBack: () => void;
  readonly onNotes: () => void;
  readonly onPick: (picker: Picker, task: TaskRow) => void;
  readonly onOpenFile: (link: string) => void;
  /** A subtask's own details (MOB-14). */
  readonly onOpen: (subtask: TaskRow) => void;
}): ReactElement {
  const { workspace, now, act, say } = useFlint();
  const task = workspace.task(props.taskKey, now);
  /** The title being edited, as written in the file (LIST-02); null while it isn't. */
  const [editing, setEditing] = useState<TitleEdit | null>(null);
  /** The list picked in the `##` menu (SPACE-04). */
  const [picked, setPicked] = useState<Picked | null>(null);
  const read = useMemo(
    () => editing && readEdit(editing, (text) => workspace.parse(text, now, picked)),
    [editing, now, picked, workspace],
  );
  const edit = useRef(0);
  const spot = useSpot(`task:${props.taskKey}`);
  const { height } = useWindowDimensions();
  /** How high the notes are; past the most of it they fade out, and the subtasks stay near. */
  const [notesHeight, setNotesHeight] = useState(0);
  const most = Math.round(height * NOTES_AT_MOST);
  const cut = notesHeight > most;
  const [subtask, setSubtask] = useState('');
  // Subtasks drag among their own, as rows do in a list (TASK-01, MOB-14).
  const joined = task?.subtasks.map((each) => each.key).join('\n') ?? '';
  const onDrop = useCallback(
    (key: string, to: number): Promise<unknown> => {
      const keys = joined.split('\n');
      const from = keys.indexOf(key);
      const other = keys[to];
      if (from === to || from < 0 || other === undefined) return Promise.resolve();
      return act((flint, at) => flint.place(key, to > from ? 'after' : 'before', other, at));
    },
    [act, joined],
  );
  /** The subtasks show their handles (MOB-19). */
  const [arranging, setArranging] = useState(false);
  const reorder = useReorder(joined === '' ? [] : joined.split('\n'), onDrop);
  const source = task?.source ?? '';
  const links = useMemo(() => titleLinks(source), [source]);

  if (!task)
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        </View>
        <Text style={styles.gone}>This task isn’t here any more.</Text>
      </View>
    );

  const { key, subtasks } = task;
  const sorting = arranging && subtasks.length > 1;
  // The chips say what the typed shorthand will do, before it is saved (CAP-04).
  const {
    priority: typedPriority,
    reminderLabel,
    target,
  } = read?.parsed ?? {
    priority: null,
    reminderLabel: null,
    target: { kind: 'inbox' } as const,
  };
  const priority = typedPriority ?? task.priority;
  const reminder = reminderLabel === null ? task.reminder : { label: reminderLabel, state: 'on' };
  const listText =
    target.kind === 'new'
      ? `New list ${target.name}`
      : `# ${target.kind === 'existing' || target.kind === 'close-match' ? target.list.name : task.listName}`;
  const listSpace =
    target.kind === 'new'
      ? undefined
      : 'list' in target && target.kind !== 'note'
        ? target.list.space?.name
        : task.space;
  const copy = subtasks.find((each) => each.key === reorder.lifted);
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
    void act((flint, at) => flint.editTitle(key, toSave(editing), at, picked))
      .then((done) => {
        if (done && done.listId !== task.listId) rememberList(done.listId);
      })
      .catch(() => say('That list couldn’t be made'))
      .finally(() => {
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
      <View ref={reorder.areaRef} collapsable={false} style={styles.grow}>
        <Animated.ScrollView
          ref={reorder.scrollRef}
          contentOffset={{ x: 0, y: spot.y }}
          onScrollEndDrag={spot.keep}
          onMomentumScrollEnd={spot.keep}
          scrollEnabled={reorder.lifted === null}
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
              onFocus={() => {
                edit.current += 1;
                setEditing(startEdit(task.source));
              }}
              onChangeText={(text) => setEditing((now) => now && typed(now, text))}
              // The keyboard's Done leaves the field too.
              onBlur={rename}
              multiline
              submitBehavior="blurAndSubmit"
              returnKeyType="done"
              cursorColor={color.accent}
              selectionColor={color.accent}
              style={[styles.title, task.done && styles.titleDone]}
              value={editing?.text ?? task.title}
            />
          </View>
          <Reveal on={editing !== null && LIST_TYPED.test(editing.text)}>
            <View style={styles.choices}>
              <ListChoices
                lead={60}
                line={editing?.text ?? ''}
                onLine={(line) => setEditing((now) => now && typed(now, line, true))}
                onPick={setPicked}
              />
            </View>
          </Reveal>
          <View style={styles.chips}>
            <Fresh words={priority ?? ''}>
              <Chip
                large
                empty={!priority}
                label={`Priority: ${priority ?? 'none'}`}
                text={priority ? priority[0]?.toUpperCase() + priority.slice(1) : 'Priority'}
                {...(priority && { mark: <PriorityMark priority={priority} /> })}
                onPress={() => props.onPick('priority', task)}
              />
            </Fresh>
            <Fresh words={listText}>
              <Chip
                large
                label={`List: ${task.listName}`}
                text={listText}
                {...(listSpace !== undefined && { mark: <SpaceLetter name={listSpace} /> })}
                onPress={() => props.onPick('move', task)}
              />
            </Fresh>
            <Fresh words={reminder?.label ?? ''}>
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
            </Fresh>
            {links.map(({ label, href }) => (
              <Animated.View
                key={href}
                entering={FadeIn.duration(duration.state)}
                exiting={FadeOut.duration(duration.fast)}
                layout={LinearTransition.duration(duration.state)}
                style={styles.link}
              >
                <Chip
                  large
                  label={`Open ${label}`}
                  text={label}
                  mark={<Icon name="link" size={14} color={color.textPrimary} weight={2} />}
                  onPress={() =>
                    void Linking.openURL(href).catch(() => say('That link couldn’t be opened'))
                  }
                />
              </Animated.View>
            ))}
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
              <View style={cut && [styles.notesCut, { height: most }]}>
                <View
                  collapsable={false}
                  onLayout={({ nativeEvent }) => setNotesHeight(nativeEvent.layout.height)}
                >
                  <SpaceFolder.Provider value={linkFolder(workspace.folderOf(task.listId))}>
                    <NotesPreview text={task.body} onOpenFile={props.onOpenFile} />
                  </SpaceFolder.Provider>
                </View>
                {cut && <FadeDown ground={color.groundCard} />}
              </View>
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
                {subtasks.length > 1 && (
                  <View style={styles.subtasksEdit}>
                    <Word
                      label={sorting ? 'Done' : 'Edit'}
                      hint={sorting ? 'Stop editing' : 'Edit the subtasks’ order'}
                      strong={sorting}
                      onPress={() => setArranging(!sorting)}
                    />
                  </View>
                )}
              </View>
              <View style={styles.subtasksCard}>
                <Rows
                  items={subtasks.map((each) => ({ id: each.key, each }))}
                  still={reorder.lifted !== null}
                >
                  {({ item: { each } }, index) => (
                    <ReorderRow
                      reorder={reorder}
                      id={each.key}
                      movable={sorting}
                      onMenu={sorting ? undefined : () => props.onPick('menu', each)}
                    >
                      {({ hold, drag }) => (
                        <GestureDetector gesture={hold}>
                          <View collapsable={false} style={index > 0 && styles.subtaskLine}>
                            <Subtask
                              task={each}
                              onToggle={toggle}
                              onOpen={props.onOpen}
                              onMenu={() => props.onPick('menu', each)}
                              handle={drag && <Handle drag={drag} />}
                            />
                          </View>
                        </GestureDetector>
                      )}
                    </ReorderRow>
                  )}
                </Rows>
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
        </Animated.ScrollView>
        <ReorderCopy reorder={reorder}>
          {copy && (
            <Subtask task={copy} onToggle={toggle} onOpen={props.onOpen} handle={<Handle />} />
          )}
        </ReorderCopy>
      </View>
    </View>
  );
}

/** The most of the screen's height that a task's notes take in its details. */
const NOTES_AT_MOST = 0.42;

/** A chip whose words change while the title is typed fades into the new ones. */
function Fresh(props: { readonly words: string; readonly children: ReactElement }): ReactElement {
  return (
    <Animated.View
      key={props.words}
      entering={FadeIn.duration(duration.base)}
      layout={LinearTransition.duration(duration.base)}
    >
      {props.children}
    </Animated.View>
  );
}

/** A subtask's row: tap for its details, the box to complete, hold to move it or for its menu. */
function Subtask(props: {
  readonly task: TaskRow;
  readonly onToggle: (task: TaskRow) => void;
  readonly onOpen: (task: TaskRow) => void;
  readonly onMenu?: () => void;
  readonly handle?: ReactElement | undefined;
}): ReactElement {
  const { task, onToggle, onOpen, onMenu } = props;
  return (
    <View style={styles.subtask}>
      {task.priority && !task.done && <Stripe priority={task.priority} />}
      <Check on={task.done} size={22} label={task.title} onPress={() => onToggle(task)} />
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens the subtask"
        {...(onMenu && {
          accessibilityActions: [{ name: 'longpress', label: 'More' }],
          onAccessibilityAction: onMenu,
        })}
        onPress={() => onOpen(task)}
        style={({ pressed }) => [styles.grow, pressed && styles.pressed]}
      >
        <Text style={[styles.subtaskText, task.done && styles.subtaskDone]}>{task.title}</Text>
        <Meta task={task} on={!task.done} />
      </Pressable>
      {props.handle}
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
  choices: { paddingBottom: 12 },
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
  notesCut: { overflow: 'hidden' },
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
  subtasksLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 18,
    paddingBottom: 8,
  },
  // As high as the label, more to touch.
  subtasksEdit: { marginVertical: -14, marginRight: -4 },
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
  link: { maxWidth: '100%' },
  subtaskText: { fontFamily: font.regular, fontSize: 15, color: color.textBody },
  subtaskField: { flex: 1, minHeight: 40, padding: 0 },
  subtaskDone: {
    color: color.textFaint,
    textDecorationLine: 'line-through',
    textDecorationColor: color.checkboxBorder,
  },
});
