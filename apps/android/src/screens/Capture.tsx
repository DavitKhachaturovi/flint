import type { TokenKind } from '@flint/core/shorthand';
import { formatLocalDateTime, fromDate, toDate, type LocalDateTime } from '@flint/core/time';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { appState, rememberList, saveAppState } from '../app-state';
import { pickAttachments } from '../attachments';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius, shadow } from '../theme';
import { Icon } from '../ui/icons';
import { LIST_TYPED, ListChoices } from '../ui/ListChoices';
import { Chip, IconButton, PriorityMark } from '../ui/parts';
import { ChoiceRow } from '../ui/ChoiceRow';
import { Reveal } from '../ui/presence';
import { SpaceLetter } from '../ui/SpaceLetter';
import { Sheet } from '../ui/Sheet';
import { withToken } from '../workspace/capture-text';
import { draftName, previousDraft, setAside } from '../workspace/drafts';
import { shownName } from '../workspace/names';
import { fileName } from '../workspace/note-blocks';
import { INBOX } from '../workspace/workspace';
import { DayAndTime } from './Sheets';

/**
 * MOB-02: capture over the keyboard, the cursor ready. Shorthand (`!h`, `##list`, `@15:00`) turns
 * into chips above the text as it is typed; the tools' choices write the same shorthand (CAP-11).
 * The first tool makes it a quick note instead, where nothing is shorthand (CAP-12).
 */
export function Capture(props: {
  readonly listId: string;
  /** From Today: what is added is pinned there (MOB-14, TODAY-01). */
  readonly pinned: boolean;
  /** The camera first: from the write bar on the home screen (MOB-22). */
  readonly photo: boolean;
  readonly onClose: () => void;
}): ReactElement {
  const { workspace, now, act, say } = useFlint();
  const [text, setText] = useState(() => appState().draft ?? '');
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const saving = useRef(false);
  const [files, setFiles] = useState<readonly string[]>(() => appState().draftFiles ?? []);
  /** What a tool has open under the text: its choices. */
  const [open, setOpen] = useState<Tool | null>(null);
  /** CAP-12: for a note, not a task: which one (null: today's latest quick note, `+`: a new one). */
  const [forNote, setForNote] = useState(() => appState().draftNote ?? null);
  const asNote = forNote !== null;
  /** The list picked in the `##` menu (SPACE-04). */
  const [picked, setPicked] = useState(() => appState().draftList ?? null);
  const parsed = useMemo(() => workspace.parse(text, now, picked), [workspace, text, now, picked]);
  const noteId = asNote ? (forNote.id ?? workspace.latestQuickNote(now)) : null;
  // (NOTE-11: nothing is written into a note you can't see.)
  const notes = asNote
    ? workspace.listInfos().filter(({ id, mode }) => mode === 'note' && !workspace.isLocked(id))
    : [];
  const note = notes.find(({ id }) => id === noteId);
  const home = workspace.list(props.listId, now)?.name ?? 'Inbox';
  const { target } = parsed;
  const goesTo =
    target.kind === 'new'
      ? target.name
      : target.kind === 'existing' || target.kind === 'close-match'
        ? target.list.name
        : home;
  const where = asNote
    ? note
      ? shownName(note.name, now)
      : 'a new quick note'
    : props.pinned && goesTo === 'Inbox'
      ? 'Today'
      : goesTo;

  /** What was closed before, to have back while nothing is written yet (D-220). */
  const [before, setBefore] = useState(() => previousDraft(appState().previousDraft, Date.now()));
  /** Saved or set aside: nothing more is a draft, though the sheet is still leaving. */
  const over = useRef(false);

  // CAP-08: what was typed is there again after Android stopped Flint.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!over.current) saveAppState({ draft: text });
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);
  const close = (): void => {
    over.current = true;
    saveAppState({
      previousDraft: setAside({ text, files, note: forNote, at: Date.now() }, before),
      draft: '',
      draftFiles: [],
      draftNote: null,
      draftList: null,
    });
    props.onClose();
  };
  const restore = (): void => {
    if (!before) return;
    setText(before.text);
    setFiles(before.files);
    setForNote(before.note);
    setBefore(null);
    saveAppState({
      previousDraft: null,
      draft: before.text,
      draftFiles: before.files,
      draftNote: before.note,
    });
    field.current?.focus();
  };
  const forget = (): void => {
    setBefore(null);
    saveAppState({ previousDraft: null });
  };
  // The keyboard comes up with the sheet.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const save = async (): Promise<void> => {
    const empty = asNote
      ? text.trim() === '' && files.length === 0
      : parsed.title.trim() === '' && parsed.body.trim() === '' && files.length === 0;
    if (saving.current || empty) return;
    saving.current = true;
    const done = await act((flint, at) =>
      forNote
        ? flint.captureToNote(text, forNote.id, at, files)
        : flint.capture(text, props.listId, at, files, '', props.pinned, picked),
    );
    saving.current = false;
    if (!done) return;
    tick();
    if (!asNote && done.listId !== INBOX) rememberList(done.listId);
    // The next one starts as a task (CAP-12).
    over.current = true;
    saveAppState({ draft: '', draftFiles: [], draftNote: null, draftList: null });
    props.onClose();
  };
  const change = (next: readonly string[]): void => {
    setFiles(next);
    // Kept with the draft: the camera or Android may close Flint meanwhile.
    saveAppState({ draft: text, draftFiles: next });
  };
  const attach = (kind: 'gallery' | 'camera' | 'file'): void => {
    setOpen(null);
    pickAttachments(kind).then(
      (added) => {
        if (added.length > 0) change([...files, ...added]);
        field.current?.focus();
      },
      () => say('That couldn’t be added'),
    );
  };
  const { photo } = props;
  useEffect(() => {
    if (photo) attach('camera');
    // Once, as it opens.
  }, [photo]);
  const toggle = (tool: Tool): void => setOpen(open === tool ? null : tool);
  /** A picker's choice, as the shorthand typing would give (CAP-11). */
  const choose = (kind: TokenKind, token: string | null): void => {
    setText(withToken(text, parsed.tokens, kind, token));
    setOpen(null);
    field.current?.focus();
  };
  const remindAt = (at: LocalDateTime): void =>
    choose('reminder', `@${formatLocalDateTime(at).slice(0, 16).replace('T', ' ')}`);
  /** The # button: `##` at the end of the first line, which the lists below follow; again, away. */
  const hash = (): void => {
    setOpen(null);
    const [first = '', ...rest] = text.split('\n');
    const line = LIST_TYPED.test(first)
      ? first.replace(LIST_TYPED, '')
      : `${withToken(first, parsed.tokens, 'list', null).trimEnd()} ##`.trimStart();
    setText([line, ...rest].join('\n'));
    field.current?.focus();
  };
  const switchKind = (): void => {
    const next = asNote ? null : { id: null };
    setForNote(next);
    setOpen(null);
    saveAppState({ draftNote: next });
    field.current?.focus();
  };
  const firstLine = text.split('\n', 1)[0] ?? '';
  const typed = asNote ? undefined : LIST_TYPED.exec(firstLine)?.[1];

  return (
    <Sheet label={asNote ? 'Quick note' : 'New task'} onClose={close}>
      <Reveal on={before !== null && text === '' && files.length === 0} gap={GAP}>
        <View style={styles.previous}>
          <Text numberOfLines={1} style={styles.previousText}>
            Previous draft · {before && draftName(before)}
          </Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={12}
            onPress={restore}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text style={styles.restore}>Restore</Text>
          </Pressable>
          <IconButton
            icon="close"
            label="Forget the previous draft"
            size={14}
            tint={color.textMuted}
            onPress={forget}
          />
        </View>
      </Reveal>
      <Reveal
        on={
          !asNote &&
          (parsed.priority !== null ||
            parsed.reminderLabel !== null ||
            !['inbox', 'note', 'invalid-name'].includes(target.kind))
        }
        gap={GAP}
      >
        <View style={styles.chips}>
          {!asNote && parsed.priority && (
            <Pop key="priority">
              <Chip
                medium
                text={parsed.priority[0]?.toUpperCase() + parsed.priority.slice(1)}
                mark={<PriorityMark priority={parsed.priority} />}
              />
            </Pop>
          )}
          {!asNote &&
            target.kind !== 'inbox' &&
            target.kind !== 'note' &&
            target.kind !== 'invalid-name' && (
              <Pop key="list">
                <Chip
                  medium
                  text={target.kind === 'new' ? `New list ${goesTo}` : `# ${goesTo}`}
                  {...('list' in target &&
                    target.list.space && { mark: <SpaceLetter name={target.list.space.name} /> })}
                />
              </Pop>
            )}
          {!asNote && parsed.reminderLabel !== null && (
            <Pop key="reminder">
              <Chip
                medium
                text={parsed.reminderLabel}
                mark={<Icon name="bell" size={13} color={color.textPrimary} weight={2} />}
              />
            </Pop>
          )}
        </View>
      </Reveal>
      <View style={styles.write}>
        <TextInput
          ref={field}
          accessibilityLabel={asNote ? 'Quick note' : 'New task'}
          placeholder={asNote ? 'Write it down' : 'What needs doing?'}
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          multiline
          // In a note Enter is a new line; the button saves.
          submitBehavior={asNote ? 'newline' : 'submit'}
          returnKeyType={asNote ? 'default' : 'done'}
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => {
            if (!asNote) void save();
          }}
          style={styles.field}
        />
        <IconButton
          icon="note"
          tint={color.textSecondary}
          label={asNote ? 'Write a task instead' : 'Write a quick note instead'}
          size={19}
          on={asNote}
          onPress={switchKind}
        />
      </View>
      <Reveal on={typed !== undefined} gap={GAP}>
        <ListChoices
          line={firstLine}
          onLine={(line) => setText([line, ...text.split('\n').slice(1)].join('\n'))}
          onPick={(id) => {
            setPicked(id);
            saveAppState({ draftList: id });
          }}
        />
      </Reveal>
      <Reveal on={files.length > 0} gap={GAP}>
        <ChoiceRow>
          {files.map((file) => (
            <Pop key={file}>
              <Chip
                large
                text={fileName(file)}
                label={`Remove ${fileName(file)}`}
                mark={<Icon name="close" size={12} color={color.textSecondary} weight={2.4} />}
                onPress={() => change(files.filter((other) => other !== file))}
              />
            </Pop>
          ))}
        </ChoiceRow>
      </Reveal>
      <Reveal on={open === 'priority'} gap={GAP}>
        <ChoiceRow>
          {(['high', 'medium', 'low'] as const).map((each) => (
            <Chip
              key={each}
              large
              empty={parsed.priority !== each}
              text={each[0]?.toUpperCase() + each.slice(1)}
              mark={<PriorityMark priority={each} />}
              onPress={() => choose('priority', `!${each[0] ?? ''}`)}
            />
          ))}
          {parsed.priority && (
            <Chip large empty text="None" onPress={() => choose('priority', null)} />
          )}
        </ChoiceRow>
      </Reveal>
      <Reveal on={open === 'reminder'} gap={GAP}>
        <ChoiceRow>
          <Chip large empty text="In 10 min" onPress={() => remindAt(inMinutes(10))} />
          <Chip large empty text="In 1 hour" onPress={() => remindAt(inMinutes(60))} />
          <Chip large empty text="Tomorrow 10:00" onPress={() => remindAt(tomorrowAtTen(now))} />
          <Chip
            large
            empty
            text="Pick a time"
            onPress={() => {
              // The wheels need the keyboard's room.
              Keyboard.dismiss();
              setOpen('when');
            }}
          />
          {parsed.reminder && (
            <Chip large empty text="None" onPress={() => choose('reminder', null)} />
          )}
        </ChoiceRow>
      </Reveal>
      <Reveal on={open === 'when'} gap={GAP}>
        <View style={styles.when}>
          <DayAndTime
            at={parsed.reminder ? toDate(parsed.reminder).getTime() : null}
            onPick={remindAt}
          />
        </View>
      </Reveal>
      <Reveal on={open === 'note'} gap={GAP}>
        <View>
          <ChoiceRow>
            {[{ id: '+', name: 'New quick note' }, ...notes].map(({ id, name }) => (
              <Chip
                key={id}
                large
                empty={id !== (note?.id ?? '+')}
                text={shownName(name, now)}
                onPress={() => {
                  setForNote({ id });
                  setOpen(null);
                  saveAppState({ draftNote: { id } });
                }}
              />
            ))}
          </ChoiceRow>
        </View>
      </Reveal>
      <Reveal on={open === 'files'} gap={GAP}>
        <ChoiceRow>
          <Chip large text="Photo" label="Choose a photo" onPress={() => attach('gallery')} />
          <Chip large text="Camera" label="Take a photo" onPress={() => attach('camera')} />
          <Chip large text="File" label="Choose a file" onPress={() => attach('file')} />
        </ChoiceRow>
      </Reveal>
      {/* Kept as a view, or what is in it would move against the whole sheet. */}
      <View collapsable={false} style={styles.tools}>
        {!asNote && (
          <Pop>
            <View style={styles.taskTools}>
              <IconButton
                icon="flag"
                tint={color.textSecondary}
                label="Priority"
                size={19}
                on={open === 'priority'}
                onPress={() => toggle('priority')}
              />
              <IconButton
                icon="hash"
                tint={color.textSecondary}
                label="List"
                size={19}
                on={typed !== undefined}
                onPress={hash}
              />
              <IconButton
                icon="bell"
                tint={color.textSecondary}
                label="Reminder"
                size={19}
                on={open === 'reminder' || open === 'when'}
                onPress={() => toggle('reminder')}
              />
            </View>
          </Pop>
        )}
        <IconButton
          icon="image"
          tint={color.textSecondary}
          label="Photo or file"
          size={19}
          on={open === 'files'}
          onPress={() => toggle('files')}
        />
        {!asNote && (
          <IconButton
            icon="text"
            tint={color.textSecondary}
            label="Notes"
            size={19}
            onPress={() => {
              setText(`${text}\n`);
              field.current?.focus();
            }}
          />
        )}
        <Pressable
          disabled={!asNote}
          accessibilityRole={asNote ? 'button' : 'text'}
          accessibilityLabel={`Goes to ${where}`}
          hitSlop={12}
          onPress={() => toggle('note')}
          style={styles.grow}
        >
          <Text numberOfLines={1} style={styles.to}>
            to {where}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={asNote ? 'Save note' : 'Save task'}
          onPress={() => void save()}
          style={({ pressed }) => [styles.save, pressed && styles.pressed]}
        >
          <Icon name="send" size={20} color={color.strongFg} weight={2.2} />
        </Pressable>
      </View>
    </Sheet>
  );
}

type Tool = 'priority' | 'reminder' | 'when' | 'files' | 'note';

/** A whole minute, never sooner than asked. */
const inMinutes = (minutes: number): LocalDateTime =>
  fromDate(new Date(Math.ceil(Date.now() / 60_000 + minutes) * 60_000));
const tomorrowAtTen = (now: Date): LocalDateTime =>
  fromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10));

/** The sheet's own gap between its parts. */
const GAP = 14;

function Pop(props: { readonly children: ReactElement }): ReactElement {
  return (
    <Animated.View
      entering={FadeIn.duration(duration.fast)}
      exiting={FadeOut.duration(duration.fast)}
      layout={LinearTransition.duration(duration.fast)}
    >
      {props.children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  previous: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  previousText: { flex: 1, fontFamily: font.regular, fontSize: 13, color: color.textMuted },
  restore: { fontFamily: font.medium, fontSize: 13, color: color.textHighlight },
  grow: { flex: 1 },
  taskTools: { flexDirection: 'row', gap: 2 },
  when: { gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  write: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  field: {
    flex: 1,
    minHeight: 58,
    maxHeight: 220,
    padding: 0,
    textAlignVertical: 'top',
    fontFamily: font.regular,
    fontSize: 20,
    lineHeight: 29,
    color: color.textHighlight,
  },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  to: {
    textAlign: 'right',
    marginRight: 10,
    fontFamily: font.regular,
    fontSize: 14,
    color: color.textSecondary,
  },
  save: {
    width: 48,
    height: 48,
    borderRadius: radius.bar,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
    boxShadow: shadow.primary,
  },
});
