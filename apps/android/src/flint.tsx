import * as Haptics from 'expo-haptics';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { phoneFiles } from '../modules/flint-files';
import { appState } from './app-state';
import { applyReminderActions, syncReminders } from './reminders';
import { NameProblem, Workspace, type Done } from './workspace/workspace';

/** The undo bar's text (MOB-10): what was done, or that it couldn't be. */
export interface Notice {
  readonly id: number;
  readonly text: string;
  readonly undo: boolean;
}

interface Flint {
  readonly workspace: Workspace;
  /** Now, to the minute: what is due and overdue follows it. */
  readonly now: Date;
  readonly notice: Notice | null;
  /** Runs a change and shows the undo bar; a failure is said there, never silent. */
  readonly act: (
    change: (flint: Workspace, now: Date) => Promise<Done | null>,
    options?: { readonly quiet?: boolean },
  ) => Promise<Done | null>;
  /** Says something in the undo bar's place. */
  readonly say: (text: string) => void;
  readonly undo: () => void;
  readonly dismiss: () => void;
}

const FlintContext = createContext<Flint | null>(null);
/** MOB-10: about 5 seconds. */
const NOTICE_MS = 5_000;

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
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const notices = useRef(0);

  const say = useCallback((text: string, undo: boolean): void => {
    setNotice({ id: ++notices.current, text, undo });
  }, []);

  useEffect(() => {
    Workspace.open(phoneFiles, new Date()).then(
      (opened) => {
        setWorkspace(opened);
        opened.cleanAttachments(new Date(), appState().draftFiles ?? []).catch(() => undefined);
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  }, []);

  // Coming back to Flint: what was done from notifications, then the alarms.
  useEffect(() => {
    if (!workspace) return undefined;
    const wake = (): void => {
      setNow(new Date());
      applyReminderActions(workspace)
        .then(() => syncReminders(workspace, new Date()))
        .catch(() => say('A reminder couldn’t be updated', false));
    };
    wake();
    const unsubscribe = workspace.subscribe(() => {
      setVersion(workspace.version);
      setNow(new Date());
      syncReminders(workspace, new Date());
    });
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
      state.remove();
      focus.remove();
      clearTimeout(timer);
    };
  }, [workspace, say]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const value = useMemo<Flint | null>(() => {
    void version;
    if (!workspace) return null;
    return {
      workspace,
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
          say('That couldn’t be saved. Nothing was changed.', false);
          return null;
        }
      },
      say: (text) => say(text, false),
      undo: () => {
        setNotice(null);
        workspace.undo(new Date()).catch(() => say('That couldn’t be undone', false));
      },
      dismiss: () => setNotice(null),
    };
  }, [workspace, now, notice, version, say]);

  if (problem !== null) return props.onProblem(problem);
  return value && <FlintContext.Provider value={value}>{props.children}</FlintContext.Provider>;
}
