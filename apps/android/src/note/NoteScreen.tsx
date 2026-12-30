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
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { flintSystem } from '../../modules/flint-system';
import { SyncButton } from '../screens/Sync';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { isHere } from '../ui/look-again';
import { NotesPreview } from '../ui/NotesPreview';
import { placed, SpaceFolder } from '../ui/space-folder';
import { useWaiting } from '../ui/waiting';
import { Button, IconButton } from '../ui/parts';
import NoteEditorDom, {
  type LinkSettings,
  type NoteEditorHandle,
  type NotePlace,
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
  /** Where its attachments are: a space's folder, or empty (`linkFolder`). */
  readonly folder: string;
  readonly mono: boolean;
  readonly readOnly: boolean;
  /** The line it opens at, from 0 (MOB-14); null: its top. */
  readonly line: number | null;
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
  /** Where it was left (D-218), and where it is now. */
  readonly place: NotePlace | null;
  readonly onPlace: (place: NotePlace | null) => void;
  /** Its name can be typed in place: why one can't be used, and the renaming. */
  readonly naming?: {
    readonly untitled: boolean;
    readonly check: (name: string) => string | null;
    readonly rename: (name: string) => Promise<boolean>;
  };
  readonly onTyping: () => void;
  readonly onMore?: () => void;
  /** NOTE-11: a locked note, closed: no text, and how it opens. */
  readonly closed?: {
    /** The phone has no screen lock to ask for. */
    readonly none: boolean;
    /** Android is asking: only the title, so that nothing flashes before the text. */
    readonly waiting: boolean;
    readonly onOpen: () => void;
  };
  /** NOTE-11: a locked note, open now: closes it at once. */
  readonly onLockNow?: () => void;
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
  /** Find in the note (MOB-15): its bar is open. */
  readonly finding: boolean;
  readonly onFind: (on: boolean) => void;
  readonly onOpenFile: (link: string) => void;
  /** Asks for a photo or a file; its link, or null. */
  readonly onAttach: () => Promise<readonly string[]>;
}): ReactElement {
  const { links, finding } = props;
  const shown = props.session !== null;
  // Sliding out, it still has its name and buttons.
  const last = useRef(props.session);
  if (props.session) last.current = props.session;
  const session = props.session ?? last.current;
  const editor = useRef<NoteEditorHandle>(null);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const still = useReducedMotion();
  const [warm, setWarm] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [formats, setFormats] = useState('');
  const [found, setFound] = useState('');
  const [naming, setNaming] = useState(false);
  const [note, setNote] = useState<OpenNote | null>(null);
  /** The session the editor was given last. */
  const [opened, setOpened] = useState<string | null>(null);
  /** NOTE-11: the editor had another, locked note's text last: covered until it has this one's. */
  const [covered, setCovered] = useState(false);
  /** The locked note whose text the editor has. */
  const secret = useRef<string | null>(null);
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
    setNote({
      turn: turn.current,
      text,
      mono: next.mono,
      readOnly: next.readOnly,
      line: next.line,
      place: next.line === null ? next.place : null,
    });
    setFound('');
    setFormats('');
    setOpened(next.id);
    setCovered(secret.current !== null && secret.current !== next.id);
    secret.current = next.onLockNow ? next.id : null;
  }, []);

  // The text is read when a note opens; what the editor saves never comes back into it.
  const id = props.session?.id;
  // Locked while it is open.
  const locked = props.session?.onLockNow !== undefined;
  useEffect(() => {
    if (locked && id !== undefined) secret.current = id;
  }, [id, locked]);
  useEffect(() => {
    leaving.current = false;
    const next = latest.current.session;
    if (!next) {
      // A locked note was left: its text doesn't stay in the editor, out of sight or not.
      if (secret.current !== null) {
        turn.current += 1;
        setNote({
          turn: turn.current,
          text: '',
          mono: false,
          readOnly: true,
          line: null,
          place: null,
        });
      }
      return;
    }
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
  const text = props.session?.text;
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

  const endFind = useCallback((): void => {
    editor.current?.run('findEnd');
    latest.current.onFind(false);
  }, []);
  // Opened from the note's menu: the keyboard goes from the text to the bar's field.
  useEffect(() => {
    if (finding) editor.current?.run('blur');
  }, [finding]);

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
        if (latest.current.finding) endFind();
        else leave();
        return true;
      }),
    ];
    return () => {
      listeners.forEach((listener) => listener.remove());
      setKeyboard(false);
    };
  }, [endFind, id, leave]);

  const wifi = useWaiting(session?.folder ?? '', session !== null);
  const getFiles = useRef(wifi?.get);
  getFiles.current = wifi?.get;
  const here = useCallback(
    (link: string): string => placed(latest.current.session?.folder ?? '', link),
    [],
  );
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
      onPlace: (from: number, place: NotePlace | null): Promise<void> =>
        Promise.resolve(turns.current.get(from)?.session.onPlace(place)),
      onNaming: (on: boolean): Promise<void> => Promise.resolve(setNaming(on)),
      // As the text: a late name goes to the note it was typed in, never another.
      onCheckName: (from: number, name: string): Promise<string | null> =>
        Promise.resolve(turns.current.get(from)?.session.naming?.check(name) ?? null),
      onRename: (from: number, name: string): Promise<boolean> =>
        turns.current.get(from)?.session.naming?.rename(name) ?? Promise.resolve(false),
      onFormats: (now: string): Promise<void> => Promise.resolve(setFormats(now)),
      onFound: (count: string): Promise<void> => Promise.resolve(setFound(count)),
      onOpenLink: async (href: string): Promise<void> => {
        if (/^(https?|mailto|tel):/i.test(href)) await Linking.openURL(href).catch(() => undefined);
      },
      onOpenFile: (link: string): Promise<void> =>
        Promise.resolve(latest.current.onOpenFile(here(link))),
      firstFrame: (link: string): Promise<string | null> =>
        flintSystem.firstFrame(decodeURIComponent(here(link))).catch(() => null),
      isHere: (link: string): Promise<boolean> => isHere(here(link)),
      onGetFiles: (): Promise<void> => getFiles.current?.() ?? Promise.resolve(),
    }),
    [back, here, look, open],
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
  /** Over the editor while it hasn't got the note yet. */
  const cover = ((): 'closed' | 'text' | 'title' | null => {
    if (!session) return null;
    if (session.closed) return 'closed';
    if (note && opened === session.id && ready === note.turn) return null;
    // It opens where it was left, not at its top: the text there would be another one.
    const elsewhere = session.line !== null || session.place !== null;
    if (!elsewhere || covered) return 'text';
    return session.onLockNow ? 'title' : null;
  })();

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
        {finding ? (
          <FindBar
            found={found}
            onText={(words) => editor.current?.run('find', words)}
            onAgain={(way) => editor.current?.run(way)}
            onClose={endFind}
          />
        ) : (
          <Animated.View entering={FadeIn.duration(duration.base)} style={styles.header}>
            <IconButton icon="back" label="Back" size={22} onPress={leave} />
            <View style={styles.space} />
            {session?.ofTask && (
              <IconButton
                icon="search"
                label="Find in these notes"
                onPress={() => props.onFind(true)}
              />
            )}
            {session?.synced && (
              <SyncButton
                onPress={() => {
                  editor.current?.run('blur');
                  props.onSync();
                }}
              />
            )}
            {session?.onLockNow && (
              <Animated.View entering={FadeIn.duration(duration.base)}>
                <IconButton
                  icon="lockOpen"
                  label="Lock now"
                  onPress={() => {
                    editor.current?.run('blur');
                    session.onLockNow?.();
                  }}
                />
              </Animated.View>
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
          </Animated.View>
        )}
        <View style={styles.screen}>
          {warm && (
            <NoteEditorDom
              ref={editor}
              root={`${flintSystem.root}/${session?.folder ?? ''}`}
              filesWait={wifi?.what ?? null}
              filesShare={wifi?.share ?? null}
              note={note}
              title={session?.title ?? ''}
              ofTask={session?.ofTask ?? false}
              naming={
                session?.naming && !session.readOnly
                  ? session.naming.untitled
                    ? 'untitled'
                    : 'yes'
                  : 'no'
              }
              outside={outside}
              device={props.device}
              links={links}
              dom={dom}
              {...calls}
            />
          )}
          {/* Until the web view has it: the text at once, or the locked page (NOTE-11). It is one page
              for both, so that only the text is added when a locked note opens. */}
          {session && cover && (
            <Animated.View
              exiting={FadeOut.duration(duration.fast)}
              pointerEvents={cover === 'closed' ? 'auto' : 'none'}
              style={[StyleSheet.absoluteFill, styles.preview]}
            >
              <Text style={[styles.title, session.ofTask && styles.titleTask]}>
                {session.title}
              </Text>
              {cover === 'text' && (
                <SpaceFolder.Provider value={session.folder}>
                  <NotesPreview
                    text={note && opened === session.id ? note.text : session.text}
                    page
                  />
                </SpaceFolder.Provider>
              )}
              {session.closed && !session.closed.waiting && (
                <Animated.View entering={FadeIn.duration(duration.base)} style={styles.closed}>
                  <View style={styles.pad}>
                    <Icon name="lock" size={24} color={color.textHeadingSoft} />
                  </View>
                  <Text style={styles.closedText}>
                    {session.closed.none
                      ? 'Set up a screen lock to open this note here'
                      : 'This note is locked'}
                  </Text>
                  <View>
                    <Button
                      label={session.closed.none ? 'Open settings' : 'Unlock'}
                      primary={!session.closed.none}
                      onPress={session.closed.onOpen}
                    />
                  </View>
                </Animated.View>
              )}
            </Animated.View>
          )}
        </View>
        {keyboard && shown && session && !session.readOnly && !finding && !naming && (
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

/** MOB-15: find in the note, in place of its header: the words, which match it is, the next one. */
function FindBar(props: {
  readonly found: string;
  readonly onText: (words: string) => void;
  readonly onAgain: (way: 'findNext' | 'findPrevious') => void;
  readonly onClose: () => void;
}): ReactElement {
  const [words, setWords] = useState('');
  const { found, onAgain } = props;
  const none = found === '' || found === 'No matches';
  return (
    <Animated.View entering={FadeIn.duration(duration.base)} style={[styles.header, styles.find]}>
      <View style={styles.findBox}>
        <TextInput
          autoFocus
          accessibilityLabel="Find in this note"
          placeholder="Find in this note"
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          submitBehavior="submit"
          value={words}
          onChangeText={(text) => {
            setWords(text);
            props.onText(text);
          }}
          onSubmitEditing={() => {
            if (!none) onAgain('findNext');
          }}
          style={styles.findField}
        />
        <Text accessibilityLiveRegion="polite" style={styles.findCount}>
          {found}
        </Text>
      </View>
      <IconButton icon="up" label="Previous match" onPress={() => onAgain('findPrevious')} />
      <IconButton icon="down" label="Next match" onPress={() => onAgain('findNext')} />
      <IconButton icon="close" label="Close find" size={18} onPress={props.onClose} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  closed: {
    flex: 1,
    marginTop: 16,
    marginBottom: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  pad: {
    width: 54,
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 17,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  closedText: { fontFamily: font.regular, fontSize: 16, color: color.textSecondary },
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
  find: { paddingLeft: 16 },
  findBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    paddingHorizontal: 14,
    borderRadius: radius.bar,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  findField: {
    flex: 1,
    height: 44,
    padding: 0,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.textPrimary,
  },
  findCount: { fontFamily: font.mono, fontSize: 12, color: color.textMuted },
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
