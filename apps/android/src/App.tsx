/**
 * Flint for Android (D-165, docs/02 §13, mockup 14): the bottom bar with Today, Inbox and Lists
 * (MOB-01), the screens that slide in over it, and the sheets that rise over those.
 */
import {
  Onest_400Regular,
  Onest_500Medium,
  Onest_600SemiBold,
  Onest_700Bold,
} from '@expo-google-fonts/onest';
import { GeistMono_400Regular } from '@expo-google-fonts/geist-mono';
import { useFonts } from 'expo-font';
import {
  useCallback,
  useEffect,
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
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  SlideInRight,
  SlideOutRight,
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
import { appState, saveAppState } from './app-state';
import { FlintProvider, useFlint } from './flint';
import { NoteScreen } from './note/NoteScreen';
import { Capture } from './screens/Capture';
import { Lists, type GroupSummary } from './screens/Lists';
import { Settings } from './screens/Settings';
import { ChoiceSheet, MoveSheet, NameSheet, PrioritySheet, ReminderSheet } from './screens/Sheets';
import { TaskDetails, type Picker } from './screens/TaskDetails';
import { TaskList } from './screens/TaskList';
import { Today } from './screens/Today';
import { Trash } from './screens/Trash';
import { color, duration, font } from './theme';
import { Icon, type IconName } from './ui/icons';
import { AddButton, Button } from './ui/parts';
import { Sheet, SheetRow } from './ui/Sheet';
import type { RowActions } from './ui/TaskRow';
import { UndoBar } from './ui/UndoBar';
import type { ListsSort, ListSummary, TaskRow, TaskSort } from './workspace/views';
import { INBOX } from './workspace/workspace';

type Tab = 'today' | 'inbox' | 'lists';
type Route =
  | { readonly kind: 'list' | 'note'; readonly id: string }
  | { readonly kind: 'task' | 'body'; readonly key: string }
  | { readonly kind: 'settings' | 'trash' };
type Named = Pick<ListSummary, 'id' | 'name' | 'mode'>;
interface TempSort {
  readonly listId: string;
  readonly by: TaskSort;
}
type SheetState =
  | { readonly kind: 'capture'; readonly listId: string }
  | { readonly kind: Picker; readonly task: TaskRow }
  | { readonly kind: 'new' }
  | { readonly kind: 'list'; readonly list: Named; readonly group: string | null }
  | { readonly kind: 'rename'; readonly list: Named }
  | { readonly kind: 'group'; readonly group: GroupSummary }
  | { readonly kind: 'renameGroup'; readonly group: GroupSummary }
  | { readonly kind: 'newGroup'; readonly listId?: string }
  | { readonly kind: 'toGroup'; readonly list: Named; readonly group: string | null }
  | { readonly kind: 'sortTasks'; readonly listId: string }
  | { readonly kind: 'sortLists' }
  | { readonly kind: 'allow' };

/** A task line in a text, as the format reads it (docs/04 §3). */
const CHECKBOX = /^\s*[-*+] \[[ xX]\]/m;

export function App(): ReactElement | null {
  const [fonts, failed] = useFonts({
    Onest_400Regular,
    Onest_500Medium,
    Onest_600SemiBold,
    Onest_700Bold,
    GeistMono_400Regular,
  });
  if (!fonts && !failed) return null;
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
  const { workspace, now, act } = useFlint();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>(() => appState().tab ?? 'today');
  const [stack, setStack] = useState<readonly Route[]>([]);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [tempSort, setTempSort] = useState<TempSort | null>(null);
  const [listsSort, setListsSort] = useState<ListsSort>(() => appState().listsSort ?? 'manual');

  /** A note without Flint's header gets its ID on the first save (D-23), while it is open. */
  const noteIds = useRef(new Map<string, string>());

  const push = useCallback((route: Route) => setStack((before) => [...before, route]), []);
  const pop = useCallback(() => setStack((before) => before.slice(0, -1)), []);
  const close = useCallback(() => setSheet(null), []);
  const choose = (next: Tab): void => {
    setTab(next);
    saveAppState({ tab: next });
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

  // Tapping a reminder's notification opens its task; Later… its times too (REM-04, MOB-08).
  useEffect(() => {
    const look = (): void => {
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
  }, [workspace]);

  // The first reminder: Android's two permissions, explained once (MOB-08); after that in Settings.
  const ringing = workspace.reminders(now).length > 0;
  useEffect(() => {
    if (!ringing || appState().askedReminders) return;
    setSheet((open) => open ?? { kind: 'allow' });
  }, [ringing, sheet]);

  const actions = useMemo<RowActions>(
    () => ({
      open: (task) => push({ kind: 'task', key: task.key }),
      toggle: (task) => void act((flint, at) => flint.setDone(task.key, !task.done, at)),
      move: (task) => setSheet({ kind: 'move', task }),
      remove: (task) => void act((flint, at) => flint.deleteTask(task.key, at)),
      menu: (task) => setSheet({ kind: 'menu', task }),
    }),
    [act, push],
  );
  const openList = (list: Pick<ListSummary, 'id' | 'mode'>): void =>
    push({ kind: list.mode === 'note' ? 'note' : 'list', id: list.id });

  const top = stack.at(-1);
  const captureInto = top?.kind === 'list' ? top.id : INBOX;
  const canCapture = top === undefined || top.kind === 'list';
  const bar = 80 + insets.bottom;
  const bottom = (top === undefined ? bar : insets.bottom) + 14;

  const sorting = (
    listId: string,
  ): Pick<ComponentProps<typeof TaskList>, 'sort' | 'onSort' | 'onSortMenu'> => ({
    sort: tempSort?.listId === listId ? tempSort.by : null,
    onSort: (by) => setTempSort(by && { listId, by }),
    onSortMenu: () => setSheet({ kind: 'sortTasks', listId }),
  });
  const listMenu = (id: string): void => {
    const list = workspace.list(id, now);
    if (list) setSheet({ kind: 'list', list, group: null });
  };

  const screen = (route: Route): ReactElement | null => {
    switch (route.kind) {
      case 'list':
        return (
          <TaskList
            id={route.id}
            actions={actions}
            onBack={pop}
            onMore={() => listMenu(route.id)}
            {...sorting(route.id)}
          />
        );
      case 'note': {
        const note = workspace.list(route.id, now);
        return (
          <NoteScreen
            title={note?.name ?? ''}
            text={note?.noteText ?? ''}
            onSave={(text) =>
              act(async (flint, at) => {
                const id = noteIds.current.get(route.id) ?? route.id;
                noteIds.current.set(route.id, await flint.saveNote(id, text, at));
                return null;
              })
            }
            onBack={pop}
          />
        );
      }
      case 'task':
        return (
          <TaskDetails
            taskKey={route.key}
            onBack={pop}
            onNotes={() => push({ kind: 'body', key: route.key })}
            onPick={(kind, task) => setSheet({ kind, task })}
          />
        );
      case 'body': {
        const task = workspace.task(route.key, now);
        return (
          <NoteScreen
            title={task?.title ?? ''}
            text={task?.body ?? ''}
            onSave={async (text, moment) => {
              // A checkbox line becomes a subtask when it is saved (docs/04 §3): saved once, not at
              // every pause, and the editor doesn't stay open on a text that is no longer so.
              const subtasks = CHECKBOX.test(text);
              if (subtasks && moment === 'typing') return;
              await act((flint, at) => flint.setBody(route.key, text, at), { quiet: true });
              if (subtasks && moment === 'away') pop();
            }}
            onBack={pop}
          />
        );
      }
      case 'settings':
        return <Settings onBack={pop} />;
      case 'trash':
        return <Trash onBack={pop} />;
    }
  };

  return (
    <View style={[styles.window, { paddingTop: insets.top }]}>
      <View style={styles.window} importantForAccessibility={top ? 'no-hide-descendants' : 'auto'}>
        <View style={styles.window}>
          {tab === 'today' ? (
            <Today actions={actions} />
          ) : tab === 'inbox' ? (
            <TaskList
              id={INBOX}
              actions={actions}
              onMore={() => listMenu(INBOX)}
              {...sorting(INBOX)}
            />
          ) : (
            <Lists
              onOpen={openList}
              sort={listsSort}
              onSort={() => setSheet({ kind: 'sortLists' })}
              onSearch={() => undefined}
              onMenu={(list, group) => setSheet({ kind: 'list', list, group })}
              onGroupMenu={(group) => setSheet({ kind: 'group', group })}
              onNew={() => setSheet({ kind: 'new' })}
              onSettings={() => push({ kind: 'settings' })}
              onTrash={() => push({ kind: 'trash' })}
            />
          )}
        </View>
        <NavBar tab={tab} inbox={workspace.inboxOpen()} bottom={insets.bottom} onTab={choose} />
      </View>
      {stack.map((route, index) => (
        <Animated.View
          key={`${index}:${route.kind}:${'id' in route ? route.id : 'key' in route ? route.key : ''}`}
          entering={SlideInRight.duration(duration.page)}
          exiting={SlideOutRight.duration(duration.state)}
          importantForAccessibility={index === stack.length - 1 ? 'auto' : 'no-hide-descendants'}
          style={[styles.over, { top: insets.top, paddingBottom: insets.bottom }]}
        >
          {screen(route)}
        </Animated.View>
      ))}
      {canCapture && (tab !== 'lists' || top !== undefined) && (
        <Lifted bottom={bottom + 4}>
          <AddButton
            label={captureInto === INBOX ? 'New task' : 'New task in this list'}
            onPress={() => setSheet({ kind: 'capture', listId: captureInto })}
          />
        </Lifted>
      )}
      <UndoBar bottom={bottom} />
      {sheet && (
        <Sheets
          sheet={sheet}
          onSheet={setSheet}
          onClose={close}
          openList={openList}
          listsSort={listsSort}
          onListsSort={(sort) => {
            setListsSort(sort);
            saveAppState({ listsSort: sort });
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
          onGone={(id) =>
            setStack((before) => before.filter((route) => !('id' in route) || route.id !== id))
          }
        />
      )}
    </View>
  );
}

/** The + button's place: up out of the undo bar's way while that shows (docs/03 §8). */
function Lifted(props: { readonly bottom: number; readonly children: ReactElement }): ReactElement {
  const { notice } = useFlint();
  const up = notice !== null;
  const lift = useAnimatedStyle(() => ({
    transform: [{ translateY: withTiming(up ? -68 : 0, { duration: duration.base }) }],
  }));
  return (
    <Animated.View style={[styles.add, { bottom: props.bottom }, lift]}>
      {props.children}
    </Animated.View>
  );
}

const TABS: readonly { readonly tab: Tab; readonly label: string; readonly icon: IconName }[] = [
  { tab: 'today', label: 'Today', icon: 'today' },
  { tab: 'inbox', label: 'Inbox', icon: 'inbox' },
  { tab: 'lists', label: 'Lists', icon: 'lists' },
];
const TAB_WIDTH = 96;

/** MOB-01: three tabs; the pill glides to the chosen one (docs/03 §8). */
function NavBar(props: {
  readonly tab: Tab;
  readonly inbox: number;
  readonly bottom: number;
  readonly onTab: (tab: Tab) => void;
}): ReactElement {
  const at = TABS.findIndex(({ tab }) => tab === props.tab);
  const pill = useAnimatedStyle(() => ({
    transform: [{ translateX: withTiming(at * TAB_WIDTH, { duration: duration.base }) }],
  }));
  return (
    <View style={[styles.navbar, { paddingBottom: props.bottom }]}>
      <View style={styles.tabs} accessibilityRole="tablist">
        <Animated.View style={[styles.pill, pill]} />
        {TABS.map(({ tab, label, icon }) => {
          const on = tab === props.tab;
          return (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => props.onTab(tab)}
              style={styles.tab}
            >
              <View style={styles.tabIcon}>
                <Icon name={icon} color={on ? color.strongFg : color.textSecondary} />
              </View>
              <Text style={[styles.tabLabel, on && styles.tabLabelOn]}>
                {tab === 'inbox' && props.inbox > 0 ? `${label} · ${props.inbox}` : label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Sheets(props: {
  readonly sheet: SheetState;
  readonly onSheet: (sheet: SheetState | null) => void;
  readonly onClose: () => void;
  readonly openList: (list: Pick<ListSummary, 'id' | 'mode'>) => void;
  readonly listsSort: ListsSort;
  readonly onListsSort: (sort: ListsSort) => void;
  readonly tempSort: TempSort | null;
  readonly onTempSort: (sort: TempSort | null) => void;
  readonly onConverted: (id: string, mode: 'tasks' | 'note') => void;
  readonly onGone: (id: string) => void;
}): ReactElement {
  const { act, workspace } = useFlint();
  const { sheet, onSheet, onClose } = props;
  switch (sheet.kind) {
    case 'capture':
      return <Capture listId={sheet.listId} onClose={onClose} />;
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
          onPick={(listId) => {
            onClose();
            void act((flint, at) => flint.moveTo(sheet.task.key, listId, at));
          }}
        />
      );
    case 'reminder':
      return (
        <ReminderSheet
          has={sheet.task.reminder !== null}
          off={sheet.task.reminder?.state === 'off'}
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
              icon="trash"
              text="Delete"
              onPress={() => {
                onClose();
                void act((flint, at) => flint.deleteTask(task.key, at));
              }}
            />
          </View>
        </Sheet>
      );
    }
    case 'new': {
      const make = (mode: 'tasks' | 'note') => (name: string) => {
        onClose();
        void act((flint, at) => flint.newList(name, mode, at)).then((done) => {
          if (done) props.openList({ id: done.listId, mode });
        });
      };
      return (
        <NameSheet
          title="New list or note"
          name=""
          problem={(name) => workspace.nameProblem(name)}
          onClose={onClose}
          actions={[
            { label: 'New list', onPress: make('tasks') },
            { label: 'New note', onPress: make('note') },
          ]}
          extra={{ label: 'New group', onPress: () => onSheet({ kind: 'newGroup' }) }}
        />
      );
    }
    case 'list': {
      const { list } = sheet;
      const inbox = list.id === INBOX;
      const items = workspace.listsView().items;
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
          title={list.name}
          onClose={onClose}
          choices={[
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
                      void act((flint, at) => flint.convertList(list.id, at)).then((done) => {
                        if (done)
                          props.onConverted(list.id, list.mode === 'note' ? 'tasks' : 'note');
                      }),
                  },
                  {
                    label: 'Delete',
                    icon: 'trash' as const,
                    onPress: () =>
                      Alert.alert(`Delete ${list.name}?`, 'It goes to Trash for 30 days.', [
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
        .listsView()
        .items.flatMap((item) => (item.kind === 'group' ? [item] : []));
      const place = (to: string | null, index: number) => () =>
        void act((flint) => flint.placeList(list.id, { group: to, index }));
      return (
        <ChoiceSheet
          title={`Move ${list.name} to`}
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
    case 'newGroup':
      return (
        <NameSheet
          title="New group"
          name=""
          problem={(name) => workspace.groupNameProblem(name)}
          onClose={onClose}
          actions={[
            {
              label: 'Make the group',
              onPress: (name) => {
                onClose();
                void act((flint) => flint.newGroup(name, sheet.listId));
              },
            },
          ]}
        />
      );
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
            {
              label: 'Delete the group, keep its lists',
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
          name={sheet.group.name}
          problem={(name) => workspace.groupNameProblem(name, sheet.group.id)}
          onClose={onClose}
          actions={[
            {
              label: 'Rename',
              onPress: (name) => {
                onClose();
                void act((flint) => flint.renameGroup(sheet.group.id, name));
              },
            },
          ]}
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
        on: props.listsSort === sort,
        onPress: () => props.onListsSort(sort),
      });
      return (
        <ChoiceSheet
          title="Sort lists"
          onClose={onClose}
          choices={[
            choice('My order', 'manual'),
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
          name={sheet.list.name}
          problem={(name) => workspace.nameProblem(name, sheet.list.id)}
          onClose={onClose}
          actions={[
            {
              label: 'Rename',
              onPress: (name) => {
                onClose();
                void act((flint) => flint.renameList(sheet.list.id, name));
              },
            },
          ]}
        />
      );
    case 'allow': {
      const answered = (): void => {
        saveAppState({ askedReminders: true });
        onClose();
      };
      return (
        <Sheet label="Reminders on time" onClose={answered}>
          <Text style={styles.sheetTitle}>Let reminders ring on time</Text>
          <Text style={styles.sheetText}>
            Android asks two things before Flint may ring at the exact minute: to show
            notifications, and to use alarms. On the page that opens, turn on “Allow setting alarms
            and reminders”, then come back.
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
  add: { position: 'absolute', right: 18 },
  navbar: {
    alignItems: 'center',
    backgroundColor: color.groundSidebar,
    borderTopWidth: 1,
    borderTopColor: color.edgeDivider,
  },
  tabs: { flexDirection: 'row', height: 79, alignItems: 'center' },
  tab: { width: TAB_WIDTH, height: 79, alignItems: 'center', justifyContent: 'center', gap: 4 },
  tabIcon: { width: 60, height: 32, alignItems: 'center', justifyContent: 'center' },
  pill: {
    position: 'absolute',
    left: (TAB_WIDTH - 60) / 2,
    top: 12,
    width: 60,
    height: 32,
    borderRadius: 16,
    backgroundColor: color.strongBg,
  },
  tabLabel: {
    fontFamily: font.regular,
    fontSize: 12.5,
    lineHeight: 18,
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
