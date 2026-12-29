/**
 * A note, or a task's notes, on the phone (MOB-07): the header, the editor (one web view kept warm,
 * NoteEditorDom) and the native keyboard bar, which rides on the keyboard. The screen is always
 * there, out of sight while no note is open; opening one slides it in with the text already showing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  AppState,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Easing,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { flintSystem } from '../../modules/flint-system';
import { SyncButton } from '../screens/Sync';
import { color, duration, font, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { NotesPreview } from '../ui/NotesPreview';
import { IconButton } from '../ui/parts';
import NoteEditorDom, {
  type LinkSettings,
  type NoteEditorHandle,
  type OpenNote,
  type OutsideText,
  type SaveMoment,
} from './NoteEditorDom';

/** Leaving waits this long for the editor's last words; a web view that hangs can't keep the user. */
const LEAVE_MS = 1_000;
/** The editor's web view starts once the first screen is up, so it never slows that down. */
const WARM_AFTER_MS = 800;

/** What is open: a note or a task's notes. */
export interface NoteSession {
  /** Names it: another one opens the editor anew. */
  readonly id: string;
  readonly title: string;
  /** The notes of a task: its title above them. */
  readonly ofTask: boolean;
  /** It syncs: the cloud in the header (MOB-07). */
  readonly synced: boolean;
  readonly text: string;
  readonly mono: boolean;
  readonly readOnly: boolean;
  /**
   * Saves it over `base`, the text the editor started from. What is stored then (a task's notes
   * lose the spaces around them), 'merged' with another device's change, or null: not saved (yet).
   */
  readonly onSave: (
    text: string,
    moment: SaveMoment,
    base: string,
  ) => Promise<{ readonly stored: string } | 'merged' | null>;
  /** What it is now; null when it is gone. */
  readonly current: () => string | null;
  readonly onTyping: () => void;
  readonly onMore?: () => void;
}

/** The keyboard bar's buttons (D-165 Q3, mockup 14). */
const BAR: readonly {
  readonly icon: IconName;
  readonly command: string;
  readonly label: string;
}[] = [
  { icon: 'checklist', command: 'task', label: 'Checklist' },
  { icon: 'bullets', command: 'bullet', label: 'Bulleted list' },
  { icon: 'numbers', command: 'number', label: 'Numbered list' },
  { icon: 'indent', command: 'indent', label: 'Indent' },
  { icon: 'outdent', command: 'outdent', label: 'Outdent' },
  { icon: 'heading', command: 'h2', label: 'Heading' },
  { icon: 'bold', command: 'bold', label: 'Bold' },
  { icon: 'image', command: 'attach', label: 'Photo or file' },
];

export function NoteScreen(props: {
  readonly session: NoteSession | null;
  readonly links: LinkSettings;
  readonly device: string;
  readonly onBack: () => void;
  readonly onSync: () => void;
  readonly onOpenFile: (link: string) => void;
  /** Asks for a photo or a file; its link, or null. */
  readonly onAttach: () => Promise<readonly string[]>;
}): ReactElement {
  const { session, links } = props;
  const editor = useRef<NoteEditorHandle>(null);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const still = useReducedMotion();
  const [warm, setWarm] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [formats, setFormats] = useState('');
  const [note, setNote] = useState<OpenNote | null>(null);
  const [ready, setReady] = useState(0);
  const latest = useRef(props);
  latest.current = props;
  /** The session a turn belongs to: a late answer is saved to its own note, never another. */
  const turns = useRef(
    new Map<number, { readonly session: NoteSession; base: string; stored: string | null }>(),
  );
  const [outside, setOutside] = useState<OutsideText | null>(null);
  const turn = useRef(0);
  const leaving = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setWarm(true), WARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  const open = useCallback((next: NoteSession, text: string): void => {
    turn.current += 1;
    turns.current.set(turn.current, { session: next, base: text, stored: text });
    for (const old of turns.current.keys()) if (old < turn.current - 4) turns.current.delete(old);
    setNote({ turn: turn.current, text, mono: next.mono, readOnly: next.readOnly });
    setFormats('');
  }, []);

  // The text is read when a note opens; what the editor saves never comes back into it.
  const id = session?.id;
  useEffect(() => {
    leaving.current = false;
    const next = latest.current.session;
    if (!next) return;
    setWarm(true);
    open(next, next.text);
  }, [id, open]);

  /** The open note is something else than its editor has: a sync wrote it, or a save was merged. */
  const look = useCallback((): void => {
    const open = turns.current.get(turn.current);
    if (!open || latest.current.session?.id !== open.session.id) return;
    const text = open.session.current();
    if (text !== null && text !== open.stored)
      setOutside({ turn: turn.current, from: open.base, text });
  }, []);
  const text = session?.text;
  useEffect(look, [text, look]);

  const back = useCallback((): void => {
    if (!leaving.current) return;
    leaving.current = false;
    latest.current.onBack();
  }, []);
  const leave = useCallback((): void => {
    if (leaving.current) return;
    leaving.current = true;
    Keyboard.dismiss();
    editor.current?.run('flush', 'leaving');
    setTimeout(back, LEAVE_MS);
  }, [back]);

  useEffect(() => {
    if (id === undefined) return undefined;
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
    return () => {
      listeners.forEach((listener) => listener.remove());
      setKeyboard(false);
    };
  }, [id, leave]);

  // Stable, so the editor is told only of what changed.
  const calls = useMemo(
    () => ({
      onChange: async (from: number, text: string, moment: SaveMoment): Promise<void> => {
        const open = turns.current.get(from);
        const saved = await open?.session.onSave(text, moment, open.base);
        if (open && saved) {
          open.base = text;
          open.stored = saved === 'merged' ? null : saved.stored;
          look();
        }
        if (moment === 'leaving' && from === turn.current) back();
      },
      // Started, or started again after Android took its memory: with what was saved last.
      onStart: (): Promise<void> => {
        const now = latest.current.session;
        if (now && turn.current > 0) open(now, now.text);
        return Promise.resolve();
      },
      onTyping: (from: number): Promise<void> =>
        Promise.resolve(turns.current.get(from)?.session.onTyping()),
      onTook: (from: number, text: string): Promise<void> => {
        const open = turns.current.get(from);
        if (open) open.base = open.stored = text;
        // Changed once more meanwhile.
        look();
        return Promise.resolve();
      },
      onReady: (from: number): Promise<void> => {
        setReady(from);
        // A new note is there to be written in (NOTE-08).
        const open = turns.current.get(from);
        if (from === turn.current && open?.base.trim() === '' && !open.session.readOnly)
          editor.current?.run('focus');
        return Promise.resolve();
      },
      onFocused: async (): Promise<void> => {
        await flintSystem.showEditorKeyboard().catch(() => false);
      },
      onFormats: (now: string): Promise<void> => Promise.resolve(setFormats(now)),
      onOpenLink: async (href: string): Promise<void> => {
        if (/^(https?|mailto|tel):/i.test(href)) await Linking.openURL(href).catch(() => undefined);
      },
      onOpenFile: (link: string): Promise<void> => Promise.resolve(latest.current.onOpenFile(link)),
      firstFrame: (link: string): Promise<string | null> =>
        flintSystem.firstFrame(decodeURIComponent(link)).catch(() => null),
    }),
    [back, look, open],
  );
  const dom = useMemo(
    () =>
      ({
        style: { flex: 1, backgroundColor: color.groundWindow },
        overScrollMode: 'never',
      }) as const,
    [],
  );

  const press = (command: string): void => {
    if (command !== 'attach') {
      editor.current?.run(command);
      return;
    }
    // The keyboard is the page's, not a field's of React Native: it would cover the menu.
    editor.current?.run('blur');
    void latest.current.onAttach().then((added) => {
      for (const link of added) editor.current?.run('insert', `![](${link})`);
    });
  };

  const shown = session !== null;
  const slide = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: withTiming(shown ? 0 : width, {
          duration: still ? 0 : shown ? duration.page : duration.state,
          easing: Easing.out(Easing.cubic),
        }),
      },
    ],
  }));
  const on = new Set(formats.split(' '));

  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[styles.over, { top: insets.top, paddingBottom: insets.bottom }, slide]}
    >
      <KeyboardAvoidingView
        style={styles.screen}
        behavior="padding"
        // The screen starts under the status bar; the keyboard is measured from the top.
        keyboardVerticalOffset={insets.top}
      >
        <View style={styles.header}>
          <IconButton icon="back" label="Back" size={22} onPress={leave} />
          <View style={styles.space} />
          {session?.synced && (
            <SyncButton
              onPress={() => {
                editor.current?.run('blur');
                props.onSync();
              }}
            />
          )}
          {session?.onMore && (
            <IconButton
              icon="more"
              label="More"
              onPress={() => {
                // The menu may rename or delete it: what was typed is saved first.
                editor.current?.run('flush', 'away');
                editor.current?.run('blur');
                session.onMore?.();
              }}
            />
          )}
        </View>
        <View style={styles.screen}>
          {warm && (
            <NoteEditorDom
              ref={editor}
              root={flintSystem.root}
              note={note}
              title={session?.title ?? ''}
              ofTask={session?.ofTask ?? false}
              outside={outside}
              device={props.device}
              links={links}
              dom={dom}
              {...calls}
            />
          )}
          {/* The text at once, until the web view has it. */}
          {session && note && ready !== note.turn && (
            <Animated.View
              exiting={FadeOut.duration(duration.fast)}
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, styles.preview]}
            >
              <Text style={[styles.title, session.ofTask && styles.titleTask]}>
                {session.title}
              </Text>
              <NotesPreview text={note.text} />
            </Animated.View>
          )}
        </View>
        {keyboard && session && !session.readOnly && (
          <View style={styles.bar} accessibilityRole="toolbar" accessibilityLabel="Formatting">
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="always"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.barContent}
            >
              {BAR.map((button) => (
                <Pressable
                  key={button.command}
                  accessibilityRole="button"
                  accessibilityLabel={button.label}
                  accessibilityState={{ selected: on.has(button.command) }}
                  onPress={() => press(button.command)}
                  style={({ pressed }) => [
                    styles.barButton,
                    (pressed || on.has(button.command)) && styles.barButtonOn,
                  ]}
                >
                  <Icon
                    name={button.icon}
                    color={on.has(button.command) ? color.textHighlight : color.textIcon}
                  />
                </Pressable>
              ))}
              <View style={styles.barLine} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Undo"
                accessibilityHint="Hold to redo"
                accessibilityActions={[{ name: 'longpress', label: 'Redo' }]}
                onAccessibilityAction={() => press('redo')}
                onPress={() => press('undo')}
                onLongPress={() => press('redo')}
                style={({ pressed }) => [styles.barButton, pressed && styles.barButtonOn]}
              >
                <Icon name="undo" />
              </Pressable>
            </ScrollView>
          </View>
        )}
      </KeyboardAvoidingView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  over: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.groundWindow,
  },
  screen: { flex: 1, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingTop: 10,
  },
  space: { flex: 1 },
  title: {
    marginTop: 9.6,
    marginBottom: 11.6,
    fontFamily: font.bold,
    fontSize: size.title,
    lineHeight: 33.6,
    letterSpacing: -0.7,
    color: color.textHeadingSoft,
  },
  titleTask: {
    marginBottom: 14,
    fontFamily: font.semibold,
    fontSize: 22,
    lineHeight: 28.6,
    letterSpacing: -0.22,
    color: color.textHighlight,
  },
  preview: { backgroundColor: color.groundWindow, paddingHorizontal: 22 },
  bar: {
    height: 58,
    backgroundColor: color.groundCard,
    borderTopWidth: 1,
    borderTopColor: color.edgeCard,
  },
  barContent: { alignItems: 'center', paddingHorizontal: 6, gap: 2 },
  barButton: {
    width: 44,
    height: 44,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barButtonOn: { backgroundColor: color.groundAction },
  barLine: { width: 1, height: 26, marginHorizontal: 2, backgroundColor: color.edgeFloat },
});
