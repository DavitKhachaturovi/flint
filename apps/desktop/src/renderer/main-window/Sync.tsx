/**
 * Google Drive sync in the main window (SYNC-01, D-161, mockup 13): the status button and its
 * popover, the setup question, Choose what syncs, the stop dialog and sync's other questions. The
 * status comes from main (`useSync`); every change goes back as a `SyncAction`.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  syncCounts,
  syncedAgo,
  waitingText,
  type SyncAction,
  type SyncEverythingPreview,
  type SyncMode,
  type SyncStatusView,
} from '../../shared/sync.js';
import type { ListSummary, SidebarItem } from '../../shared/ipc.js';
import { PROVIDERS, providerOf } from '../../shared/providers.js';
import { SLOW_SYNC_MS, settledPhase, shownPhase } from '@flint/core/sync';
import { createPortal } from 'react-dom';
import { nudgeElement } from '../ui/motion.js';
import { CloudIcon, type CloudMark } from './icons.js';

export const SYNC_OFF: SyncStatusView = {
  phase: 'unavailable',
  provider: 'google',
  moving: null,
  moved: null,
  switchError: null,
  switchOther: false,
  signing: null,
  left: null,
  email: null,
  lastSync: null,
  folderId: null,
  folderPath: null,
  mode: null,
  synced: [],
  syncedGroups: [],
  notices: [],
  problem: null,
  conflicts: [],
  remoteOnly: [],
  remoteGroups: [],
  linked: {},
  device: '',
  connectError: null,
  devices: [],
  newer: [],
};

/** Sync's status for any component (the sidebar's clouds, headers, the editor's conflict cards). */
export const SyncContext = createContext<SyncStatusView>(SYNC_OFF);

export function useSyncStatus(): SyncStatusView {
  return useContext(SyncContext);
}

/** Main's status, kept current. */
export function useSync(): SyncStatusView {
  const [status, setStatus] = useState<SyncStatusView>(SYNC_OFF);
  useEffect(() => {
    void window.flintMain.syncStatus().then(setStatus);
    window.flintMain.onSyncChanged(setStatus);
  }, []);
  return status;
}

export function act(action: SyncAction): Promise<void> {
  return window.flintMain.syncAct(action);
}

export function isConnected(status: SyncStatusView): boolean {
  return ['synced', 'syncing', 'offline', 'attention', 'moving', 'moved'].includes(status.phase);
}

/** Whether a list or note syncs on this PC. */
export function listSyncs(status: SyncStatusView, id: string): boolean {
  return isConnected(status) && status.synced.includes(id);
}

export function groupSyncs(status: SyncStatusView, id: string): boolean {
  return isConnected(status) && status.syncedGroups.includes(id);
}

/** The status button's mark: synced, syncing, offline, needs attention; plain before connecting. */
export function cloudMark(phase: SyncStatusView['phase']): CloudMark {
  switch (phase) {
    case 'synced':
      return 'check';
    case 'syncing':
    case 'moving':
      return 'arrow';
    case 'offline':
      return 'slash';
    case 'attention':
    case 'moved':
      return 'alert';
    default:
      return 'none';
  }
}

/**
 * The phase a cloud shows: a run only once it is slow, so that it keeps still while the user types (D-215).
 */
export function useSteadyPhase<P extends string>(phase: P): P {
  const [seen, setSeen] = useState({ phase, settled: settledPhase(phase, null), slow: false });
  // Kept with the phase it belongs to, so the first frame of a new one is right already.
  const now =
    seen.phase === phase
      ? seen
      : { phase, settled: settledPhase(phase, seen.settled), slow: false };
  if (now !== seen) setSeen(now);
  useEffect(() => {
    if (phase !== 'syncing') return undefined;
    const timer = setTimeout(() => setSeen((last) => ({ ...last, slow: true })), SLOW_SYNC_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return shownPhase(phase, now.settled, now.slow);
}

/** A minute's tick, for "2 min ago". */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** "3 lists, 1 note and 1 group" for what syncs on this PC. */
export function syncSummary(
  status: SyncStatusView,
  lists: readonly ListSummary[],
  and = true,
): string {
  const synced = lists.filter((list) => status.synced.includes(list.id));
  return syncCounts(
    synced.filter((list) => list.mode === 'tasks').length,
    synced.filter((list) => list.mode === 'note').length,
    status.syncedGroups.length,
    and,
  );
}

/** Settings' Chosen items line: "Personal (Groceries, Watch list, Trip ideas), Reading." */
export function chosenNames(
  status: SyncStatusView,
  lists: readonly ListSummary[],
  items: readonly SidebarItem[],
): string {
  const name = (id: string): string => lists.find((list) => list.id === id)?.name ?? '';
  const parts: string[] = [];
  const inGroups = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'group' || !status.syncedGroups.includes(item.id)) continue;
    const members = item.lists.filter((id) => status.synced.includes(id));
    members.forEach((id) => inGroups.add(id));
    parts.push(`${item.name}${members.length > 0 ? ` (${members.map(name).join(', ')})` : ''}`);
  }
  for (const list of lists) {
    if (status.synced.includes(list.id) && !inGroups.has(list.id)) parts.push(list.name);
  }
  return parts.length > 0 ? `${parts.join(', ')}.` : 'Nothing yet.';
}

/** The popover's state line. */
function stateLine(status: SyncStatusView): { title: string; detail: string } {
  const place = (provider: SyncStatusView['provider']): string => PROVIDERS[provider].cloud;
  switch (status.phase) {
    case 'syncing':
      return { title: 'Syncing…', detail: status.email ?? '' };
    case 'moving':
      return {
        title: `Moving to ${place(status.moving?.to ?? 'google')}…`,
        detail: 'You can go on working',
      };
    case 'moved':
      return {
        title: 'Paused',
        detail: `Your lists moved to ${place(status.moved?.provider ?? 'google')}`,
      };
    case 'offline':
      return { title: 'Offline', detail: "Changes sync when you're back" };
    case 'attention':
      return { title: 'Needs attention', detail: status.problem?.message ?? '' };
    default:
      return { title: 'Synced', detail: '' };
  }
}

/** A floating layer that closes on a click outside or Esc (the popover; SPACE-03's menu too). */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    const down = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [ref, onClose]);
}

/** A space's cloud, in its line's place of the button below: a click opens its people and state. */
export function SpaceCloud(props: {
  readonly name: string;
  readonly phase: 'syncing' | 'synced' | 'offline' | 'attention';
  readonly problem: string;
  readonly onOpen: (at: DOMRect) => void;
}): ReactElement {
  const phase = useSteadyPhase(props.phase);
  const title =
    phase === 'synced'
      ? 'Synced'
      : phase === 'offline'
        ? 'Offline · changes sync when you’re back'
        : phase === 'attention'
          ? `Needs attention · ${props.problem}`
          : 'Syncing…';
  return (
    <button
      type="button"
      className="sync-button space-cloud"
      aria-label={`${props.name}: ${title}`}
      title={title}
      onClick={(event) => props.onOpen(event.currentTarget.getBoundingClientRect())}
    >
      <CloudIcon size={16} mark={cloudMark(phase)} />
    </button>
  );
}

/**
 * The sync status button, left of the sort and + buttons: a click opens the popover; before Drive
 * is connected it opens Settings → Sync & accounts.
 */
export function SyncButton(props: {
  readonly status: SyncStatusView;
  readonly lists: readonly ListSummary[];
  readonly onSettings: () => void;
  readonly onOpen: (listId: string) => void;
  /** Opens the card from elsewhere (a toast's Show); null while the button isn't there. */
  readonly show?: React.RefObject<(() => void) | null>;
}): ReactElement {
  const { status, lists, onSettings, onOpen, show } = props;
  const [open, setOpen] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!show) return;
    show.current = () => setOpen(button.current?.getBoundingClientRect() ?? null);
    return () => {
      show.current = null;
    };
  }, [show]);
  const { cloud } = providerOf(status);
  const phase = useSteadyPhase(status.phase);
  const label =
    phase === 'synced'
      ? `Synced with ${cloud}`
      : phase === 'syncing'
        ? `Syncing with ${cloud}`
        : phase === 'moving'
          ? `Moving your lists to ${PROVIDERS[status.moving?.to ?? 'google'].cloud}`
          : phase === 'moved'
            ? 'Sync is paused: your lists moved'
            : phase === 'offline'
              ? 'Offline'
              : phase === 'attention'
                ? 'Sync needs attention'
                : 'Sync your own lists';
  return (
    <>
      <button
        ref={button}
        type="button"
        className={open ? `sync-button on phase-${phase}` : `sync-button phase-${phase}`}
        aria-label={label}
        title={label}
        onClick={(event) => {
          if (!isConnected(status)) {
            onSettings();
            return;
          }
          setOpen(open ? null : event.currentTarget.getBoundingClientRect());
        }}
      >
        <span className="sync-cloud" key={phase}>
          <CloudIcon size={16} width={1.9} mark={cloudMark(phase)} />
        </span>
        {(phase === 'attention' || phase === 'moved') && <span className="sync-dot" />}
      </button>
      {open &&
        createPortal(
          <SyncPopover
            at={open}
            status={status}
            lists={lists}
            onClose={() => setOpen(null)}
            onSettings={() => {
              setOpen(null);
              onSettings();
            }}
            onOpen={(id) => {
              setOpen(null);
              onOpen(id);
            }}
          />,
          document.body,
        )}
    </>
  );
}

function SyncPopover(props: {
  readonly at: DOMRect;
  readonly status: SyncStatusView;
  readonly lists: readonly ListSummary[];
  readonly onClose: () => void;
  readonly onSettings: () => void;
  readonly onOpen: (listId: string) => void;
}): ReactElement {
  const { at, status, lists, onClose, onSettings, onOpen } = props;
  const card = useRef<HTMLDivElement>(null);
  useDismiss(card, onClose);
  const now = useMinute();
  const line = stateLine(status);
  const detail =
    status.phase === 'synced'
      ? `${syncedAgo(status.lastSync, now)}${status.email ? ` · ${status.email}` : ''}`
      : line.detail;
  const problem = status.problem;
  return (
    <div
      ref={card}
      className="sync-popover"
      role="dialog"
      aria-label={`${providerOf(status).cloud} sync`}
      style={{ left: Math.max(8, at.left - 100), top: at.bottom + 6 }}
    >
      <div className="sync-popover-head">
        <span className="tile strong sync-popover-tile">
          <CloudIcon size={15} mark={cloudMark(status.phase)} />
        </span>
        <div className="sync-popover-state">
          <span className="sync-popover-title">{line.title}</span>
          <span className="sync-popover-detail">{detail}</span>
        </div>
      </div>
      <p className="sync-popover-summary">
        {syncSummary(status, lists)} {syncSummary(status, lists) === 'Nothing' ? 'syncs' : 'sync'}{' '}
        with {providerOf(status).cloud}. Everything else stays on this PC.
      </p>
      {(status.conflicts.length > 0 || status.newer.length > 0 || problem) && (
        <div className="sync-popover-more">
          {status.conflicts.map((conflict) => (
            <button
              key={conflict.listId}
              type="button"
              className="sync-popover-row"
              onClick={() => onOpen(conflict.listId)}
            >
              {conflict.count === 1 ? '1 conflict' : `${conflict.count} conflicts`} in{' '}
              {conflict.name}
            </button>
          ))}
          {status.newer.map((item) => (
            <button
              key={item.listId}
              type="button"
              className="sync-popover-row"
              onClick={() => onOpen(item.listId)}
            >
              {item.name} needs a newer Flint
            </button>
          ))}
          {problem && <ProblemRow problem={problem} provider={status.provider} />}
        </div>
      )}
      <div className="sync-popover-foot">
        <button type="button" className="quiet-button" onClick={onSettings}>
          Sync settings…
        </button>
        {status.phase === 'moved' ? (
          <button
            type="button"
            className="primary-button small"
            onClick={() => {
              // Where it waits for the sign-in, and says so if it fails.
              onSettings();
              void act({ kind: 'follow' });
            }}
          >
            Switch this PC too…
          </button>
        ) : (
          <button
            type="button"
            className="primary-button small"
            disabled={status.phase === 'syncing' || status.phase === 'moving'}
            onClick={() => void act({ kind: 'sync-now' })}
          >
            Sync now
          </button>
        )}
      </div>
    </div>
  );
}

/** A problem and the one action that fixes it (D-161 Q8). */
export function ProblemRow(props: {
  readonly problem: NonNullable<SyncStatusView['problem']>;
  readonly provider: SyncStatusView['provider'];
}): ReactElement {
  const { problem } = props;
  const place = PROVIDERS[props.provider];
  if (problem.kind === 'update') {
    // SYNC-02 (D-166): Drive's folder needs a newer Flint; nothing here changes meanwhile.
    return (
      <div className="sync-problem">
        <span>
          Update Flint to keep syncing.{' '}
          {problem.raisedBy
            ? `The Flint folder in ${place.short} was updated by ${problem.raisedBy}.`
            : `The Flint folder in ${place.short} was updated by a newer Flint.`}
        </span>
        <button
          type="button"
          className="secondary-button small"
          onClick={() => void act({ kind: 'update-flint' })}
        >
          Update Flint
        </button>
      </div>
    );
  }
  if (problem.kind === 'auth') {
    return (
      <div className="sync-problem">
        <span>Needs attention · sign in again</span>
        <button
          type="button"
          className="secondary-button small"
          onClick={() => void act({ kind: 'connect' })}
        >
          Sign in again
        </button>
      </div>
    );
  }
  if (problem.kind === 'folder-gone') {
    return (
      <div className="sync-problem">
        <span>The Flint folder is in {place.trash}</span>
        <span className="sync-problem-actions">
          <button
            type="button"
            className="secondary-button small"
            onClick={() => void act({ kind: 'restore-in-drive' })}
          >
            Restore it in {place.short}
          </button>
          <button
            type="button"
            className="quiet-button small"
            onClick={() => void act({ kind: 'new-folder' })}
          >
            Start a new folder
          </button>
        </span>
      </div>
    );
  }
  if (problem.kind === 'quota') {
    // D-199: what waits, that nothing is lost, and that it goes on by itself.
    const waits = waitingText(problem);
    const one = (problem.waiting?.length ?? 0) + (problem.files?.length ?? 0) === 1;
    return (
      <div className="sync-problem">
        <span>
          {place.cloud} is full.{waits !== '' && ` Not syncing: ${waits}.`}
          {waits === '' ? ' Your changes are' : one ? ' It’s' : ' They’re'} safe on this PC and will
          sync by {one ? 'itself' : 'themselves'} once there’s room.
        </span>
        <span className="sync-problem-actions">
          <button
            type="button"
            className="secondary-button small"
            onClick={() => void act({ kind: 'free-space', provider: props.provider })}
          >
            Free up space
          </button>
        </span>
      </div>
    );
  }
  return (
    <div className="sync-problem">
      <span>{problem.message}</span>
    </div>
  );
}

/**
 * What had the focus when a dialog opened gets it back when the dialog goes; when that is gone too
 * (its row now shows other buttons), the first button of its row, or of its settings section.
 */
function useGiveBack(card: React.RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const own = card.current;
    const from = document.activeElement;
    if (!on || !own || !(from instanceof HTMLElement) || from === document.body) return;
    const places = [
      from.closest<HTMLElement>('.settings-row'),
      from.closest<HTMLElement>('.settings-section'),
    ];
    return () => {
      const now = document.activeElement;
      // Someone moved the focus on purpose meanwhile: it stays there.
      if (now !== null && now !== document.body && !own.contains(now)) return;
      const usable = (element: HTMLElement | null | undefined): element is HTMLElement =>
        element?.isConnected === true && element.closest('[inert]') === null;
      const to = usable(from)
        ? from
        : places
            .filter(usable)
            .map((place) => place.querySelector<HTMLElement>('button:not(:disabled)'))
            .find(usable);
      to?.focus({ preventScroll: true });
    };
  }, [card, on]);
}

/** A dialog over a dim, as the palette's layer is (it closes on Esc or a click outside). */
export function SyncDialog(props: {
  readonly label: string;
  readonly className?: string;
  readonly onClose: () => void;
  /** Enter before anything in it was reached: its main button. */
  readonly onEnter?: (close: () => void) => void;
  /** The focus goes back to the button that opened it. */
  readonly giveBack?: boolean;
  readonly children: (close: () => void) => ReactNode;
}): ReactElement {
  const { label, onClose, children } = props;
  const [leaving, setLeaving] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  /** D-198: something was typed in it: a click outside no longer closes it, only Esc and Cancel. */
  const typed = useRef(false);
  const holdsText = (): boolean =>
    typed.current &&
    card.current !== null &&
    // The addresses already added are chips; their field is empty again.
    (card.current.querySelector('.space-chip') !== null ||
      (
        [...card.current.querySelectorAll('input, textarea')] as (
          HTMLInputElement | HTMLTextAreaElement
        )[]
      ).some((field) => field.value.trim() !== ''));
  useGiveBack(card, props.giveBack === true);
  useLayoutEffect(() => card.current?.focus(), []);
  const close = (): void => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) onClose();
    else setLeaving(true);
  };
  return (
    <div
      className={leaving ? 'palette-layer sync-layer leaving' : 'palette-layer sync-layer'}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!holdsText()) return close();
        // The caret stays where it was; the card says no with a nudge.
        event.preventDefault();
        if (card.current) nudgeElement(card.current, 'right');
      }}
      onAnimationEnd={(event) => {
        if (leaving && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={card}
        onInput={() => (typed.current = true)}
        className={`palette sync-dialog ${props.className ?? ''}`}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          // The dialog is modal: its keys are its own.
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          } else if (
            event.key === 'Enter' &&
            props.onEnter &&
            !leaving &&
            // Not the Enter that opened it, still held down.
            !event.repeat &&
            event.target === event.currentTarget
          ) {
            event.preventDefault();
            props.onEnter(close);
          }
        }}
      >
        {children(close)}
      </div>
    </div>
  );
}

const MODES: readonly { readonly mode: SyncMode; readonly name: string; readonly text: string }[] =
  [
    {
      mode: 'everything',
      name: 'Everything',
      text: 'All lists, notes and groups, and new ones too. Simplest if this is your own computer.',
    },
    {
      mode: 'chosen',
      name: 'Only what I choose',
      text: 'Nothing syncs until you turn it on for a list, note or group. Good for a work PC.',
    },
  ];

/** What should sync?'s two answers (after a sign-in, and in Start syncing…). */
export function ModeOptions(props: {
  readonly mode: SyncMode;
  readonly onMode: (mode: SyncMode) => void;
}): ReactElement {
  return (
    <div className="sync-options" role="radiogroup" aria-label="What should sync?">
      {MODES.map(({ mode, name, text }) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={props.mode === mode}
          className={props.mode === mode ? 'sync-option on' : 'sync-option'}
          onClick={() => props.onMode(mode)}
        >
          <span className="sync-option-name">
            <span className={props.mode === mode ? 'radio on' : 'radio'} />
            {name}
          </span>
          <span className="sync-caption">{text}</span>
        </button>
      ))}
    </div>
  );
}

/** First-time setup, right after connecting: What should sync? (D-161, mockup "First-time setup"). */
export function SetupDialog(props: {
  readonly status: SyncStatusView;
  readonly onClose: () => void;
}): ReactElement {
  const { status, onClose } = props;
  const [mode, setMode] = useState<SyncMode>('chosen');
  const answer = (close: () => void): void => {
    void act({ kind: 'mode', mode });
    close();
  };
  return (
    <SyncDialog
      label="What should sync?"
      className="sync-setup"
      onClose={onClose}
      onEnter={answer}
      giveBack
    >
      {(close) => (
        <>
          <div className="sync-dialog-head">
            <span className="tile strong sync-popover-tile">
              <CloudIcon size={15} mark="check" />
            </span>
            <div className="sync-popover-state">
              <span className="sync-dialog-title">Connected to {providerOf(status).cloud}</span>
              <span className="sync-popover-detail">
                {status.email ?? ''} · folder {status.folderPath ?? 'My Drive › Flint'}
              </span>
            </div>
          </div>
          <span className="sync-question">What should sync?</span>
          <ModeOptions mode={mode} onMode={setMode} />
          <span className="sync-caption">
            You can change this any time in Settings → Sync & accounts.
          </span>
          <div className="sync-dialog-foot">
            <button type="button" className="primary-button" onClick={() => answer(close)}>
              Continue
            </button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

interface ChooseRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'list' | 'group';
  readonly count?: number;
  readonly inGroup?: string;
}

/** Choose what syncs (D-161 Q1, mockup "Choose items"): on this PC and in Drive, grouped as the sidebar. */
export function ChooseDialog(props: {
  readonly status: SyncStatusView;
  readonly lists: readonly ListSummary[];
  readonly items: readonly SidebarItem[];
  readonly onClose: () => void;
}): ReactElement {
  const { status, lists, items, onClose } = props;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set([...status.synced, ...status.syncedGroups]),
  );
  const local: ChooseRow[] = [];
  const name = (id: string): string => lists.find((list) => list.id === id)?.name ?? id;
  const inbox = lists.find((list) => list.inbox);
  if (inbox) local.push({ id: inbox.id, name: 'Inbox', kind: 'list' });
  for (const item of items) {
    if (item.kind === 'group') {
      local.push({ id: item.id, name: item.name, kind: 'group', count: item.lists.length });
      for (const id of item.lists)
        local.push({ id, name: name(id), kind: 'list', inGroup: item.id });
    } else {
      local.push({ id: item.id, name: name(item.id), kind: 'list' });
    }
  }
  const remote: ChooseRow[] = [];
  const groupsHere = new Set(items.filter((item) => item.kind === 'group').map((item) => item.id));
  for (const group of status.remoteGroups) {
    if (groupsHere.has(group.id)) continue;
    remote.push({ id: group.id, name: group.name, kind: 'group', count: group.lists.length });
  }
  for (const item of status.remoteOnly) {
    if (item.group && !groupsHere.has(item.group)) continue;
    remote.push({ id: item.listId, name: item.name, kind: 'list' });
  }
  const implied = (row: ChooseRow): boolean => row.inGroup !== undefined && ticked.has(row.inGroup);
  const toggle = (id: string): void =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const footer = (() => {
    const chosenLists = lists.filter(
      (list) =>
        ticked.has(list.id) ||
        items.some(
          (item) => item.kind === 'group' && ticked.has(item.id) && item.lists.includes(list.id),
        ),
    );
    const groups = [...ticked].filter(
      (id) => groupsHere.has(id) || status.remoteGroups.some((group) => group.id === id),
    );
    const remoteLists = status.remoteOnly.filter((item) => ticked.has(item.listId)).length;
    return syncCounts(
      chosenLists.filter((list) => list.mode === 'tasks').length + remoteLists,
      chosenLists.filter((list) => list.mode === 'note').length,
      groups.length,
      false,
    );
  })();
  const row = (entry: ChooseRow): ReactElement => {
    const on = ticked.has(entry.id) || implied(entry);
    return (
      <button
        key={`${entry.kind}:${entry.id}`}
        type="button"
        role="checkbox"
        aria-checked={on}
        disabled={implied(entry)}
        className={entry.inGroup ? 'choose-row indented' : 'choose-row'}
        onClick={() => toggle(entry.id)}
      >
        <span
          className={
            on ? (implied(entry) ? 'choose-box on implied' : 'choose-box on') : 'choose-box'
          }
        >
          {on && (
            <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="m5 12 5 5 9-10"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </span>
        {entry.kind === 'group' ? (
          <span className="choose-group">{entry.name}</span>
        ) : (
          <span>{entry.name}</span>
        )}
        {entry.count !== undefined && <span className="nav-count choose-count">{entry.count}</span>}
      </button>
    );
  };
  return (
    <SyncDialog label="Choose what syncs" className="sync-choose" onClose={onClose}>
      {(close) => (
        <>
          <span className="sync-dialog-title">Choose what syncs</span>
          <span className="sync-caption">
            Ticked items sync with {providerOf(status).cloud} on this PC. Items from{' '}
            {providerOf(status).short} come to this PC when you tick them.
          </span>
          <div className="choose-scroll">
            <span className="section-label choose-label">On this PC</span>
            {local.map(row)}
            {remote.length > 0 && (
              <span className="section-label choose-label">
                In {providerOf(status).short}, not on this PC
              </span>
            )}
            {remote.map(row)}
          </div>
          <div className="sync-dialog-foot split">
            <span className="sync-caption">{footer}</span>
            <span className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  void act({ kind: 'choose', ids: [...ticked] });
                  close();
                }}
              >
                Save
              </button>
            </span>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** Stop syncing "<name>" on this PC? (D-161 Q6, mockup "Stop syncing"). */
export function StopDialog(props: {
  readonly id: string;
  readonly name: string;
  readonly mode: 'tasks' | 'note' | 'group';
  /** A group's lists, for its title. */
  readonly lists?: number;
  readonly provider: SyncStatusView['provider'];
  readonly onClose: () => void;
}): ReactElement {
  const { id, name, mode, lists = 0, onClose } = props;
  const [everywhere, setEverywhere] = useState(false);
  const what = mode === 'group' ? 'group' : mode === 'note' ? 'note' : 'list';
  const title =
    mode === 'group'
      ? `Stop syncing "${name}" and its ${lists} ${lists === 1 ? 'list' : 'lists'} on this PC?`
      : `Stop syncing "${name}" on this PC?`;
  return (
    <SyncDialog label={title} className="sync-stop" onClose={onClose}>
      {(close) => (
        <>
          <span className="sync-stop-title">{title}</span>
          <span className="sync-stop-text">
            It stays here as a local {what === 'group' ? 'group' : what}. Other devices keep syncing
            it.
          </span>
          <button
            type="button"
            role="checkbox"
            aria-checked={everywhere}
            className="sync-stop-option"
            onClick={() => setEverywhere(!everywhere)}
          >
            <span className={everywhere ? 'choose-box on' : 'choose-box'}>
              {everywhere && (
                <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="m5 12 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
            <span className="sync-stop-option-text">
              <span className="sync-stop-option-name">
                Also remove from {PROVIDERS[props.provider].short}
              </span>
              <span className="sync-caption">
                Stops syncing on every device. Each device keeps its own copy as a local{' '}
                {what === 'group' ? 'list' : what}.
              </span>
            </span>
          </button>
          <div className="sync-dialog-foot">
            <button type="button" className="quiet-button" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                void act({ kind: 'stop', id, everywhere });
                close();
              }}
            >
              {everywhere ? 'Stop syncing everywhere' : 'Stop syncing'}
            </button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** A question with two buttons (Chosen → Everything). */
export function SyncQuestion(props: {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { title, text, confirm, onConfirm, onClose } = props;
  const answer = (close: () => void): void => {
    onConfirm();
    close();
  };
  return (
    <SyncDialog label={title} className="sync-stop" onClose={onClose} onEnter={answer} giveBack>
      {(close) => (
        <>
          <span className="sync-stop-title">{title}</span>
          <span className="sync-stop-text">{text}</span>
          <div className="sync-dialog-foot">
            <button type="button" className="quiet-button" onClick={close}>
              Cancel
            </button>
            <button type="button" className="primary-button" onClick={() => answer(close)}>
              {confirm}
            </button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** "Sync everything on this PC? …" (D-161 Q9). */
export function everythingText(
  preview: SyncEverythingPreview,
  provider: SyncStatusView['provider'],
): string {
  const start = `${preview.start} ${preview.start === 1 ? 'list or note starts' : 'lists and notes start'} syncing`;
  const from =
    preview.fromDrive > 0
      ? `, and ${preview.fromDrive} from ${PROVIDERS[provider].short} ${preview.fromDrive === 1 ? 'comes' : 'come'} to this PC${
          preview.stoppedHere > 0
            ? ` (including ${preview.stoppedHere} you stopped syncing here)`
            : ''
        }`
      : '';
  return `${start}${from}.`;
}
