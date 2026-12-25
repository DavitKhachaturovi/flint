/**
 * A note, or a task's notes, on the phone (MOB-07): the header, the editor (a web view,
 * NoteEditorDom) and the native keyboard bar, which shows while the keyboard is up. The text comes
 * without Flint's header and is saved as it is typed.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import {
  AppState,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, duration, font } from '../theme';
import { NotesPreview } from '../ui/NotesPreview';
import { IconButton } from '../ui/parts';
import NoteEditorDom, { type NoteEditorHandle } from './NoteEditorDom';

/** Leaving waits this long for the editor's last words; a web view that hangs can't keep the user. */
const LEAVE_MS = 1_000;

/** The keyboard bar's buttons (D-165 Q3, mockup 14): label and the editor command they run. */
const BAR: readonly { readonly label: string; readonly command: string; readonly a11y: string }[] =
  [
    { label: '[ ]', command: 'task', a11y: 'Checklist' },
    { label: '•', command: 'bullet', a11y: 'Bulleted list' },
    { label: '1.', command: 'number', a11y: 'Numbered list' },
    { label: '→', command: 'indent', a11y: 'Indent' },
    { label: '←', command: 'outdent', a11y: 'Outdent' },
    { label: 'H', command: 'h2', a11y: 'Heading' },
    { label: 'B', command: 'bold', a11y: 'Bold' },
    { label: 'Undo', command: 'undo', a11y: 'Undo' },
    { label: 'Redo', command: 'redo', a11y: 'Redo' },
  ];

/** When the text comes to be saved: while typing, on leaving Flint, on leaving the note. */
export type SaveMoment = 'typing' | 'away' | 'leaving';

export function NoteScreen(props: {
  readonly title: string;
  readonly text: string;
  readonly onSave: (text: string, moment: SaveMoment) => Promise<unknown>;
  readonly onBack: () => void;
}): ReactElement {
  const { onBack, onSave } = props;
  const editor = useRef<NoteEditorHandle>(null);
  // The editor has the text from here on: what it saves must not come back into it.
  const [text] = useState(props.text);
  const [keyboard, setKeyboard] = useState(false);
  const [ready, setReady] = useState(false);
  const insets = useSafeAreaInsets();
  const leaving = useRef(false);

  const left = useRef(false);
  const back = useCallback((): void => {
    if (left.current) return;
    left.current = true;
    onBack();
  }, [onBack]);
  const leave = useCallback((): void => {
    if (leaving.current) return;
    leaving.current = true;
    Keyboard.dismiss();
    editor.current?.run('flush', 'leaving');
    setTimeout(back, LEAVE_MS);
  }, [back]);

  useEffect(() => {
    const listeners = [
      Keyboard.addListener('keyboardDidShow', () => setKeyboard(true)),
      Keyboard.addListener('keyboardDidHide', () => setKeyboard(false)),
      // Leaving Flint: what was typed last is saved while it still runs.
      AppState.addEventListener('change', (state) => {
        if (state !== 'active') editor.current?.run('flush', 'away');
      }),
      BackHandler.addEventListener('hardwareBackPress', () => {
        leave();
        return true;
      }),
    ];
    return () => listeners.forEach((listener) => listener.remove());
  }, [leave]);

  const save = async (next: string, moment: SaveMoment): Promise<void> => {
    await onSave(next, moment);
    if (moment === 'leaving') back();
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior="padding"
      // The screen starts under the status bar; the keyboard is measured from the top.
      keyboardVerticalOffset={insets.top}
    >
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={leave} />
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {props.title}
        </Text>
      </View>
      <View style={styles.editor}>
        <NoteEditorDom
          ref={editor}
          text={text}
          onChange={save}
          onReady={() => Promise.resolve(setReady(true))}
          dom={{ style: { flex: 1, backgroundColor: color.groundWindow } }}
        />
        {/* The text at once, until the web view has it (MOB-07: a note opens with its screen). */}
        {!ready && (
          <Animated.View
            exiting={FadeOut.duration(duration.fast)}
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, styles.preview]}
          >
            <NotesPreview text={text} />
          </Animated.View>
        )}
      </View>
      {keyboard && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          style={styles.bar}
          contentContainerStyle={styles.barContent}
          accessibilityRole="toolbar"
          accessibilityLabel="Formatting"
        >
          {BAR.map((button) => (
            <Pressable
              key={button.command}
              accessibilityRole="button"
              accessibilityLabel={button.a11y}
              onPress={() => editor.current?.run(button.command)}
              style={({ pressed }) => [styles.barButton, pressed && styles.barButtonOn]}
            >
              <Text style={styles.barLabel}>{button.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.groundWindow },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 4,
    paddingRight: 20,
    paddingTop: 10,
  },
  title: {
    flex: 1,
    marginLeft: 6,
    fontFamily: font.semibold,
    fontSize: 17,
    color: color.textHighlight,
  },
  editor: { flex: 1, overflow: 'hidden' },
  preview: { backgroundColor: color.groundWindow, paddingHorizontal: 20, paddingTop: 8 },
  bar: {
    flexGrow: 0,
    height: 58,
    backgroundColor: color.groundCard,
    borderTopWidth: 1,
    borderTopColor: color.edgeCard,
  },
  barContent: { alignItems: 'center', paddingHorizontal: 6, gap: 2 },
  barButton: {
    minWidth: 44,
    height: 44,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  barButtonOn: { backgroundColor: color.groundTile },
  barLabel: { fontSize: 16, color: color.textBody, fontWeight: '600' },
});
