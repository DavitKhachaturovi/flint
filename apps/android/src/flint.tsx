import { PERSONAL_SPACE } from '@flint/core/spaces';
import * as Haptics from 'expo-haptics';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { appState, saveAppState } from './app-state';
import { openFlint, type OpenFlint } from './open-flint';
import { applyReminderActions, syncReminders } from './reminders';
import type { Accounts } from './spaces/accounts';
import type { SpaceMoves } from './spaces/moves';
import type { PhoneSpaces } from './spaces/spaces';
import { syncInBackground } from './sync/background';
import type { MobileChoice, MobileData, MobileView } from './sync/mobile-data';
import { pausedText } from './sync/words';
import type { SyncService, SyncView } from './sync/service';
import { onTaken, showNow, showSoon, takeFromHomeScreen } from './widgets';
import { NameProblem, NotYet, type Done, type Workspace } from './workspace/workspace';

/** The undo bar's text (MOB-10): what was done, or that it couldn't be. */
export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly undo: boolean;
  /** What can be done about it, in Undo's place; it stays longer then. */
  readonly way?: { readonly label: string; readonly run: () => void };
}

interface Flint {
  readonly workspace: Workspace;
  readonly sync: SyncService;
  readonly syncView: SyncView;
  /** The accounts and spaces of this phone (SPACE-11, D-224). */
  readonly accounts: Accounts;
  readonly spaces: PhoneSpaces;
  readonly moves: SpaceMoves;
  /** An invite, from its link to the space on this phone (SPACE-06). */
  readonly joining: OpenFlint['joining'];
  readonly leaveSpace: OpenFlint['leaveSpace'];
  readonly makeSpace: OpenFlint['makeSpace'];
  readonly inviteTo: OpenFlint['inviteTo'];
  /** What syncs on mobile data (D-224 Q3). */
  readonly mobile: MobileData;
  readonly mobileView: MobileView;
  readonly chooseMobile: (choice: MobileChoice) => void;
  /** The space Lists and Notes show, `personal` for your own: the same one, also after a restart. */
  readonly space: string;
  readonly showSpace: (id: string) => void;
  /** Now, to the minute: what is due and overdue follows it. */
  readonly now: Date;
  readonly notice: Notice | null;
  /** Runs a change and shows the undo bar; a failure is said there, never silent. */
  readonly act: (
    change: (flint: Workspace, now: Date) => Promise<Done | null>,
    options?: { readonly quiet?: boolean },
  ) => Promise<Done | null>;
  /** Says something in the undo bar's place; `way`: what can be done about it. */
  readonly say: (text: string, way?: Notice['way']) => void;
  readonly undo: () => void;
  readonly dismiss: () => void;
}

export const FlintContext = createContext<Flint | null>(null);
/** MOB-10: about 5 seconds. */
const NOTICE_MS = 5_000;
/** One with something to decide. */
const CHOICE_MS = 12_000;

export function useFlint(): Flint {
  const flint = useContext(FlintContext);
  if (!flint) throw new Error('outside FlintProvider');
  return flint;
}

export const tick = (): void => {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
};

export function FlintProvider(props: {
  readonly children: ReactNode;
  readonly onProblem: (message: string) => ReactElement;
}): ReactElement | null {
  const [opened, setOpened] = useState<OpenFlint | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    openFlint().then(
      (flint) => {
        setOpened(flint);
        flint.workspace
          .cleanAttachments(new Date(), appState().draftFiles ?? [])
          .catch(() => undefined);
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  }, []);

  if (problem !== null) return props.onProblem(problem);
  return opened && <Running {...opened}>{props.children}</Running>;
}

function Running({
  workspace,
  sync,
  accounts,
  spaces,
  moves,
  joining,
  leaveSpace,
  makeSpace,
  inviteTo,
  mobile,
  chooseMobile,
  setFront,
  children,
}: OpenFlint & { readonly children: ReactNode }): ReactElement {
  const syncView = useSyncExternalStore(sync.subscribe, () => sync.view);
  const [now, setNow] = useState(() => new Date());
  const [version, setVersion] = useState(0);
  const spacesView = useSyncExternalStore(spaces.subscribe, () => spaces.view);
  const offers = useSyncExternalStore(spaces.subscribe, () => spaces.offers);
  const mobileView = useSyncExternalStore(mobile.subscribe, () => mobile.view);
  const [chosen, setChosen] = useState(() => appState().space ?? PERSONAL_SPACE);
  // (One that is gone from this phone shows your own again.)
  const space = workspace.spaces().some(({ id }) => id === chosen) ? chosen : PERSONAL_SPACE;
  const showSpace = useCallback((id: string): void => {
    setChosen(id);
    saveAppState({ space: id });
  }, []);
  const [notice, setNotice] = useState<Notice | null>(null);
  const notices = useRef(0);

  const say = useCallback((text: string, undo: boolean, way?: Notice['way']): void => {
    setNotice({ id: ++notices.current, text, undo, ...(way && { way }) });
  }, []);

  // SYNC-01, D-222: another device moved your lists, so this phone pauses: said once for each move,
  // when Flint can be seen. The cloud's "!" stays.
  const pausedBy = syncView.phase === 'moved' ? syncView.moved : null;
  const pausedKey = pausedBy && `${pausedBy.provider} ${pausedBy.account} ${pausedBy.at}`;
  useEffect(() => {
    if (!pausedBy || pausedKey === null || appState().toldMoved === pausedKey) return undefined;
    const tell = (): void => {
      if (AppState.currentState !== 'active' || appState().toldMoved === pausedKey) return;
      saveAppState({ toldMoved: pausedKey });
      say(pausedText(pausedBy), false, {
        label: 'Switch too',
        run: () => {
          setNotice(null);
          void sync.follow().then(() => {
            const { switchError } = sync.view;
            if (switchError !== null) say(switchError, false);
          });
        },
      });
    };
    tell();
    const state = AppState.addEventListener('change', tell);
    return () => state.remove();
    // (`pausedBy` is a new object with every sync; its key says whether it is another move.)
  }, [pausedKey]);

  // Sync knows whether Flint is in front, and goes on in the background while something syncs.
  useEffect(() => {
    setFront(AppState.currentState === 'active');
    const state = AppState.addEventListener('change', (next) => setFront(next === 'active'));
    return () => state.remove();
  }, [setFront]);
  const forSpaces = useSyncExternalStore(accounts.subscribe, () => accounts.forSpaces().length);
  const syncing = (syncView.email !== null && syncView.mode !== null) || forSpaces > 0;
  useEffect(() => void syncInBackground(syncing), [syncing]);

  /** What was written on the home screen and can't be saved is said once, not every minute. */
  const unsaved = useRef(false);
  // Coming back to Flint: what was done from notifications and the home screen, then the alarms.
  useEffect(() => {
    const wake = (): void => {
      setNow(new Date());
      applyReminderActions(workspace)
        .then(() => syncReminders(workspace, sync.view.email, new Date()))
        .catch(() => say('A reminder couldn’t be updated', false));
      const taken = takeFromHomeScreen(workspace).then((left) => {
        if (left > 0 && !unsaved.current)
          say('Something from the home screen couldn’t be saved yet. Flint keeps it.', false);
        unsaved.current = left > 0;
        // (The day, or what is overdue, may be another than when they were drawn.)
        showNow(workspace);
      });
      taken.catch((error: unknown) => console.log(`home screen: ${String(error)}`));
    };
    wake();
    const unsubscribe = workspace.subscribe(() => {
      setVersion(workspace.version);
      setNow(new Date());
      syncReminders(workspace, sync.view.email, new Date());
      showSoon(workspace);
    });
    // Undo would take back what came from the home screen, not what its bar says.
    const taken = onTaken(() => setNotice((shown) => (shown?.undo ? null : shown)));
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') wake();
    });
    // The notification shade closing: Done or Snooze may have been pressed over Flint.
    const focus = AppState.addEventListener('focus', wake);
    let timer: ReturnType<typeof setTimeout>;
    const minute = (): void => {
      timer = setTimeout(
        () => {
          wake();
          minute();
        },
        60_050 - (Date.now() % 60_000),
      );
    };
    minute();
    return () => {
      unsubscribe();
      taken();
      state.remove();
      focus.remove();
      clearTimeout(timer);
    };
  }, [workspace, say]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.way ? CHOICE_MS : NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const value = useMemo<Flint>(() => {
    void [version, spacesView, offers, forSpaces];
    return {
      workspace,
      sync,
      syncView,
      accounts,
      spaces,
      moves,
      joining,
      leaveSpace,
      makeSpace,
      inviteTo,
      mobile,
      mobileView,
      chooseMobile,
      space,
      showSpace,
      now,
      notice,
      act: async (change, options) => {
        try {
          const done = await change(workspace, new Date());
          if (done && !options?.quiet) say(done.label, true);
          return done;
        } catch (error) {
          // A name that can't be used is said beside the field.
          if (error instanceof NameProblem) throw error;
          if (error instanceof NotYet) {
            say(error.message, false);
            return null;
          }
          say('That couldn’t be saved. Nothing was changed.', false);
          return null;
        }
      },
      say: (text, way) =>
        say(
          text,
          false,
          way && {
            label: way.label,
            run: () => {
              setNotice(null);
              way.run();
            },
          },
        ),
      undo: () => {
        setNotice(null);
        workspace.undo(new Date()).catch(() => say('That couldn’t be undone', false));
      },
      dismiss: () => setNotice(null),
    };
  }, [
    workspace,
    sync,
    syncView,
    accounts,
    spaces,
    moves,
    joining,
    leaveSpace,
    makeSpace,
    inviteTo,
    mobile,
    mobileView,
    chooseMobile,
    spacesView,
    offers,
    forSpaces,
    space,
    showSpace,
    now,
    notice,
    version,
    say,
  ]);

  return <FlintContext.Provider value={value}>{children}</FlintContext.Provider>;
}
