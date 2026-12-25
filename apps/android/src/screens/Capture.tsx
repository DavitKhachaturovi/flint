import type { Token } from '@flint/core/shorthand';
import { listToken } from '@flint/core/shorthand';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { appState, saveAppState } from '../app-state';
import { pickAttachments } from '../attachments';
import { tick, useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';
import { Icon } from '../ui/icons';
import { Chip, IconButton, PriorityMark } from '../ui/parts';
import { Sheet } from '../ui/Sheet';
import { fileName } from '../workspace/note-blocks';

/**
 * MOB-02: capture over the keyboard, the cursor ready. Shorthand (`!h`, `##list`, `@15:00`) turns
 * into chips above the text as it is typed; the tools write the same shorthand.
 */
export function Capture(props: {
  readonly listId: string;
  readonly onClose: () => void;
}): ReactElement {
  const { workspace, now, act, say } = useFlint();
  const [text, setText] = useState(() => appState().draft ?? '');
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const saving = useRef(false);
  const [files, setFiles] = useState<readonly string[]>(() => appState().draftFiles ?? []);
  const [adding, setAdding] = useState(false);
  const parsed = useMemo(() => workspace.parse(text, now), [workspace, text, now]);
  const home = workspace.list(props.listId, now)?.name ?? 'Inbox';
  const { target } = parsed;
  const goesTo =
    target.kind === 'new'
      ? target.name
      : target.kind === 'existing' || target.kind === 'close-match'
        ? target.list.name
        : home;

  // CAP-08: what was typed is there the next time, also after Android stopped Flint.
  useEffect(() => {
    const timer = setTimeout(() => saveAppState({ draft: text }), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const close = (): void => {
    saveAppState({ draft: text });
    props.onClose();
  };
  // The keyboard comes up with the sheet.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const save = async (): Promise<void> => {
    const empty = parsed.title.trim() === '' && parsed.body.trim() === '' && files.length === 0;
    if (saving.current || empty) return;
    saving.current = true;
    const done = await act((flint, at) => flint.capture(text, props.listId, at, files));
    saving.current = false;
    if (!done) return;
    tick();
    saveAppState({ draft: '', draftFiles: [] });
    props.onClose();
  };
  const change = (next: readonly string[]): void => {
    setFiles(next);
    // Kept with the draft: the camera or Android may close Flint meanwhile.
    saveAppState({ draft: text, draftFiles: next });
  };
  const attach = (kind: 'gallery' | 'camera' | 'file'): void => {
    setAdding(false);
    pickAttachments(kind).then(
      (added) => {
        if (added.length > 0) change([...files, ...added]);
        field.current?.focus();
      },
      () => say('That couldn’t be added'),
    );
  };
  /** Ends what is typed with a token, a space around it. */
  const add = (token: string): void => {
    const [first = '', ...rest] = text.split('\n');
    const line = first === '' || first.endsWith(' ') ? first + token : `${first} ${token}`;
    setText([line, ...rest].join('\n'));
    field.current?.focus();
  };
  const typed = /(?:^|\s)##([\p{L}\p{N}_.-]*)$/u.exec(text)?.[1];
  const wanted = typed?.toLowerCase();
  const lists =
    wanted === undefined
      ? []
      : workspace
          .listInfos()
          .filter(
            ({ mode, name }) => mode === 'tasks' && listToken(name).toLowerCase().includes(wanted),
          )
          .slice(0, 8);

  return (
    <Sheet label="New task" onClose={close}>
      <Animated.View layout={LinearTransition.duration(duration.fast)} style={styles.chips}>
        {parsed.priority && (
          <Pop key="priority">
            <Chip
              large
              text={parsed.priority[0]?.toUpperCase() + parsed.priority.slice(1)}
              mark={<PriorityMark priority={parsed.priority} />}
            />
          </Pop>
        )}
        {target.kind !== 'inbox' && target.kind !== 'note' && target.kind !== 'invalid-name' && (
          <Pop key="list">
            <Chip large text={target.kind === 'new' ? `New list ${goesTo}` : `# ${goesTo}`} />
          </Pop>
        )}
        {parsed.reminderLabel !== null && (
          <Pop key="reminder">
            <Chip
              large
              text={parsed.reminderLabel}
              mark={<Icon name="bell" size={13} color={color.textPrimary} weight={2} />}
            />
          </Pop>
        )}
      </Animated.View>
      <TextInput
        ref={field}
        accessibilityLabel="New task"
        placeholder="What needs doing?"
        placeholderTextColor={color.textFaint}
        cursorColor={color.accent}
        selectionColor={color.accent}
        multiline
        submitBehavior="submit"
        returnKeyType="done"
        onChangeText={setText}
        onSubmitEditing={() => void save()}
        style={styles.field}
      >
        <Colored text={text} tokens={parsed.tokens} />
      </TextInput>
      {lists.length > 0 && (
        <Animated.View entering={FadeIn.duration(duration.fast)}>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.lists}
          >
            {lists.map(({ id, name }) => (
              <Chip
                key={id}
                large
                text={name}
                onPress={() =>
                  setText(text.replace(/##[\p{L}\p{N}_.-]*$/u, () => `##${listToken(name)} `))
                }
              />
            ))}
          </ScrollView>
        </Animated.View>
      )}
      {files.length > 0 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.lists}
        >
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
        </ScrollView>
      )}
      {adding && (
        <Animated.View entering={FadeIn.duration(duration.fast)} style={styles.chips}>
          <Chip large text="Photo" label="Choose a photo" onPress={() => attach('gallery')} />
          <Chip large text="Camera" label="Take a photo" onPress={() => attach('camera')} />
          <Chip large text="File" label="Choose a file" onPress={() => attach('file')} />
        </Animated.View>
      )}
      <View style={styles.tools}>
        <IconButton icon="flag" label="High priority" size={19} onPress={() => add('!h ')} />
        <IconButton icon="hash" label="List" size={19} onPress={() => add('##')} />
        <IconButton icon="bell" label="Reminder" size={19} onPress={() => add('@')} />
        <IconButton
          icon="image"
          label="Photo or file"
          size={19}
          on={adding}
          onPress={() => setAdding(!adding)}
        />
        <IconButton
          icon="text"
          label="Notes"
          size={19}
          onPress={() => {
            setText(`${text}\n`);
            field.current?.focus();
          }}
        />
        <Text numberOfLines={1} style={styles.to}>
          to {goesTo}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Save task"
          onPress={() => void save()}
          style={({ pressed }) => [styles.save, pressed && styles.pressed]}
        >
          <Icon name="send" size={20} color={color.strongFg} weight={2.2} />
        </Pressable>
      </View>
    </Sheet>
  );
}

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

/** The text as typed, the shorthand that counts in the mono font (CAP-04). */
function Colored(props: {
  readonly text: string;
  readonly tokens: readonly Token[];
}): ReactElement {
  const { text, tokens } = props;
  const parts: ReactElement[] = [];
  let at = 0;
  for (const token of tokens) {
    if (token.role !== 'winner') continue;
    parts.push(<Text key={at}>{text.slice(at, token.start)}</Text>);
    parts.push(
      <Text key={`t${token.start}`} style={styles.token}>
        {text.slice(token.start, token.end)}
      </Text>,
    );
    at = token.end;
  }
  parts.push(<Text key={at}>{text.slice(at)}</Text>);
  return <Text>{parts}</Text>;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  field: {
    minHeight: 58,
    maxHeight: 220,
    padding: 0,
    textAlignVertical: 'top',
    fontFamily: font.regular,
    fontSize: 20,
    lineHeight: 29,
    color: color.textHighlight,
  },
  token: { color: color.accent, backgroundColor: color.groundTile },
  lists: { gap: 8 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  to: {
    flex: 1,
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
  },
});
