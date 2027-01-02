import { PERSONAL_SPACE } from '@flint/core/spaces';
/**
 * Flint for Android (D-165, docs/02 §13, mockups 14 and 22): the bottom bar with Today, Inbox, Lists,
 * Notes and Settings (MOB-01, MOB-19), the screens that slide in over it, and the sheets that rise
 * over those.
 */
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { setBuiltInLinksOff, setLinkPatterns } from '@flint/core/links';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  allowNotifications,
  canScheduleExact,
  openExactAlarmSettings,
  takeOpenedReminder,
} from '../modules/flint-reminders';
import { keepSpot, spotOf, appState, rememberList, rememberPlace, saveAppState } from './app-state';
import { FlintProvider, tick, useFlint } from './flint';
import { flintSystem, type Launch } from '../modules/flint-system';
import { pickAttachments } from './attachments';
import type { LinkSettings } from './note/NoteEditorDom';
import { NoteScreen, type NoteSession } from './note/NoteScreen';
import { askToUnlock, useLockedNote } from './note/useLockedNote';
import { Capture } from './screens/Capture';
import { Lists } from './screens/Lists';
import { Notes } from './screens/Notes';
import { FirstUse } from './screens/FirstUse';
import { QuickButton, QuickCapture } from './screens/QuickCapture';
import { Search } from './screens/Search';
import { LinkPatterns, saveSnooze, Settings, SNOOZES } from './screens/Settings';
import { Share } from './screens/Share';
import { Triage, type TriageMemory } from './screens/Triage';
import { NewSheet, type NewKind } from './screens/NewSheet';
import { ChoiceSheet, MoveSheet, NameSheet, PrioritySheet, ReminderSheet } from './screens/Sheets';
import { TaskDetails, type Picker } from './screens/TaskDetails';
import { TaskList } from './screens/TaskList';
import {
  ChooseSync,
  ConnectSheet,
  StopSyncSheet,
  SwitchSheet,
  MobileSheet,
  SyncSheet,
  WhatSyncsSheet,
} from './screens/Sync';
import { Today } from './screens/Today';
import { AccountSheet, SpaceSheet } from './screens/Accounts';
import { JoinSheet } from './screens/Join';
import { LeaveSheet } from './screens/Leave';
import { HostSheet, InvitePage, NewSpace, SendSheet, type Invited } from './screens/NewSpace';
import type { LeaveKeep } from './spaces/spaces';
import {
  EndedNotice,
  MoveQuestion,
  MoveToSpaceSheet,
  SpacesSheet,
  useDeleteText,
} from './screens/Spaces';
import { Trash } from './screens/Trash';
import { color, duration, font } from './theme';
import { Icon, type IconName } from './ui/icons';
import { AddMenu, type Making } from './ui/AddMenu';
import { GetStarted } from './ui/GetStarted';
import { AddButton, Button } from './ui/parts';
import { Held } from './ui/Held';
import { Come, usePresence } from './ui/presence';
import { linkFolder } from './ui/space-folder';
import { Sheet, SheetRow, SheetTurn, type SheetTurnValue } from './ui/Sheet';
import type { RowActions } from './ui/TaskRow';
import type { GroupSummary } from './ui/ListLines';
import { TabPage, useTabMotion, type TabMotion } from './ui/TabPage';
import { UndoBar } from './ui/UndoBar';
import { Viewer } from './ui/Viewer';
import { fileName, fileType } from './workspace/note-blocks';
import type { ListsSort, ListSummary, TaskRow, TaskSort } from './workspace/views';
import { DRIVE_NAMES } from './sync/service';
import { typingIn } from './sync/typing';
import { NEW_GUIDE, type Guide } from './workspace/guide';
import { isUntitled, shownName } from './workspace/names';
import { INBOX, type Done, type Workspace } from './workspace/workspace';

type Tab = 'today' | 'inbox' | 'lists' | 'notes' | 'settings';
type Route =
  | { readonly kind: 'list'; readonly id: string }
  /** `line`: a line the search found, from 0 (MOB-14). */
  | { readonly kind: 'note'; readonly id: string; readonly line?: number }
  | { readonly kind: 'task' | 'body'; readonly key: string }
  /** `before`: who was in it before it ended, filled in (Share again). */
  | { readonly kind: 'invite'; readonly id: string; readonly before?: readonly string[] }
  | { readonly kind: 'quick' | 'quickButton' }
  | { readonly kind: 'trash' | 'search' | 'links' | 'chooseSync' | 'triage' | 'newSpace' };
type Named = Pick<ListSummary, 'id' | 'name' | 'mode'>;
interface TempSort {
  readonly listId: string;
  readonly by: TaskSort;
}
type SheetState =
  /** `pinned`: from Today (MOB-14). */
  | {
      readonly kind: 'capture';
      readonly listId: string;
      readonly pinned?: boolean;
      /** It starts with the camera (MOB-22). */
      readonly photo?: boolean;
    }
  | { readonly kind: Picker; readonly task: TaskRow }
  /** For all the selected tasks (MOB-17). */
  | {
      readonly kind: 'moveMany' | 'priorityMany';
      readonly listId: string;
      readonly keys: readonly string[];
    }
  | { readonly kind: 'new'; readonly making: NewKind }
  /** For all the marked lists and notes (MOB-19). */
  | { readonly kind: 'groupMany'; readonly ids: readonly string[] }
  | {
      readonly kind: 'list';
      readonly list: Named;
      readonly group: string | null;
      readonly fromRow?: boolean;
    }
  | { readonly kind: 'rename'; readonly list: Named }
  | { readonly kind: 'group'; readonly group: GroupSummary }
  | { readonly kind: 'renameGroup'; readonly group: GroupSummary }
  | { readonly kind: 'newGroup'; readonly listId: string }
  | { readonly kind: 'newGroupMany'; readonly ids: readonly string[] }
  | { readonly kind: 'toGroup'; readonly list: Named; readonly group: string | null }
  /** Into another space (SPACE-07); with `to`, the question before others get it. */
  | { readonly kind: 'toSpace'; readonly list: Named; readonly to?: string }
  | { readonly kind: 'sortTasks'; readonly listId: string }
  /** `cards`: notes by month, which have no order of one's own (MOB-18). */
  | { readonly kind: 'sortLists'; readonly of: 'lists' | 'notes'; readonly cards?: boolean }
  | { readonly kind: 'allow' }
  | { readonly kind: 'asleep' }
  /** What a lock is, and isn't, the first time on this phone (NOTE-11). */
  | { readonly kind: 'lock'; readonly name: string; readonly onLock: () => void }
  | { readonly kind: 'snooze' }
  | { readonly kind: 'sync' }
  /** The switcher on Lists and Notes (SPACE-11). */
  | { readonly kind: 'spaces' }
  /** An invite link that opened Flint, or (null) one to paste (SPACE-06). */
  | { readonly kind: 'join'; readonly link: string | null }
  /** Null: another one (SPACE-10). */
  /** `host`: a space that is waiting for it (`hostSpace`). */
  | { readonly kind: 'account'; readonly key: string | null; readonly host?: string }
  | { readonly kind: 'space'; readonly id: string }
  | { readonly kind: 'leaveSpace'; readonly id: string; readonly keep?: LeaveKeep }
  /** An account for a space that is only here (SPACE-05, SPACE-08). */
  | { readonly kind: 'hostSpace'; readonly id: string; readonly account?: string }
  | { readonly kind: 'renameSpace'; readonly id: string }
  /** People were invited: the link goes out next. */
  | { readonly kind: 'sendInvite'; readonly invited: Invited }
  /** What syncs on mobile data (D-224 Q3). */
  | { readonly kind: 'mobileData' }
  | { readonly kind: 'connect' }
  | { readonly kind: 'switchPlace' }
  | { readonly kind: 'whatSyncs' }
  | {
      readonly kind: 'stopSync';
      readonly id: string;
      readonly name: string;
      readonly lists?: number;
    }
  | { readonly kind: 'share'; readonly shared: Extract<Launch, { kind: 'share' }> }
  | { readonly kind: 'attach'; readonly done: (links: readonly string[]) => void };

/** A task line in a text, as the format reads it (docs/04 §3). */
const CHECKBOX = /^\s*[-*+] \[[ xX]\]/m;

export function App(): ReactElement {
  return (
    <GestureHandlerRootView style={styles.window}>
      <SafeAreaProvider>
        <StatusBar barStyle="light-content" />
        <FlintProvider onProblem={(message) => <Problem message={message} />}>
          <Main />
        </FlintProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Problem(props: { readonly message: string }): ReactElement {
  return (
    <View style={styles.problem}>
      <Text style={styles.problemTitle}>Flint couldn’t open your notes</Text>
      <Text style={styles.problemText}>
        Nothing was changed. Close Flint and open it again; if it stays this way, this is what went
        wrong: {props.message}
      </Text>
    </View>
  );
}

function Main(): ReactElement {
  const { workspace, sync, syncView, now, act, say, space, showSpace } = useFlint();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>(() => appState().tab ?? 'today');
  const [stack, setStack] = useState<readonly Route[]>([]);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [tempSort, setTempSort] = useState<TempSort | null>(null);
  const [listsSort, setListsSort] = useState<ListsSort>(() => appState().listsSort ?? 'manual');

  const [links, setLinks] = useState<LinkSettings>(() => ({
    patterns: appState().linkPatterns ?? [],
    builtInOff: appState().builtInLinksOff ?? [],
  }));
  const [mono, setMono] = useState<readonly string[]>(() => appState().monoNotes ?? []);
  const [snooze, setSnooze] = useState(() => appState().snoozeMinutes ?? 15);
  const [picture, setPicture] = useState<string | null>(null);
  /**
   * What is marked in the edit mode of the tab or list on screen: tasks, or lists and notes (MOB-17,
   * MOB-19). Null while not editing.
   */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const selecting = selected !== null;
  /** The + menu is open. */
  const [adding, setAdding] = useState(false);
  const closeAdding = useCallback(() => setAdding(false), []);
  /** Where Triage was left, while Flint runs (MOB-16). */
  const [triaged, setTriaged] = useState<TriageMemory | null>(null);
  /** Find's bar is open in the note on top (MOB-15). */
  const [finding, setFinding] = useState(false);
  const [hint, setHint] = useState(() => !(appState().swiped ?? false));
  const [started, setStarted] = useState(() => appState().started ?? false);
  const [guide, setGuide] = useState<Guide | null>(() => appState().guide ?? null);
  /** How often it was asked for in Settings: then it opens, whatever Inbox has. */
  const [guideAsked, setGuideAsked] = useState(0);
  const keepGuide = useCallback((next: Guide): void => {
    setGuide(next);
    saveAppState({ guide: next });
  }, []);
  // The rows and previews outside the editor read the patterns from core (NOTE-07).
  useMemo(() => {
    setLinkPatterns(links.patterns);
    setBuiltInLinksOff(links.builtInOff);
  }, [links]);

  /** A note without Flint's header gets its ID on the first save (D-23), while it is open. */
  const noteIds = useRef(new Map<string, string>());

  const push = useCallback((route: Route) => {
    // Search's keyboard would stay over the note it found.
    Keyboard.dismiss();
    // Tapped twice, it opens once.
    setStack((before) => (sameRoute(before.at(-1), route) ? before : [...before, route]));
  }, []);
  const pop = useCallback(() => setStack((before) => before.slice(0, -1)), []);
  const close = useCallback(() => setSheet(null), []);
  // The other pages are made once the first one is up, so that the first change is quick too.
  const [pages, setPages] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => startTransition(() => setPages(true)), PAGES_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const [motion, show] = useTabMotion(tabAt(tab));
  // A page that isn't made yet shows once it is.
  useLayoutEffect(() => show(tabAt(tab)), [show, tab]);
  const choose = (next: Tab): void => {
    if (pages) show(tabAt(next));
    setPages(true);
    setTab(next);
    // Flint doesn't open on its settings.
    if (next !== 'settings') saveAppState({ tab: next });
  };
  const openSettings = (): void => {
    setStack([]);
    choose('settings');
  };

  // Android asks the newest listener first. This one is added once, before any screen's or sheet's
  // own, so an open note is asked first and can save what was typed last.
  const depth = useRef(0);
  useEffect(() => {
    depth.current = stack.length;
  }, [stack.length]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (depth.current === 0) return false;
      pop();
      return true;
    });
    return () => back.remove();
  }, [pop]);

  const openFile = useCallback(
    (link: string): void => {
      const type = fileType(link);
      if (type === 'away') say('That file is on a PC, not on this phone');
      else if (type === 'image') setPicture(link);
      else
        flintSystem.open(decodeURIComponent(link)).catch(() => say('That file couldn’t be opened'));
    },
    [say],
  );

  /** A tap on a widget (MOB-22): what it shows, over nothing else. */
  const fromHomeScreen = useCallback(
    (what: Extract<Launch, { kind: 'open' }>['what'], id: string): void => {
      if (what === 'photo') {
        setSheet({ kind: 'capture', listId: INBOX, photo: true });
        return;
      }
      setSelected(null);
      setSheet(null);
      const task = what === 'task' ? workspace.task(id, new Date()) : null;
      const list = what === 'list' && id !== INBOX && workspace.list(id, new Date());
      setStack(task ? [{ kind: 'task', key: task.key }] : list ? [{ kind: 'list', id }] : []);
      if (!task && !list) setTab(what === 'list' ? 'inbox' : 'today');
    },
    [workspace],
  );

  // Tapping a reminder's notification opens its task; Later… its times too (REM-04, MOB-08).
  useEffect(() => {
    const look = (): void => {
      // Another app's share (MOB-03), or a widget (MOB-22): over whatever is open.
      const launch = flintSystem.takeLaunch();
      if (launch?.kind === 'open') fromHomeScreen(launch.what, launch.id);
      else if (launch?.kind === 'join') setSheet({ kind: 'join', link: launch.link });
      else if (launch) setSheet({ kind: 'share', shared: launch });
      const opened = takeOpenedReminder();
      const task = opened && workspace.task(opened.id, new Date());
      if (!task) return;
      setStack([{ kind: 'task', key: task.key }]);
      setSheet(opened.later ? { kind: 'reminder', task } : null);
    };
    look();
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') look();
    });
    return () => state.remove();
  }, [fromHomeScreen, workspace]);

  // Just connected: what should sync? (D-161); asked again in Settings until it is answered.
  const { phase } = syncView;
  const phaseBefore = useRef(phase);
  useEffect(() => {
    if (phase === 'setup' && phaseBefore.current === 'signing-in') setSheet({ kind: 'whatSyncs' });
    phaseBefore.current = phase;
  }, [phase]);

  /** What syncs is being chosen: Android’s questions below wait until that is done. */
  const choosing = stack.some(({ kind }) => kind === 'chooseSync');
  // The first reminder: Android's two permissions, explained once (MOB-08); after that in Settings.
  const ringing = workspace.reminders(now).length > 0;
  useEffect(() => {
    if (!started || !ringing || choosing || appState().askedReminders) return;
    setSheet((open) => open ?? { kind: 'allow' });
  }, [choosing, ringing, sheet, started]);

  // Sync is set up: may it go on while the phone sleeps? (MOB-13) Once.
  const syncs = started && syncView.email !== null && syncView.mode !== null;
  useEffect(() => {
    if (!syncs || choosing || appState().askedAsleep || flintSystem.worksAsleep()) return;
    setSheet((open) => open ?? { kind: 'asleep' });
  }, [choosing, sheet, syncs]);

  const actions = useMemo<RowActions>(
    () => ({
      open: (task) => {
        rememberPlace(`task:${task.key}`);
        push({ kind: 'task', key: task.key });
      },
      toggle: (task) => void act((flint, at) => flint.setDone(task.key, !task.done, at)),
      move: (task) => setSheet({ kind: 'move', task }),
      remove: (task) => void act((flint, at) => flint.deleteTask(task.key, at)),
      menu: (task) => setSheet({ kind: 'menu', task }),
      swiped: () => {
        if (appState().swiped) return;
        saveAppState({ swiped: true });
        setHint(false);
      },
    }),
    [act, push],
  );
  const openList = (list: Pick<ListSummary, 'id' | 'mode'>, line: number | null = null): void => {
    // "No longer synced" was seen.
    if (syncView.notices.includes(list.id)) void sync.dismissNotice(list.id);
    rememberPlace(`list:${list.id}`);
    push(
      list.mode === 'note'
        ? { kind: 'note', id: list.id, ...(line !== null && { line }) }
        : { kind: 'list', id: list.id },
    );
  };

  const top = stack.at(-1);
  const { width } = useWindowDimensions();
  /** The screens over the tabs, with the one that is sliding out. */
  const layers = usePresence(
    stack.flatMap((route, index) =>
      // Shown by the one editor that is always there.
      route.kind === 'note' || route.kind === 'body'
        ? []
        : [
            {
              id: `${index}:${route.kind}:${'id' in route ? route.id : 'key' in route ? route.key : ''}`,
              route,
            },
          ],
    ),
  );
  /** The open sheet, with the one it took the place of. */
  const sheets = usePresence(sheet ? [turnOf(sheet)] : []);
  /** The task list on screen. */
  const listOnTop =
    top === undefined ? (tab === 'inbox' ? INBOX : null) : top.kind === 'list' ? top.id : null;
  /** The tab on screen, with nothing over it. */
  const tabOnTop = top === undefined ? tab : null;
  /** What is marked there: tasks, or lists and notes. */
  const marksLists = tabOnTop === 'lists' || tabOnTop === 'notes';
  // Editing is for the tab or list it began in, and Android's back ends it first.
  useEffect(() => {
    setSelected(null);
    setAdding(false);
  }, [listOnTop, tabOnTop]);
  // Something else asked for a sheet: a share, the New task shortcut.
  useEffect(() => {
    if (sheet) setAdding(false);
  }, [sheet]);
  useEffect(() => {
    if (!selecting) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelected(null);
      return true;
    });
    return () => back.remove();
  }, [selecting]);
  /** The selected tasks that are still there: a sync may have taken one. */
  const selectedRows =
    selected && !marksLists
      ? [...selected].flatMap((key) => {
          const row = workspace.task(key, now);
          if (!row) return [];
          // Today's are pinned ones, from any list.
          const here = tabOnTop === 'today' ? row.pinned && !row.done : row.listId === listOnTop;
          return here ? [row] : [];
        })
      : [];
  /** The marked lists and notes that are still there, with how the PC orders them. */
  const listsNow = workspace.listsView('manual', space);
  const markedLists =
    selected && marksLists
      ? [
          ...listsNow.items.flatMap((item) => (item.kind === 'group' ? item.lists : [item.list])),
          ...listsNow.quick,
        ].filter(({ id }) => selected.has(id))
      : [];
  const shownSelected =
    selected &&
    new Set(marksLists ? markedLists.map(({ id }) => id) : selectedRows.map(({ key }) => key));
  const forSelected = (
    change: (flint: Workspace, keys: readonly string[], at: Date) => Promise<Done | null>,
    after: 'end' | 'stay',
  ): void => {
    const keys = selectedRows.map(({ key }) => key);
    void act((flint, at) => change(flint, keys, at)).then((done) => {
      if (done && after === 'end') setSelected(null);
    });
  };
  const noteOnTop =
    top?.kind === 'note' ? workspace.list(noteIds.current.get(top.id) ?? top.id, now) : null;
  const lock = useLockedNote({
    workspace,
    route: top?.kind === 'note' ? top : null,
    id: noteOnTop?.id ?? null,
    name: noteOnTop ? shownName(noteOnTop.name, now) : '',
    locked: noteOnTop?.locked,
    say,
  });
  // Closed, a picture of it isn't on screen either.
  const lockClosed = noteOnTop?.locked === 'closed';
  useEffect(() => {
    if (lockClosed) setPicture(null);
  }, [lockClosed]);
  /** Android's question, for what would show a closed note's text (NOTE-11). */
  const allowed = async (list: Named): Promise<boolean> => {
    if (workspace.list(list.id, now)?.locked !== 'closed') return true;
    const answer = await askToUnlock(shownName(list.name, now));
    if (answer === 'none') say('Set up a screen lock on this phone first');
    return answer === 'verified';
  };
  /** Lock, or Remove lock (NOTE-11, MOB-21). */
  const lockList = (list: Named): void => {
    const on = !workspace.isLocked(list.id);
    const change = (): void =>
      void act(async (flint, at) => {
        // A file without Flint's header is known by its name (D-23): it gets an ID first.
        const text = list.id.startsWith('file:') ? flint.list(list.id, at)?.noteText : null;
        const id = typeof text === 'string' ? await flint.saveNote(list.id, text, at) : list.id;
        if (id !== list.id) noteIds.current.set(list.id, id);
        // On screen now: it stays open until it is left.
        if (on && noteOnTop?.id === list.id) flint.openLocked(id);
        const done = await flint.lockNote(id, on, at);
        if (!done) say('Flint can’t read which notes are locked');
        return done;
      });
    if (!on) void allowed(list).then((yes) => yes && change());
    else if (!flintSystem.hasScreenLock()) say('Set up a screen lock to lock notes on this phone');
    else if (appState().lockExplained) change();
    else setSheet({ kind: 'lock', name: shownName(list.name, now), onLock: change });
  };
  const session = ((): NoteSession | null => {
    if (top?.kind === 'note') {
      const id = noteIds.current.get(top.id) ?? top.id;
      const note = noteOnTop;
      if (note?.mode !== 'note') return null;
      if (note.locked === 'closed')
        return {
          id: `note:${top.id}:closed`,
          title: shownName(note.name, now),
          ofTask: false,
          synced: syncView.synced.includes(id),
          folder: '',
          text: '',
          mono: false,
          readOnly: true,
          line: null,
          place: null,
          onPlace: () => undefined,
          onMore: () => listMenu(id),
          current: () => null,
          onTyping: () => undefined,
          // Nothing of it is in the editor, so nothing is ever saved from there.
          onSave: () => Promise.resolve(null),
          closed: {
            none: lock.none,
            waiting: lock.waiting,
            onOpen: lock.none ? () => flintSystem.openLockSettings() : lock.unlock,
          },
        };
      const inside = note.locked === 'open' ? lock.touched : (): void => undefined;
      return {
        id: `note:${top.id}`,
        title: shownName(note.name, now),
        ...(note.locked === 'open' && { onLockNow: lock.lockNow }),
        ofTask: false,
        synced: syncView.synced.includes(id),
        folder: linkFolder(workspace.folderOf(id)),
        text: note.noteText ?? '',
        mono: mono.includes(id),
        readOnly: note.readOnly !== null,
        line: top.line ?? null,
        place: spotOf(id),
        onPlace: (place) => {
          inside();
          keepSpot(noteIds.current.get(top.id) ?? top.id, place);
        },
        naming: {
          untitled: isUntitled(note.name),
          check: (name) => workspace.nameProblem(name, id, workspace.spaceOf(id)),
          rename: async (name) => {
            const done = await act(async (flint, at) => {
              const known = noteIds.current.get(top.id) ?? top.id;
              // A file without Flint's header is known by its name (D-23): it gets an ID first, as
              // its first edit gives it one, so that the open note is found by it, also after Undo.
              const text = known.startsWith('file:') ? flint.list(known, at)?.noteText : null;
              const from = typeof text === 'string' ? await flint.saveNote(known, text, at) : known;
              noteIds.current.set(top.id, from);
              return flint.renameList(from, name);
            }).catch((problem: unknown) => {
              say(problem instanceof Error ? problem.message : 'That name can’t be used');
              return null;
            });
            return done !== null;
          },
        },
        onMore: () => listMenu(id),
        current: () => workspace.list(noteIds.current.get(top.id) ?? top.id, now)?.noteText ?? null,
        onTyping: () => {
          inside();
          typingIn(noteIds.current.get(top.id) ?? top.id);
        },
        onSave: async (text, _moment, base) => {
          let result: Awaited<ReturnType<NoteSession['onSave']>> = null;
          await act(async (flint, at) => {
            const known = noteIds.current.get(top.id) ?? top.id;
            let both = false;
            const over = { base, merged: () => void (both = true) };
            noteIds.current.set(top.id, await flint.saveNote(known, text, at, over));
            result = both ? 'merged' : { stored: text };
            return null;
          });
          return result;
        },
      };
    }
    if (top?.kind === 'body') {
      const task = workspace.task(top.key, now);
      if (!task) return null;
      return {
        id: `body:${top.key}`,
        title: task.title,
        ofTask: true,
        synced: false,
        folder: linkFolder(workspace.folderOf(task.listId)),
        text: task.body,
        mono: false,
        readOnly: false,
        line: null,
        place: spotOf(`body:${top.key}`),
        onPlace: (place) => keepSpot(`body:${top.key}`, place),
        current: () => workspace.task(top.key, now)?.body ?? null,
        onTyping: () => typingIn(workspace.locate(top.key)),
        onSave: async (text, moment, base) => {
          // A checkbox line becomes a subtask when it is saved (docs/04 §3): saved once, not at
          // every pause, and the editor doesn't stay open on a text that is no longer so.
          const subtasks = CHECKBOX.test(text);
          if (subtasks && moment === 'typing') return null;
          let result: Awaited<ReturnType<NoteSession['onSave']>> = null;
          await act(
            async (flint, at) => {
              let both = false;
              const over = { base, merged: () => void (both = true) };
              const done = await flint.setBody(top.key, text, at, over);
              result = both ? 'merged' : { stored: flint.task(top.key, at)?.body ?? text };
              return done;
            },
            { quiet: true },
          );
          if (subtasks && result && moment === 'away') pop();
          return result;
        },
      };
    }
    return null;
  })();
  // Another note, or none: find's bar was the last one's.
  const sessionId = session?.id;
  useEffect(() => setFinding(false), [sessionId]);
  /** A quick note written while a space is on screen: it is in your own notes, not there. */
  const quickAway = useRef<string | null>(null);
  const leaveNote = (): void => {
    pop();
    if (top?.kind !== 'note') return;
    const id = noteIds.current.get(top.id) ?? top.id;
    const away = quickAway.current === top.id;
    quickAway.current = null;
    void workspace.dropEmptyQuick(id).then(() => {
      if (!away || !workspace.has(id)) return;
      say('Your quick note is in Personal', {
        label: 'Show',
        run: () => {
          showSpace(PERSONAL_SPACE);
          choose('notes');
        },
      });
    });
  };
  const captureInto = top?.kind === 'list' ? top.id : INBOX;
  const canCapture = top === undefined || top.kind === 'list';
  const bar = 80 + insets.bottom;
  const bottom =
    (selecting ? SELECTION_BAR + insets.bottom : top === undefined ? bar : insets.bottom) + 14;
  // Over the bottom bar, or 30 px from the edge on a list's own screen (mockup 14).
  const addBottom = top === undefined ? bar + 18 : Math.max(30, insets.bottom + 6);

  const sorting = (
    listId: string,
  ): Pick<ComponentProps<typeof TaskList>, 'sort' | 'onSort' | 'onSortMenu'> => ({
    sort: tempSort?.listId === listId ? tempSort.by : null,
    onSort: (by) => setTempSort(by && { listId, by }),
    onSortMenu: () => setSheet({ kind: 'sortTasks', listId }),
  });
  const openSync = (): void => setSheet({ kind: 'sync' });
  const listsSync = (): void => (syncView.phase === 'disconnected' ? openSettings() : openSync());
  /** Lists or Notes show a space, not your own. */
  const inSpace = space !== PERSONAL_SPACE && (tab === 'lists' || tab === 'notes');
  /** + on Notes: a quick note straight away, the cursor in it (MOB-18, NOTE-08). */
  const writeNote = (): void =>
    void act((flint, at) => flint.newQuickNote(at), { quiet: true }).then((done) => {
      if (!done) return;
      if (inSpace) quickAway.current = done.listId;
      openList({ id: done.listId, mode: 'note' });
    });
  const make = (kind: Making): void => {
    setAdding(false);
    if (kind === 'quick') writeNote();
    else if (kind === 'task')
      setSheet({ kind: 'capture', listId: captureInto, pinned: tabOnTop === 'today' });
    else setSheet({ kind: 'new', making: kind });
  };
  const deleteText = useDeleteText();
  /** Several lists go to the Trash: asked first, as for one. */
  const deleteLists = (): void => {
    const ids = markedLists.map(({ id }) => id);
    const [one] = markedLists;
    const notes = markedLists.every(({ mode }) => mode === 'note');
    const what =
      one && ids.length === 1
        ? shownName(one.name, now)
        : `${ids.length} ${notes ? 'notes' : 'lists'}`;
    Alert.alert(`Delete ${what}?`, deleteText(ids, ids.length === 1), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setSelected(null);
          void act((flint, at) => flint.deleteLists(ids, at));
        },
      },
    ]);
  };
  const listMenu = (id: string): void => {
    const list = workspace.list(id, now);
    if (list) setSheet({ kind: 'list', list, group: null });
  };

  /** What can be done with all that is marked: one change each, one Undo. */
  const keys = selectedRows.map(({ key }) => key);
  const ids = markedLists.map(({ id }) => id);
  const allPinned = keys.length > 0 && selectedRows.every((row) => row.pinned);
  const allDone = keys.length > 0 && selectedRows.every((row) => row.done);
  // A quick note has no place in the order to move from.
  const inOrder = markedLists.filter(({ quick }) => !quick).map(({ id }) => id);
  const editActions: readonly EditAction[] = marksLists
    ? [
        {
          icon: 'folder',
          label: 'Move',
          off: inOrder.length === 0,
          onPress: () => setSheet({ kind: 'groupMany', ids: inOrder }),
        },
        {
          icon: 'copy',
          label: 'Duplicate',
          onPress: () =>
            void act((flint, at) => flint.duplicateLists(ids, at)).then(
              (done) => done && setSelected(null),
            ),
        },
        { icon: 'trash', label: 'Delete', onPress: deleteLists },
      ]
    : [
        {
          icon: 'folder',
          label: 'Move',
          onPress: () => setSheet({ kind: 'moveMany', listId: listOnTop ?? '', keys }),
        },
        {
          icon: 'check',
          label: allDone ? 'Reopen' : 'Done',
          onPress: () => {
            tick();
            forSelected((flint, all, at) => flint.toggleTasks(all, at), 'end');
          },
        },
        {
          icon: 'pin',
          label: allPinned || tabOnTop === 'today' ? 'Unpin' : 'Pin',
          onPress: () =>
            forSelected((flint, all, at) => flint.pinTasks(all, !allPinned, at), 'stay'),
        },
        {
          icon: 'flag',
          label: 'Priority',
          onPress: () => setSheet({ kind: 'priorityMany', listId: listOnTop ?? '', keys }),
        },
        {
          icon: 'trash',
          label: 'Delete',
          onPress: () => forSelected((flint, all, at) => flint.deleteTasks(all, at), 'end'),
        },
      ];

  const endedNotice = (
    <EndedNotice
      onLeave={(id, keep) => setSheet({ kind: 'leaveSpace', id, keep })}
      onHost={(id) => setSheet({ kind: 'hostSpace', id })}
    />
  );

  const screen = (route: Route): ReactElement | null => {
    switch (route.kind) {
      case 'list':
        return (
          <TaskList
            id={route.id}
            actions={actions}
            onBack={pop}
            onSync={openSync}
            onMore={() => listMenu(route.id)}
            selected={route.id === listOnTop ? shownSelected : null}
            onSelect={setSelected}
            {...sorting(route.id)}
          />
        );
      case 'task':
        return (
          <TaskDetails
            taskKey={route.key}
            onBack={pop}
            onNotes={() => push({ kind: 'body', key: route.key })}
            onPick={(kind, task) => setSheet({ kind, task })}
            onOpenFile={openFile}
            onOpen={actions.open}
          />
        );
      case 'chooseSync':
        return <ChooseSync onBack={pop} />;
      case 'newSpace':
        return (
          <NewSpace
            onBack={pop}
            onAccount={() => setSheet({ kind: 'account', key: null })}
            onDone={(invited) => {
              setStack([]);
              choose('lists');
              if (invited) setSheet({ kind: 'sendInvite', invited });
            }}
          />
        );
      case 'invite':
        return (
          <InvitePage
            id={route.id}
            before={route.before ?? []}
            onBack={pop}
            onDone={(invited) => {
              pop();
              setSheet({ kind: 'sendInvite', invited });
            }}
          />
        );
      case 'quick':
        return <QuickCapture onBack={pop} onButton={() => push({ kind: 'quickButton' })} />;
      case 'quickButton':
        return <QuickButton onBack={pop} />;
      case 'links':
        return (
          <LinkPatterns
            links={links}
            onBack={pop}
            onChange={(next) => {
              setLinks(next);
              saveAppState({ linkPatterns: next.patterns, builtInLinksOff: next.builtInOff });
            }}
          />
        );
      case 'search':
        return (
          <Search
            onBack={pop}
            onList={({ listId, mode, line }) => openList({ id: listId, mode }, line)}
            onTask={(key) => {
              rememberPlace(`task:${key}`);
              push({ kind: 'task', key });
            }}
          />
        );
      case 'trash':
        return <Trash onBack={pop} />;
      case 'triage':
        return (
          <Triage
            memory={triaged}
            onMemory={setTriaged}
            onClose={pop}
            onOpen={actions.open}
            onOpenFile={openFile}
          />
        );
      case 'note':
      case 'body':
        // Shown by the one editor that is always there.
        return null;
    }
  };

  return (
    <View style={[styles.window, { paddingTop: insets.top }]}>
      {/* Kept as a view, or TalkBack would still read the tab that a screen covers. */}
      <View
        collapsable={false}
        style={styles.window}
        importantForAccessibility={top ? 'no-hide-descendants' : 'auto'}
      >
        <View style={styles.window}>
          {(tab === 'today' || pages) && (
            <TabPage on={tab === 'today'} index={0} motion={motion}>
              <Today
                actions={actions}
                onSearch={() => push({ kind: 'search' })}
                onSync={openSync}
                onTime={(task) => setSheet({ kind: 'reminder', task })}
                selected={tabOnTop === 'today' ? shownSelected : null}
                onSelect={setSelected}
              />
            </TabPage>
          )}
          {(tab === 'inbox' || pages) && (
            <TabPage on={tab === 'inbox'} index={1} motion={motion}>
              <TaskList
                id={INBOX}
                actions={actions}
                hint={hint}
                guide={
                  <GetStarted
                    guide={guide}
                    asked={guideAsked}
                    onGuide={keepGuide}
                    hidden={selecting}
                    synced={syncView.email !== null}
                    tasks={(workspace.list(INBOX, now)?.open ?? 0) > 0}
                    onSync={() => setSheet({ kind: 'connect' })}
                    onCapture={() => setSheet({ kind: 'capture', listId: INBOX })}
                    onSpaces={() => {
                      choose('lists');
                      setSheet({ kind: 'spaces' });
                    }}
                  />
                }
                onTriage={() => push({ kind: 'triage' })}
                onSearch={() => push({ kind: 'search' })}
                onSync={openSync}
                onMore={() => listMenu(INBOX)}
                selected={top === undefined ? shownSelected : null}
                onSelect={setSelected}
                {...sorting(INBOX)}
              />
            </TabPage>
          )}
          {(tab === 'lists' || pages) && (
            <TabPage on={tab === 'lists'} index={2} motion={motion}>
              <Lists
                onOpen={openList}
                sort={listsSort}
                onSpaces={() => setSheet({ kind: 'spaces' })}
                onSpace={(id) => setSheet({ kind: 'space', id })}
                notice={endedNotice}
                onSort={() => setSheet({ kind: 'sortLists', of: 'lists' })}
                onSearch={() => push({ kind: 'search' })}
                onSync={listsSync}
                onMenu={(list, group) => setSheet({ kind: 'list', list, group, fromRow: true })}
                onGroupMenu={(group) => setSheet({ kind: 'group', group })}
                selected={tabOnTop === 'lists' ? shownSelected : null}
                onSelect={setSelected}
              />
            </TabPage>
          )}
          {(tab === 'notes' || pages) && (
            <TabPage on={tab === 'notes'} index={3} motion={motion}>
              <Notes
                onOpen={openList}
                sort={listsSort}
                onSpaces={() => setSheet({ kind: 'spaces' })}
                onSpace={(id) => setSheet({ kind: 'space', id })}
                notice={endedNotice}
                onSort={(cards) => setSheet({ kind: 'sortLists', of: 'notes', cards })}
                onSearch={() => push({ kind: 'search' })}
                onSync={listsSync}
                onMenu={(list, group) => setSheet({ kind: 'list', list, group, fromRow: true })}
                onGroupMenu={(group) => setSheet({ kind: 'group', group })}
                selected={tabOnTop === 'notes' ? shownSelected : null}
                onSelect={setSelected}
              />
            </TabPage>
          )}
          {(tab === 'settings' || pages) && (
            <TabPage on={tab === 'settings'} index={4} motion={motion}>
              <Settings
                on={tab === 'settings'}
                onTrash={() => push({ kind: 'trash' })}
                links={links}
                snooze={snooze}
                onLinks={() => push({ kind: 'links' })}
                onQuick={() => push({ kind: 'quick' })}
                onGuide={() => {
                  keepGuide(NEW_GUIDE);
                  setGuideAsked((times) => times + 1);
                  choose('inbox');
                }}
                onSnooze={() => setSheet({ kind: 'snooze' })}
                onAccount={(key) => setSheet({ kind: 'account', key })}
                onSpace={(id) => setSheet({ kind: 'space', id })}
                onNewSpace={() => push({ kind: 'newSpace' })}
                onJoin={() => setSheet({ kind: 'join', link: null })}
                onMobile={() => setSheet({ kind: 'mobileData' })}
                onConnect={() => setSheet({ kind: 'connect' })}
                onSwitchPlace={() => setSheet({ kind: 'switchPlace' })}
                onWhatSyncs={() => setSheet({ kind: 'whatSyncs' })}
                onChooseSync={() => push({ kind: 'chooseSync' })}
              />
            </TabPage>
          )}
        </View>
        <NavBar
          tab={tab}
          inbox={workspace.inboxOpen()}
          bottom={insets.bottom}
          motion={motion}
          onTab={choose}
        />
      </View>
      {layers.rows.map(({ item, on, fresh }) => (
        <Come
          key={item.id}
          on={on}
          fresh={fresh}
          way="right"
          far={width}
          front={item.route === top}
          onGone={() => layers.gone(item.id)}
          style={[styles.over, { top: insets.top, paddingBottom: insets.bottom }]}
        >
          <Held on={on}>{screen(item.route)}</Held>
        </Come>
      ))}
      <Come
        on={selecting}
        way="bottom"
        far={SELECTION_BAR + insets.bottom}
        style={styles.selectionPlace}
      >
        <SelectionBar
          bottom={insets.bottom}
          some={(shownSelected?.size ?? 0) > 0}
          actions={editActions}
        />
      </Come>
      <Come on={adding} way="dim" style={StyleSheet.absoluteFill}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close the menu"
          onPress={closeAdding}
          style={styles.scrim}
        />
      </Come>
      <Lifted bottom={addBottom} over={bottom + UNDO_HEIGHT + 18}>
        <AddMenu
          on={adding}
          inSpace={inSpace}
          foot={ADD_SIZE + 14}
          onMake={make}
          onClose={closeAdding}
        />
      </Lifted>
      <Lifted bottom={addBottom} over={bottom + UNDO_HEIGHT + 18}>
        <Come on={canCapture && !selecting} way="pop">
          <NotOnSettings motion={motion} onTabs={top === undefined} away={tabOnTop === 'settings'}>
            <AddButton open={adding} onPress={() => setAdding(!adding)} />
          </NotOnSettings>
        </Come>
      </Lifted>
      <NoteScreen
        session={session}
        links={links}
        device={workspace.device}
        finding={finding}
        onFind={setFinding}
        onBack={leaveNote}
        onSync={openSync}
        onOpenFile={openFile}
        onAttach={async () => {
          const links = await new Promise<readonly string[]>((done) =>
            setSheet({ kind: 'attach', done }),
          );
          // Into the space of the note, or of the task's list, before the text says it (SPACE-07).
          const home =
            top?.kind === 'note'
              ? (noteIds.current.get(top.id) ?? top.id)
              : top?.kind === 'body'
                ? workspace.locate(top.key)
                : null;
          return home === null ? links : workspace.filesFor(home, links);
        }}
      />
      <UndoBar bottom={bottom} />
      {sheets.rows.map(({ item, on }) => (
        <SheetTurn.Provider key={item.id} value={item.turn(on, sheets.gone)}>
          <Held on={on}>
            <Sheets
              sheet={item.sheet}
              onSheet={setSheet}
              onClose={close}
              openList={openList}
              onSettings={openSettings}
              onLists={() => {
                setStack([]);
                choose('lists');
              }}
              onChooseSync={() => push({ kind: 'chooseSync' })}
              onRoute={push}
              listsSort={listsSort}
              onListsSort={(sort) => {
                setListsSort(sort);
                saveAppState({ listsSort: sort });
              }}
              mono={mono}
              onMono={(id, on) => {
                const next = on ? [...mono, id] : mono.filter((other) => other !== id);
                setMono(next);
                saveAppState({ monoNotes: next });
              }}
              snooze={snooze}
              onSnooze={(minutes) => {
                setSnooze(minutes);
                saveSnooze(minutes);
              }}
              tempSort={tempSort}
              onTempSort={setTempSort}
              // A list that became a note (or the other way) opens as what it is now.
              onConverted={(id, mode) =>
                setStack((before) =>
                  before.map((route) =>
                    'id' in route && route.id === id
                      ? { kind: mode === 'note' ? 'note' : 'list', id }
                      : route,
                  ),
                )
              }
              onSelect={
                // From a row's menu, not a task's own screen or Today.
                listOnTop !== null || tabOnTop === 'today' || marksLists
                  ? (key) => setSelected(new Set([key]))
                  : undefined
              }
              onlyPinned={tabOnTop === 'today'}
              onMoved={() => setSelected(null)}
              onFind={
                top?.kind === 'note' && noteOnTop?.locked !== 'closed'
                  ? () => setFinding(true)
                  : undefined
              }
              onLock={lockList}
              allowed={allowed}
              // The photos and files are another app: a locked note stays open for that (NOTE-11).
              onAway={(away) => (lock.away.current = away)}
              onTaskGone={(key) =>
                setStack((before) =>
                  before.filter((route) => !('key' in route) || route.key !== key),
                )
              }
              onGone={(id) =>
                setStack((before) => before.filter((route) => !('id' in route) || route.id !== id))
              }
            />
          </Held>
        </SheetTurn.Provider>
      ))}
      <Come on={picture !== null} fresh style={StyleSheet.absoluteFill}>
        {picture !== null && (
          <Viewer
            source={`${flintSystem.root}/${picture}`}
            name={fileName(picture)}
            onClose={() => setPicture(null)}
            onOpenWith={() => {
              flintSystem
                .open(decodeURIComponent(picture))
                .catch(() => say('That file couldn’t be opened'));
            }}
          />
        )}
      </Come>
      <Come on={!started} way="dim" style={StyleSheet.absoluteFill}>
        <FirstUse
          onStart={() => {
            setStarted(true);
            saveAppState({ started: true });
            // MOB-12, D-233: on to Inbox, where Get started is.
            if (!appState().guide) keepGuide(NEW_GUIDE);
            choose('inbox');
          }}
        />
      </Come>
    </View>
  );
}

/** Settings has no + button: it fades as the tab changes, in the same frame. */
function NotOnSettings(props: {
  readonly motion: TabMotion;
  /** No list's own screen is open over the tabs. */
  readonly onTabs: boolean;
  readonly away: boolean;
  readonly children: ReactElement;
}): ReactElement {
  const { onTabs, away } = props;
  const { shown } = props.motion;
  const settings = tabAt('settings');
  const here = useAnimatedStyle(() => {
    const seen = !(onTabs && shown.value === settings);
    return {
      opacity: withTiming(seen ? 1 : 0, { duration: duration.fast }),
      transform: [{ scale: withTiming(seen ? 1 : 0.9, { duration: duration.fast }) }],
    };
  });
  return (
    <Animated.View
      pointerEvents={away ? 'none' : 'auto'}
      importantForAccessibility={away ? 'no-hide-descendants' : 'auto'}
      style={here}
    >
      {props.children}
    </Animated.View>
  );
}

/** The + button's place: up out of the undo bar's way while that shows (docs/03 §8). */
function Lifted(props: {
  readonly bottom: number;
  /** Where it is while the undo bar shows. */
  readonly over: number;
  readonly children: ReactElement;
}): ReactElement {
  const { notice } = useFlint();
  const up = notice === null ? props.bottom : props.over;
  // Also from over the bottom bar to a list's own screen, where there is none.
  const lift = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: withTiming(-up, { duration: duration.base, easing: Easing.out(Easing.cubic) }),
      },
    ],
  }));
  // Lifted as a whole: a button lifted out of a view around it has no place for TalkBack.
  return <Animated.View style={[styles.addPlace, lift]}>{props.children}</Animated.View>;
}

/** Each sheet that is opened is one of its own, though two be of a kind. */
interface SheetItem {
  readonly id: string;
  readonly sheet: SheetState;
  /** What the sheet is told; the same thing while nothing changed. */
  readonly turn: (on: boolean, gone: (id: string) => void) => SheetTurnValue;
}
const turns = new WeakMap<SheetState, SheetItem>();
let turnCount = 0;
function turnOf(sheet: SheetState): SheetItem {
  const known = turns.get(sheet);
  if (known) return known;
  const id = String((turnCount += 1));
  let last: SheetTurnValue | null = null;
  const turn: SheetItem['turn'] = (on, gone) =>
    last?.on === on ? last : (last = { on, gone: () => gone(id) });
  const item = { id, sheet, turn };
  turns.set(sheet, item);
  return item;
}

/** The bar's own height, without Android's (mockup 20). */
const SELECTION_BAR = 92;

interface EditAction {
  readonly icon: IconName;
  readonly label: string;
  /** Not for what is marked now. */
  readonly off?: boolean;
  readonly onPress: () => void;
}

/** MOB-17, MOB-19: what can be done with all that is marked, in the bottom bar's place. */
function SelectionBar(props: {
  readonly bottom: number;
  /** Something is marked. */
  readonly some: boolean;
  readonly actions: readonly EditAction[];
}): ReactElement {
  return (
    <View
      accessibilityRole="toolbar"
      style={[
        styles.selection,
        { height: SELECTION_BAR + props.bottom, paddingBottom: props.bottom },
      ]}
    >
      {props.actions.map(({ icon, label, off = false, onPress }) => {
        const disabled = off || !props.some;
        return (
          <Pressable
            key={icon}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
              styles.selectionAction,
              pressed && styles.selectionPressed,
              disabled && styles.selectionOff,
            ]}
          >
            <Icon name={icon} size={21} />
            <Text style={styles.selectionText}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const TABS: readonly { readonly tab: Tab; readonly label: string; readonly icon: IconName }[] = [
  { tab: 'today', label: 'Today', icon: 'today' },
  { tab: 'inbox', label: 'Inbox', icon: 'inbox' },
  { tab: 'lists', label: 'Lists', icon: 'lists' },
  { tab: 'notes', label: 'Notes', icon: 'note' },
  { tab: 'settings', label: 'Settings', icon: 'settings' },
];
const sameRoute = (a: Route | undefined, b: Route): boolean =>
  a?.kind === b.kind &&
  ('id' in a ? 'id' in b && a.id === b.id : 'key' in a ? 'key' in b && a.key === b.key : true);
const tabAt = (tab: Tab): number => TABS.findIndex((each) => each.tab === tab);
/** How long after the start the pages of the other tabs are made. */
const PAGES_AFTER_MS = 1_200;
/** The undo bar's (mockup 14). */
const UNDO_HEIGHT = 54;
/** The + button is this high and wide. */
const ADD_SIZE = 60;
/** The room beside the tabs, which share the rest of the width. */
const BAR_SIDE = 8;
const PILL = 56;

/** MOB-01, MOB-19: five tabs; the pill glides to the chosen one (docs/03 §8). */
function NavBar(props: {
  readonly motion: TabMotion;
  readonly tab: Tab;
  readonly inbox: number;
  readonly bottom: number;
  readonly onTab: (tab: Tab) => void;
}): ReactElement {
  const { width } = useWindowDimensions();
  const step = (width - 2 * BAR_SIDE) / TABS.length;
  const { pill: place } = props.motion;
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: place.value * step }] }));
  return (
    <View style={[styles.navbar, { paddingBottom: props.bottom }]}>
      <View style={styles.tabs} accessibilityRole="tablist">
        <Animated.View style={[styles.pill, { left: BAR_SIDE + (step - PILL) / 2 }, pill]} />
        {TABS.map(({ tab, label, icon }, index) => {
          const on = tab === props.tab;
          const text = tab === 'inbox' && props.inbox > 0 ? `${label} · ${props.inbox}` : label;
          return (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => props.onTab(tab)}
              style={styles.tab}
            >
              <View style={styles.tabIcon}>
                <Icon name={icon} color={color.textSecondary} />
                <UnderPill place={place} index={index}>
                  <Icon name={icon} color={color.strongFg} />
                </UnderPill>
              </View>
              <View>
                <UnderPill place={place} index={index} away>
                  <Text style={styles.tabLabel}>{text}</Text>
                </UnderPill>
                <UnderPill place={place} index={index}>
                  {/* A little wider: the medium weight isn't cut. */}
                  <Text numberOfLines={1} style={[styles.tabLabel, styles.tabLabelOn]}>
                    {text}
                  </Text>
                </UnderPill>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** A tab's icon or label as it is with the pill under it: it changes as the pill comes, not before. */
function UnderPill(props: {
  readonly place: SharedValue<number>;
  readonly index: number;
  /** The look without the pill, which gives way to it. */
  readonly away?: boolean;
  readonly children: ReactElement;
}): ReactElement {
  const { place, index, away = false } = props;
  const seen = useAnimatedStyle(() => {
    const under = interpolate(Math.abs(place.value - index), [0.04, 0.16], [1, 0], 'clamp');
    return { opacity: away ? 1 - under : under };
  });
  return <Animated.View style={[!away && styles.underPill, seen]}>{props.children}</Animated.View>;
}

function Sheets(props: {
  readonly sheet: SheetState;
  readonly onSheet: (sheet: SheetState | null) => void;
  readonly onClose: () => void;
  readonly openList: (list: Pick<ListSummary, 'id' | 'mode'>) => void;
  readonly onSettings: () => void;
  /** The Lists tab (SPACE-11). */
  readonly onLists: () => void;
  readonly onRoute: (route: Route) => void;
  readonly onChooseSync: () => void;
  readonly listsSort: ListsSort;
  readonly onListsSort: (sort: ListsSort) => void;
  readonly mono: readonly string[];
  readonly onMono: (id: string, on: boolean) => void;
  readonly snooze: number;
  readonly onSnooze: (minutes: number) => void;
  readonly tempSort: TempSort | null;
  readonly onTempSort: (sort: TempSort | null) => void;
  readonly onConverted: (id: string, mode: 'tasks' | 'note') => void;
  readonly onGone: (id: string) => void;
  /** Selecting starts with this task (MOB-17); undefined where no list is on screen. */
  readonly onSelect: ((key: string) => void) | undefined;
  /** Today: only its pinned tasks can be marked. */
  readonly onlyPinned: boolean;
  /** The selected tasks were moved: nothing is selected any more. */
  readonly onMoved: () => void;
  /** Find in the open note; undefined while none is open. */
  readonly onFind: (() => void) | undefined;
  /** Lock a note, or take its lock off (NOTE-11). */
  readonly onLock: (list: Named) => void;
  /** Whether a closed note's text may show now: Android asks. */
  readonly allowed: (list: Named) => Promise<boolean>;
  /** Flint has sent the user to another app for a photo or file, or they are back. */
  readonly onAway: (away: boolean) => void;
  /** A task was deleted or became a note: its own screens close. */
  readonly onTaskGone: (key: string) => void;
}): ReactElement {
  const { act, workspace, now, say, sync, syncView, space, spaces, moves } = useFlint();
  /** One list, note or group on or off (SYNC-01); nothing while Drive isn't connected. */
  const deleteText = useDeleteText();
  const syncChoice = (
    id: string,
    name: string,
    lists?: number,
  ): ComponentProps<typeof ChoiceSheet>['choices'] => {
    if (syncView.mode === null || syncView.phase === 'moved') return [];
    const on = (lists === undefined ? syncView.synced : syncView.syncedGroups).includes(id);
    return [
      {
        label: on ? 'Stop syncing' : `Sync with ${DRIVE_NAMES[syncView.provider]}`,
        icon: on ? 'cloudOff' : 'cloud',
        onPress: () =>
          on
            ? onSheet({ kind: 'stopSync', id, name, ...(lists !== undefined && { lists }) })
            : void sync.startItem(id),
      },
    ];
  };
  const { sheet, onSheet, onClose } = props;
  switch (sheet.kind) {
    case 'capture':
      return (
        <Capture
          listId={sheet.listId}
          pinned={sheet.pinned ?? false}
          photo={sheet.photo ?? false}
          onClose={onClose}
        />
      );
    case 'priority':
      return (
        <PrioritySheet
          now={sheet.task.priority}
          onClose={onClose}
          onPick={(priority) => {
            onClose();
            if (priority !== sheet.task.priority)
              void act((flint, at) => flint.setPriority(sheet.task.key, priority, at));
          }}
        />
      );
    case 'move':
      return (
        <MoveSheet
          from={sheet.task.listId}
          onClose={onClose}
          onPick={(to) => {
            onClose();
            void act((flint, at) => flint.moveTo(sheet.task.key, to, at)).then((done) => {
              if (done) rememberList(done.listId);
            });
          }}
        />
      );
    case 'moveMany':
      return (
        <MoveSheet
          from={sheet.listId}
          onClose={onClose}
          onPick={(to) => {
            onClose();
            void act((flint, at) => flint.moveTasks(sheet.keys, to, at)).then((done) => {
              if (!done) return;
              rememberList(done.listId);
              props.onMoved();
            });
          }}
        />
      );
    case 'priorityMany':
      return (
        <PrioritySheet
          now={null}
          onClose={onClose}
          onPick={(priority) => {
            onClose();
            void act((flint, at) => flint.prioritiseTasks(sheet.keys, priority, at));
          }}
        />
      );
    case 'reminder':
      return (
        <ReminderSheet
          has={sheet.task.reminder !== null}
          off={sheet.task.reminder?.state === 'off'}
          at={sheet.task.reminder?.at ?? null}
          onClose={onClose}
          onPick={(when) => {
            onClose();
            void act((flint, at) => flint.setReminder(sheet.task.key, when, at));
          }}
          onMute={(off) => {
            onClose();
            void act((flint, at) => flint.setMuted(sheet.task.key, off, at));
          }}
        />
      );
    case 'menu': {
      const { task } = sheet;
      return (
        <Sheet label={task.title} onClose={onClose}>
          <Text numberOfLines={2} style={styles.sheetTitle}>
            {task.title}
          </Text>
          <View>
            {props.onSelect &&
              !task.isSubtask &&
              (!props.onlyPinned || (task.pinned && !task.done)) && (
                <SheetRow
                  icon="select"
                  text="Select"
                  onPress={() => {
                    onClose();
                    props.onSelect?.(task.key);
                  }}
                />
              )}
            <SheetRow
              icon="pin"
              text={task.pinned ? 'Unpin from Today' : 'Pin to Today'}
              onPress={() => {
                onClose();
                void act((flint, at) => flint.setPinned(task.key, !task.pinned, at));
              }}
            />
            <SheetRow
              icon="flag"
              text="Priority"
              onPress={() => onSheet({ kind: 'priority', task })}
            />
            <SheetRow
              icon="bell"
              text="Reminder"
              onPress={() => onSheet({ kind: 'reminder', task })}
            />
            <SheetRow
              icon="move"
              text="Move to a list"
              onPress={() => onSheet({ kind: 'move', task })}
            />
            <SheetRow
              icon="copy"
              text="Duplicate"
              onPress={() => {
                onClose();
                void act((flint, at) => flint.duplicate(task.key, at));
              }}
            />
            <SheetRow
              icon="note"
              text="Convert to a note"
              onPress={() => {
                onClose();
                void act((flint, at) => flint.taskToNote(task.key, at)).then((done) => {
                  if (done) props.onTaskGone(task.key);
                  if (done) props.openList({ id: done.listId, mode: 'note' });
                });
              }}
            />
            <SheetRow
              icon="trash"
              text="Delete"
              onPress={() => {
                onClose();
                void act((flint, at) => flint.deleteTask(task.key, at)).then((done) => {
                  if (done) props.onTaskGone(task.key);
                });
              }}
            />
          </View>
        </Sheet>
      );
    }
    case 'new': {
      const { making } = sheet;
      return (
        <NewSheet
          kind={making}
          onClose={onClose}
          problem={(name) =>
            making === 'group'
              ? workspace.groupNameProblem(name, undefined, space)
              : workspace.nameProblem(name, undefined, space)
          }
          onMake={(name) => {
            onClose();
            if (making === 'group') void act((flint) => flint.newGroup(name, undefined, space));
            else
              void act((flint, at) => flint.newList(name, making, at, space)).then((done) => {
                if (done) props.openList({ id: done.listId, mode: making });
              });
          }}
        />
      );
    }
    case 'list': {
      const { list } = sheet;
      const named = shownName(list.name, now);
      const inbox = list.id === INBOX;
      const home = workspace.spaceOf(list.id);
      const items = workspace.listsView('manual', home).items;
      const group =
        sheet.group ??
        items.flatMap((item) =>
          item.kind === 'group' && item.lists.some(({ id }) => id === list.id) ? [item.id] : [],
        )[0] ??
        null;
      const quick =
        !inbox && !group && !items.some((item) => item.kind === 'list' && item.list.id === list.id);
      const other = list.mode === 'note' ? 'task list' : 'note';
      return (
        <ChoiceSheet
          title={named}
          onClose={onClose}
          choices={[
            // From its row on Lists or Notes (MOB-19), not from its own screen.
            ...(props.onSelect && sheet.fromRow
              ? [
                  {
                    label: 'Select',
                    icon: 'select' as const,
                    onPress: () => props.onSelect?.(list.id),
                  },
                ]
              : []),
            ...(inbox
              ? []
              : [
                  {
                    label: 'Rename',
                    icon: 'pencil' as const,
                    onPress: () => onSheet({ kind: 'rename', list }),
                  },
                ]),
            ...(inbox || quick
              ? []
              : [
                  {
                    label: 'Move to a group',
                    icon: 'folder' as const,
                    onPress: () => onSheet({ kind: 'toGroup', list, group }),
                  },
                  {
                    label: group ? 'Move to the top of its group' : 'Move to the top',
                    icon: 'top' as const,
                    onPress: () =>
                      void act((flint) => flint.placeList(list.id, { group, index: 0 })),
                  },
                ]),
            // Never by dragging, only from here (SPACE-07).
            ...(!inbox && !quick && workspace.spaces().length > 1
              ? [
                  {
                    label: 'Move to a space',
                    icon: 'move' as const,
                    onPress: () => onSheet({ kind: 'toSpace', list }),
                  },
                ]
              : []),
            ...(list.mode === 'note'
              ? [
                  ...(props.onFind
                    ? [
                        {
                          label: 'Find in this note',
                          icon: 'search' as const,
                          onPress: props.onFind,
                        },
                      ]
                    : []),
                  {
                    label: 'Monospace',
                    icon: 'text' as const,
                    on: props.mono.includes(list.id),
                    onPress: () => props.onMono(list.id, !props.mono.includes(list.id)),
                  },
                  // (Not in a space: a lock would seem to keep the others out, D-216.)
                  ...(home === PERSONAL_SPACE
                    ? [
                        {
                          label: workspace.isLocked(list.id) ? 'Remove lock' : 'Lock',
                          icon: workspace.isLocked(list.id)
                            ? ('lockOpen' as const)
                            : ('lock' as const),
                          onPress: () => props.onLock(list),
                        },
                      ]
                    : []),
                ]
              : []),
            ...(home === PERSONAL_SPACE ? syncChoice(list.id, named) : []),
            {
              label: 'Duplicate',
              icon: 'copy',
              onPress: () => void act((flint, at) => flint.duplicateList(list.id, at)),
            },
            ...(inbox
              ? []
              : [
                  {
                    label: `Convert to a ${other}`,
                    icon: 'swap' as const,
                    onPress: () =>
                      // A locked note's text would show as tasks (NOTE-11).
                      void props.allowed(list).then(async (yes) => {
                        if (!yes) return;
                        const done = await act((flint, at) => flint.convertList(list.id, at));
                        if (done)
                          props.onConverted(list.id, list.mode === 'note' ? 'tasks' : 'note');
                      }),
                  },
                  {
                    label: 'Delete',
                    icon: 'trash' as const,
                    onPress: () =>
                      Alert.alert(`Delete ${named}?`, deleteText([list.id], true), [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => {
                            props.onGone(list.id);
                            void act((flint, at) => flint.deleteList(list.id, at));
                          },
                        },
                      ]),
                  },
                ]),
          ]}
        />
      );
    }
    case 'toGroup': {
      const { list, group } = sheet;
      const groups = workspace
        .listsView('manual', workspace.spaceOf(list.id))
        .items.flatMap((item) => (item.kind === 'group' ? [item] : []));
      const place = (to: string | null, index: number) => () =>
        void act((flint) => flint.placeList(list.id, { group: to, index }));
      return (
        <ChoiceSheet
          title={`Move ${shownName(list.name, now)} to`}
          onClose={onClose}
          choices={[
            ...groups.map(({ id, name, lists }) => ({
              label: name,
              icon: 'folder' as const,
              on: id === group,
              onPress: id === group ? () => undefined : place(id, lists.length),
            })),
            ...(group
              ? [{ label: 'No group', icon: 'lists' as const, onPress: place(null, 0) }]
              : []),
            {
              label: 'New group',
              icon: 'plus',
              onPress: () => onSheet({ kind: 'newGroup', listId: list.id }),
            },
          ]}
        />
      );
    }
    case 'toSpace': {
      const { list, to } = sheet;
      const name = shownName(list.name, now);
      const moveTo = (space: string): void => {
        onClose();
        // A locked note's text would be there for all to read (NOTE-11).
        void props.allowed(list).then(async (yes) => {
          if (!yes) return;
          const done = await act((_flint, at) => moves.move(list.id, space, at)).catch(
            (error: unknown) => {
              say(error instanceof Error ? error.message : 'That couldn’t be moved');
              return null;
            },
          );
          // It has another ID when it comes back into a space it was taken out of.
          if (done && done.listId !== list.id) props.onGone(list.id);
        });
      };
      return to === undefined ? (
        <MoveToSpaceSheet
          id={list.id}
          name={name}
          onAsk={(space) => onSheet({ kind: 'toSpace', list, to: space })}
          onMove={moveTo}
          onClose={onClose}
        />
      ) : (
        <MoveQuestion
          id={list.id}
          name={name}
          to={to}
          onMove={() => moveTo(to)}
          onClose={onClose}
        />
      );
    }
    case 'newGroup':
      return (
        <NameSheet
          title="New group"
          onClose={onClose}
          field={{
            icon: 'folder',
            placeholder: 'Group name',
            action: 'Make the group',
            problem: (name) =>
              workspace.groupNameProblem(name, undefined, workspace.spaceOf(sheet.listId)),
            onDone: (name) => {
              onClose();
              void act((flint) => flint.newGroup(name, sheet.listId));
            },
          }}
        />
      );
    case 'newGroupMany':
      return (
        <NameSheet
          title="New group"
          onClose={onClose}
          field={{
            icon: 'folder',
            placeholder: 'Group name',
            action: 'Make the group',
            problem: (name) => workspace.groupNameProblem(name, undefined, space),
            onDone: (name) => {
              onClose();
              void act((flint) => flint.moveLists(sheet.ids, { newGroup: name })).then(
                (done) => done && props.onMoved(),
              );
            },
          }}
        />
      );
    case 'groupMany': {
      const { ids } = sheet;
      const groups = workspace
        .listsView('manual', space)
        .items.flatMap((item) => (item.kind === 'group' ? [item] : []));
      const to = (group: string | null) => () =>
        void act((flint) => flint.moveLists(ids, group)).then((done) => done && props.onMoved());
      return (
        <ChoiceSheet
          title="Move to"
          onClose={onClose}
          choices={[
            ...groups.map(({ id, name }) => ({
              label: name,
              icon: 'folder' as const,
              onPress: to(id),
            })),
            ...(groups.some(({ lists }) => lists.some(({ id }) => ids.includes(id)))
              ? [{ label: 'No group', icon: 'lists' as const, onPress: to(null) }]
              : []),
            {
              label: 'New group',
              icon: 'plus' as const,
              onPress: () => onSheet({ kind: 'newGroupMany', ids }),
            },
          ]}
        />
      );
    }
    case 'group': {
      const { group } = sheet;
      return (
        <ChoiceSheet
          title={group.name}
          onClose={onClose}
          choices={[
            {
              label: 'Rename',
              icon: 'pencil',
              onPress: () => onSheet({ kind: 'renameGroup', group }),
            },
            {
              label: 'Move to the top',
              icon: 'top',
              onPress: () =>
                void act((flint) => flint.placeList(group.id, { group: null, index: 0 })),
            },
            ...(space === PERSONAL_SPACE
              ? syncChoice(
                  group.id,
                  group.name,
                  workspace.syncGroups().find(({ id }) => id === group.id)?.lists.length ?? 0,
                )
              : []),
            {
              label: 'Delete the group, keep what is in it',
              icon: 'trash',
              onPress: () => void act((flint) => flint.deleteGroup(group.id)),
            },
          ]}
        />
      );
    }
    case 'renameGroup':
      return (
        <NameSheet
          title="Rename the group"
          onClose={onClose}
          field={{
            icon: 'folder',
            name: sheet.group.name,
            placeholder: 'Group name',
            action: 'Rename',
            problem: (name) => workspace.groupNameProblem(name, sheet.group.id, space),
            onDone: (name) => {
              onClose();
              void act((flint) => flint.renameGroup(sheet.group.id, name));
            },
          }}
        />
      );
    case 'sortTasks': {
      const { listId } = sheet;
      const by = props.tempSort?.listId === listId ? props.tempSort.by : null;
      const choice = (label: string, sort: TaskSort | null) => ({
        label,
        on: by === sort,
        onPress: () => props.onTempSort(sort && { listId, by: sort }),
      });
      return (
        <ChoiceSheet
          title="Sort for now"
          onClose={onClose}
          choices={[
            choice('My order', null),
            choice('Priority', 'priority'),
            choice('Reminder time', 'reminder'),
            choice('Date added', 'added'),
          ]}
        />
      );
    }
    case 'sortLists': {
      const choice = (label: string, sort: ListsSort) => ({
        label,
        on: (sheet.cards && props.listsSort === 'manual' ? 'edited' : props.listsSort) === sort,
        onPress: () => props.onListsSort(sort),
      });
      return (
        <ChoiceSheet
          title={sheet.of === 'notes' ? 'Sort notes' : 'Sort lists'}
          onClose={onClose}
          choices={[
            ...(sheet.cards ? [] : [choice('My order', 'manual')]),
            choice('Recently edited', 'edited'),
            choice('Created', 'created'),
          ]}
        />
      );
    }
    case 'rename':
      return (
        <NameSheet
          title="Rename"
          onClose={onClose}
          field={{
            icon: sheet.list.mode === 'note' ? 'note' : 'lists',
            name: sheet.list.name,
            placeholder: sheet.list.mode === 'note' ? 'Note name' : 'List name',
            action: 'Rename',
            problem: (name) =>
              workspace.nameProblem(name, sheet.list.id, workspace.spaceOf(sheet.list.id)),
            onDone: (name) => {
              onClose();
              void act((flint) => flint.renameList(sheet.list.id, name));
            },
          }}
        />
      );
    case 'snooze':
      return (
        <ChoiceSheet
          title="Snooze for"
          onClose={onClose}
          choices={SNOOZES.map((minutes) => ({
            label: `${minutes} minutes`,
            on: minutes === props.snooze,
            onPress: () => props.onSnooze(minutes),
          }))}
        />
      );
    case 'sync':
      return (
        <SyncSheet
          onClose={onClose}
          onSettings={props.onSettings}
          onOpen={props.openList}
          onMobile={() => onSheet({ kind: 'mobileData' })}
        />
      );
    case 'mobileData':
      return <MobileSheet onClose={onClose} />;
    case 'spaces':
      return (
        <SpacesSheet
          onClose={onClose}
          onAccount={(key) => onSheet({ kind: 'account', key })}
          onJoin={() => onSheet({ kind: 'join', link: null })}
          onNew={() => {
            onClose();
            props.onRoute({ kind: 'newSpace' });
          }}
        />
      );
    case 'join':
      return (
        // (Another link while one is open starts afresh.)
        <JoinSheet
          key={sheet.link ?? ''}
          link={sheet.link}
          onClose={onClose}
          onShow={props.onLists}
        />
      );
    case 'account':
      return (
        <AccountSheet
          account={sheet.key}
          onClose={
            sheet.host === undefined
              ? onClose
              : () => onSheet({ kind: 'hostSpace', id: sheet.host ?? '' })
          }
          onAdded={
            sheet.host === undefined
              ? undefined
              : (account) => onSheet({ kind: 'hostSpace', id: sheet.host ?? '', account })
          }
        />
      );
    case 'space':
      return (
        <SpaceSheet
          id={sheet.id}
          onClose={onClose}
          onShow={props.onLists}
          onLeave={() => onSheet({ kind: 'leaveSpace', id: sheet.id })}
          onInvite={() => {
            onClose();
            props.onRoute({ kind: 'invite', id: sheet.id });
          }}
          onHost={() => onSheet({ kind: 'hostSpace', id: sheet.id })}
          onRename={() => onSheet({ kind: 'renameSpace', id: sheet.id })}
        />
      );
    case 'renameSpace':
      return (
        <NameSheet
          title="Rename the space"
          onClose={onClose}
          field={{
            icon: 'folder',
            name: spaces.view.find(({ id }) => id === sheet.id)?.name ?? '',
            placeholder: 'Space name',
            action: 'Rename',
            problem: (name) => spaces.nameProblem(name, sheet.id),
            onDone: (name) => {
              onClose();
              spaces.rename(sheet.id, name).catch((error: unknown) => {
                say(error instanceof Error ? error.message : 'It couldn’t be renamed');
              });
            },
          }}
        />
      );
    case 'leaveSpace':
      return <LeaveSheet id={sheet.id} keep={sheet.keep} onClose={onClose} />;
    case 'hostSpace':
      return (
        <HostSheet
          id={sheet.id}
          onClose={onClose}
          account={sheet.account}
          onAccount={() => onSheet({ kind: 'account', key: null, host: sheet.id })}
          onAgain={(before) => props.onRoute({ kind: 'invite', id: sheet.id, before })}
        />
      );
    case 'sendInvite':
      return <SendSheet invited={sheet.invited} onClose={onClose} />;
    case 'connect':
      return <ConnectSheet onClose={onClose} />;
    case 'switchPlace':
      return <SwitchSheet onClose={onClose} />;
    case 'whatSyncs':
      return (
        <WhatSyncsSheet
          onClose={onClose}
          onChoose={() => {
            onClose();
            // Nothing syncs yet, but the first look says what is in Drive to choose from.
            if (syncView.mode === null) void sync.setMode('chosen');
            props.onChooseSync();
          }}
        />
      );
    case 'stopSync':
      return <StopSyncSheet {...sheet} onClose={onClose} />;
    case 'share':
      return <Share shared={sheet.shared} onClose={onClose} />;
    case 'attach': {
      const add = (kind: 'gallery' | 'camera' | 'file') => () => {
        props.onAway(true);
        void pickAttachments(kind)
          .finally(() => props.onAway(false))
          .then(sheet.done, () => {
            sheet.done([]);
            say('That couldn’t be added');
          });
      };
      return (
        <ChoiceSheet
          title="Add"
          onClose={onClose}
          choices={[
            { label: 'Photo or video', icon: 'image', onPress: add('gallery') },
            { label: 'Take a photo', icon: 'camera', onPress: add('camera') },
            { label: 'File', icon: 'file', onPress: add('file') },
          ]}
        />
      );
    }
    case 'asleep': {
      const answered = (): void => {
        saveAppState({ askedAsleep: true });
        onClose();
      };
      return (
        <Sheet label="Sync while the phone sleeps" onClose={answered}>
          <Text style={styles.sheetTitle}>Let sync go on while the phone sleeps</Text>
          <Text style={styles.sheetText}>
            To save battery, Android stops sync while the phone sleeps. A reminder you set on your
            PC can then come late, or only once you open Flint. Android asks you to let Flint run in
            the background.
          </Text>
          <Text style={styles.sheetText}>
            This is optional, and only for sync and the reminders that come with it. It can use a
            little more battery. You can change it later in Settings.
          </Text>
          <Button
            label="Continue"
            primary
            onPress={() => {
              answered();
              flintSystem.askToWorkAsleep();
            }}
          />
          <Button label="Not now" onPress={answered} />
        </Sheet>
      );
    }
    case 'lock':
      return (
        <Sheet label={`Lock ${sheet.name}`} onClose={onClose}>
          <Text style={styles.sheetTitle}>Lock “{sheet.name}”?</Text>
          <Text style={styles.sheetText}>
            Only its title shows until you unlock it with your fingerprint, face or PIN.
          </Text>
          <Text style={styles.sheetText}>
            The file itself isn’t encrypted: anyone who can open your Drive can read it. Don’t keep
            passwords in it.
          </Text>
          <Button
            label="Lock"
            primary
            onPress={() => {
              saveAppState({ lockExplained: true });
              onClose();
              sheet.onLock();
            }}
          />
          <Button label="Cancel" onPress={onClose} />
        </Sheet>
      );
    case 'allow': {
      const answered = (): void => {
        saveAppState({ askedReminders: true });
        onClose();
      };
      return (
        <Sheet label="Reminders on time" onClose={answered}>
          <Text style={styles.sheetTitle}>Let reminders arrive on time</Text>
          <Text style={styles.sheetText}>
            A reminder is a notification at its exact minute, never a ringing alarm. Android asks
            two things for it: to show notifications, and to be on time, which it calls alarms. On
            the page that opens, turn on “Allow setting alarms and reminders”, then come back.
          </Text>
          <Button
            label="Continue"
            primary
            onPress={() => {
              answered();
              void allowNotifications().then(() => {
                if (!canScheduleExact()) openExactAlarmSettings();
              });
            }}
          />
          <Button label="Not now" onPress={answered} />
        </Sheet>
      );
    }
  }
}

const styles = StyleSheet.create({
  window: { flex: 1, backgroundColor: color.groundWindow },
  over: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.groundWindow,
  },
  addPlace: { position: 'absolute', right: 18, bottom: 0 },
  selectionPlace: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  selection: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    backgroundColor: color.groundSidebar,
    borderTopWidth: 1,
    borderTopColor: color.edgeDivider,
  },
  selectionAction: { flex: 1, height: 68, alignItems: 'center', justifyContent: 'center', gap: 7 },
  selectionPressed: { opacity: 0.6 },
  selectionOff: { opacity: 0.35 },
  scrim: { flex: 1, backgroundColor: color.scrim },
  selectionText: { fontFamily: font.regular, fontSize: 12.5, color: color.textIcon },
  navbar: {
    backgroundColor: color.groundSidebar,
    borderTopWidth: 1,
    borderTopColor: color.edgeDivider,
  },
  tabs: { flexDirection: 'row', height: 79, paddingHorizontal: BAR_SIDE },
  tab: { flex: 1, paddingTop: 13.5, alignItems: 'center', gap: 4 },
  tabIcon: { width: PILL, height: 32, alignItems: 'center', justifyContent: 'center' },
  pill: {
    position: 'absolute',
    top: 13.5,
    width: PILL,
    height: 32,
    borderRadius: 16,
    backgroundColor: color.strongBg,
  },
  underPill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -8,
    right: -8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontFamily: font.regular,
    fontSize: 12.5,
    lineHeight: 16,
    color: color.textSecondary,
  },
  tabLabelOn: { fontFamily: font.medium, color: color.textHighlight },
  sheetTitle: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  sheetText: {
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 22,
    color: color.textSecondary,
  },
  problem: {
    flex: 1,
    justifyContent: 'center',
    gap: 12,
    padding: 28,
    backgroundColor: color.groundWindow,
  },
  problemTitle: { fontFamily: font.semibold, fontSize: 20, color: color.textHighlight },
  problemText: {
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 22,
    color: color.textSecondary,
  },
});
