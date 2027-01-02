import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import whatsNewText from '../../../../../docs/whats-new.md?raw';
import { bodyHtml } from '../../shared/body-markdown.js';
import type { FolderChoice, OnboardingState, TourEvent } from '../../shared/ipc.js';
import { entriesSince, readWhatsNew, type WhatsNewEntry } from '../../shared/whats-new.js';
import flintIcon from '../../../../../assets/icon/flint-icon-512.svg';
import { displayAccelerator } from '../../shared/accelerator.js';
import { FOCUS_ID } from '../../shared/focus.js';
import {
  AgentIcon,
  CheckIcon,
  CloseIcon,
  CloudIcon,
  FocusIcon,
  LockIcon,
  PeopleIcon,
  ReminderBellIcon,
  SearchIcon,
} from './icons.js';
import { useHotkeys } from './Hotkeys.js';
import { FolderChangePanel } from './Settings.js';

/**
 * APP-10, APP-13, APP-15 (D-113, D-115 to D-120): onboarding in the main window. The spotlight (a
 * soft dim with the step's targets cut out and ringed, only they take clicks; a card beside them
 * that never takes the keyboard), the walkthrough (D-233: five steps that move on by themselves when
 * you do the thing, then a page to choose what else to see), and the What's new card.
 */

let asked: Promise<OnboardingState | null> | null = null;
/** What onboarding shows on this start, asked once for the page (StrictMode runs effects twice). */
export function onboardingOnce(): Promise<OnboardingState | null> {
  asked ??= window.flintMain.onboarding();
  return asked;
}

/** A floating layer that takes Esc first (a menu, a picker, the palette). */
const FLOATING = '.fl-menu, .fl-picker, .palette-layer';

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// D-116: main's events reach whichever walkthrough is running (one listener for the page's life).
const tourListeners = new Set<(event: TourEvent) => void>();
let listening = false;
function onTourEvent(listener: (event: TourEvent) => void): () => void {
  if (!listening) {
    listening = true;
    window.flintMain.onTourEvent((event) => {
      for (const each of tourListeners) each(event);
    });
  }
  tourListeners.add(listener);
  return () => tourListeners.delete(listener);
}

const Key = (props: { readonly children: ReactNode }): ReactElement => (
  <span className="keycap">{props.children}</span>
);
const Token = (props: { readonly children: ReactNode }): ReactElement => (
  <span className="chip">{props.children}</span>
);

/** What the card shows of something outside the window: a picture, nothing in it takes a click. */
const Picture = (props: {
  readonly children: ReactNode;
  readonly side?: 'left' | 'right';
}): ReactElement => (
  <div className={`tour-picture ${props.side ?? ''}`} aria-hidden="true">
    {props.children}
  </div>
);
const CapturePicture = (): ReactElement => (
  <Picture>
    <div className="tour-popup">
      <span>
        Renew the certificate <i>@15:00</i>
        <b className="tour-caret" />
      </span>
      <Token>
        <ReminderBellIcon size={11} />
        Today 15:00
      </Token>
    </div>
  </Picture>
);
const ReminderPicture = (): ReactElement => (
  <Picture>
    <div className="tour-toast">
      <span className="tour-toast-app">
        <img src={flintIcon} alt="" />
        Flint
      </span>
      <strong>Renew the certificate</strong>
      <span className="tour-toast-buttons">
        <span>Done</span>
        <span>Snooze 10m</span>
        <span>Open</span>
      </span>
    </div>
  </Picture>
);
/** Mini coming out of its tab as the mouse rests on it, and going back (D-233). */
const MiniPicture = (props: { readonly side: 'left' | 'right' }): ReactElement => (
  <Picture side={props.side}>
    <div className="tour-mini">
      <span className="tour-mini-tabs">
        <span className="on">Today</span>
        <span>Inbox</span>
        <span>Note</span>
      </span>
      <span className="tour-mini-row">Renew the certificate</span>
      <span className="tour-mini-row">Reply to Alex</span>
    </div>
    <img className="tour-edge" src={flintIcon} alt="" />
    <svg className="tour-cursor" viewBox="0 0 16 20">
      <path d="M2 1.5v14l3.6-3.3 2.4 5.6 2.5-1.1-2.4-5.5H13z" />
    </svg>
  </Picture>
);

/** Where a card is at home, for App to go there. */
export type TourPlace = 'inbox' | 'agents' | 'focus';
/** What a stop's button starts, in App. */
export type TourStart = 'sync' | 'space' | 'agents' | 'focus';

/** The hotkeys as they are set; null: another app has it, so it doesn't work. */
interface Keys {
  readonly capture: string | null;
  readonly selection: string | null;
  readonly mini: string | null;
}
/** Flint's own, until the real ones are known. */
const OWN_KEYS: Keys = {
  capture: 'Ctrl+Shift+Space',
  selection: 'Ctrl+Shift+X',
  mini: 'Ctrl+Alt+Space',
};

interface Step {
  readonly title: string;
  readonly text: ReactNode | ((keys: Keys) => ReactNode);
  readonly picture?: ReactElement;
  /** What the ring goes around (each a selector; the first found of each). None: centred card. */
  readonly targets: readonly string[];
  /** In the middle, whatever the ring is on (mini opens over the window's corner). */
  readonly central?: boolean;
  /** Used when none of `targets` is on screen. */
  readonly fallback?: readonly string[];
  readonly place?: TourPlace;
  /** What moves it on by itself (main's event). */
  readonly until?: TourEvent;
  /** What to do for that, said on the card. */
  readonly tryIt?: string;
}

/**
 * D-233 (the words: D-120's, anew): the five steps everyone gets. Only what nobody would expect of a
 * notes and task app; a list or a note needs no explaining (Davit).
 */
const STEPS: readonly Step[] = [
  {
    title: 'Welcome to Flint',
    text: null, // The folder's path and Change folder…, in the card itself.
    targets: [],
  },
  {
    title: 'Write from any app',
    text: ({ capture, selection }) => (
      <>
        {capture ? (
          <>
            Press <Key>{capture}</Key> wherever you are, type, and press Enter. It waits in your
            Inbox.
          </>
        ) : (
          <>
            Type, press Enter, and it waits in your Inbox. Another app on this PC already uses this
            hotkey, so choose your own in Settings &rarr; Capture to open it from anywhere.
          </>
        )}
        {selection && (
          <>
            {' '}
            Selected some text? <Key>{selection}</Key> captures that.
          </>
        )}
      </>
    ),
    picture: <CapturePicture />,
    targets: [],
    until: 'captured',
    tryIt: 'Try it now',
  },
  {
    title: 'Set everything while typing',
    text: (
      <>
        <Token>!h</Token> makes it important, <Token>@15:00</Token> reminds you,{' '}
        <Token>##Work</Token> sends it to a list. Times like <Token>@tomorrow 9</Token> work too,
        here and in the capture window.
      </>
    ),
    targets: ['.main .composer'],
    place: 'inbox',
    until: 'shorthand',
    tryIt: 'Add a task like this',
  },
  {
    title: 'Reminders that wait for you',
    text: (
      <>
        They stay on screen until you answer, by default even during Do Not Disturb. Were you away?
        Today shows what you missed.
      </>
    ),
    picture: <ReminderPicture />,
    targets: ['.main .composer [aria-label="Set reminder"]'],
    place: 'inbox',
    until: 'reminder',
    tryIt: 'Add a task with a time',
  },
  {
    title: 'A small Flint for calls',
    text: 'Mini mode keeps Today on top of your other apps, hidden when you share your screen. It waits as a small tab at the edge.',
    targets: ['.mini-toggle'],
    central: true,
  },
];
/** The fifth: two things to try, both with mini itself (D-233). */
const MINI_STEP = STEPS.length - 1;
/** Both done: how long the second tick is seen before the next card. */
const DONE_MS = 900;
/** After the fifth: what else there is. */
const CHOICES_STEP = STEPS.length;

type StopId = 'sync' | 'spaces' | 'agents' | 'focus' | 'locks' | 'keys';
interface Stop extends Step {
  readonly id: StopId;
  readonly icon: ReactElement;
  /** On its tile. */
  readonly name: string;
  readonly detail: string;
  /** Its button: what it starts; without one, Got it. */
  readonly start?: { readonly label: string; readonly what: TourStart };
}

/** D-233: what else there is: only who picks one sees it. */
const STOPS: readonly Stop[] = [
  {
    id: 'sync',
    icon: <CloudIcon size={16} />,
    name: 'Sync your devices',
    detail: 'Other PCs and your Android phone, through your own Google Drive or OneDrive.',
    title: 'The same lists on every device',
    text: 'Flint syncs through your own Google Drive or OneDrive. You choose what goes there, and this cloud shows how it’s going.',
    targets: ['.sync-button'],
    fallback: ['.space-btn', '.lists-label'],
    place: 'inbox',
    start: { label: 'Set up sync…', what: 'sync' },
  },
  {
    id: 'spaces',
    icon: <PeopleIcon size={16} />,
    name: 'Share with people',
    detail: 'A space for home or a project, with its own lists. Invite people with a link.',
    title: 'Spaces keep things apart',
    text: 'Make one for home, work or a project. Keep it to yourself, or invite people and work on the same lists. Your spaces are here.',
    targets: ['.space-btn'],
    fallback: ['.lists-label'],
    place: 'inbox',
    start: { label: 'New space…', what: 'space' },
  },
  {
    id: 'agents',
    icon: <AgentIcon size={16} />,
    name: 'AI agents',
    detail: 'Claude, Cursor and others can read, add and change tasks for you.',
    title: 'Let your AI work with Flint',
    text: 'Connect Claude, Cursor or VS Code here, and ask it to plan your day or write up a note. It’s off until you turn it on, you can hide lists from it, and undo what it did.',
    targets: ['#settings-agents-switch'],
    fallback: ['#settings-agents'],
    place: 'agents',
    start: { label: 'Set it up', what: 'agents' },
  },
  {
    id: 'focus',
    icon: <FocusIcon size={16} />,
    name: 'Focus timer',
    detail: 'Work in sessions, with the tasks you picked for them.',
    title: 'One thing at a time',
    text: 'Send tasks to Focus, press Start, and work in 25-minute sessions with breaks. It runs in mini mode too.',
    targets: [`.nav[data-key="${FOCUS_ID}"]`],
    place: 'focus',
    start: { label: 'Stay here', what: 'focus' },
  },
  {
    id: 'locks',
    icon: <LockIcon size={16} />,
    name: 'Locked notes',
    detail: 'They open only with Windows Hello.',
    title: 'For your eyes only',
    text: 'Right-click a note and choose Lock. It opens only with your fingerprint, face or PIN, and closes again when you leave it.',
    targets: [],
  },
  {
    id: 'keys',
    icon: <SearchIcon size={16} />,
    name: 'Everything by keyboard',
    detail: 'Ctrl+K finds any list, task or command.',
    title: 'Everything, one key away',
    text: (
      <>
        <Key>Ctrl+K</Key> finds any list, task or command. Press <Key>?</Key> (outside a text field)
        to see every shortcut.
      </>
    ),
    targets: ['.palette-button'],
  },
];

interface Hole {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
}

/** D-61: the ring sits this far outside its target. */
const RING_OFFSET = 6;

/** The step's targets on screen now, as holes in the dim (empty: none found). */
function findHoles(selectors: readonly string[]): Hole[] {
  return selectors.flatMap((selector): Hole[] => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return [];
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return [];
    const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
    return [
      {
        x: Math.round(rect.left - RING_OFFSET),
        y: Math.round(rect.top - RING_OFFSET),
        width: Math.round(rect.width + 2 * RING_OFFSET),
        height: Math.round(rect.height + 2 * RING_OFFSET),
        radius: Math.round(radius + RING_OFFSET),
      },
    ];
  });
}

const sameHoles = (a: readonly Hole[], b: readonly Hole[]): boolean =>
  a.length === b.length &&
  a.every(
    (hole, index) =>
      hole.x === b[index]?.x &&
      hole.y === b[index]?.y &&
      hole.width === b[index]?.width &&
      hole.height === b[index]?.height,
  );

/** Where the step's targets are, followed every frame while it shows (they scroll and resize). */
function useHoles(step: Step | null): readonly Hole[] {
  const [holes, setHoles] = useState<readonly Hole[]>([]);
  useEffect(() => {
    setHoles([]);
    if (!step || step.targets.length === 0) return;
    let frame = 0;
    let last: readonly Hole[] = [];
    const tick = (): void => {
      let found = findHoles(step.targets);
      if (found.length === 0 && step.fallback) found = findHoles(step.fallback).slice(0, 1);
      if (!sameHoles(found, last)) {
        last = found;
        setHoles(found);
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [step]);
  return holes;
}

/** The dim's outline with the holes cut out (even-odd), in window pixels. */
function dimPath(holes: readonly Hole[], width: number, height: number): string {
  const outer = `M0 0H${width}V${height}H0Z`;
  const cut = holes.map(({ x, y, width: w, height: h, radius }) => {
    const r = Math.min(radius, w / 2, h / 2);
    return (
      `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}` +
      `A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}` +
      `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
    );
  });
  return `path(evenodd, '${outer}${cut.join('')}')`;
}

/** The window's size, kept current. */
function useWindowSize(): { readonly width: number; readonly height: number } {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const resized = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  return size;
}

const CARD_GAP = 14;
const EDGE = 16;

/**
 * Where the card goes: beside the targets (to the right of the sidebar's, below or above the
 * others), or in the middle when there are none. D-125: it never covers a target: then it moves out
 * of the way, to the window's bottom-right corner, else the top-right, else the bottom-left.
 */
function cardPlace(
  holes: readonly Hole[],
  card: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  sidebarRight: number | null,
): { readonly left: number; readonly top: number } {
  const clampX = (x: number): number => Math.max(EDGE, Math.min(x, view.width - card.width - EDGE));
  const clampY = (y: number): number =>
    Math.max(EDGE, Math.min(y, view.height - card.height - EDGE));
  if (holes.length === 0)
    return {
      left: clampX((view.width - card.width) / 2),
      top: clampY((view.height - card.height) / 2.4),
    };
  const left = Math.min(...holes.map((hole) => hole.x));
  const top = Math.min(...holes.map((hole) => hole.y));
  const right = Math.max(...holes.map((hole) => hole.x + hole.width));
  const bottom = Math.max(...holes.map((hole) => hole.y + hole.height));
  const beside =
    sidebarRight !== null && right <= sidebarRight + RING_OFFSET
      ? { left: clampX(right + CARD_GAP), top: clampY(top) }
      : bottom + CARD_GAP + card.height <= view.height - EDGE
        ? { left: clampX(left), top: bottom + CARD_GAP }
        : { left: clampX(left), top: clampY(top - CARD_GAP - card.height) };
  const away = [
    beside,
    { left: clampX(view.width), top: clampY(view.height) },
    { left: clampX(view.width), top: clampY(0) },
    { left: clampX(0), top: clampY(view.height) },
  ];
  const free = (place: { readonly left: number; readonly top: number }): boolean =>
    holes.every(
      (box) =>
        place.left + card.width <= box.x ||
        box.x + box.width <= place.left ||
        place.top + card.height <= box.y ||
        box.y + box.height <= place.top,
    );
  return away.find(free) ?? beside;
}

/** A button on the card: a click works, the keyboard stays where it was (D-115). */
function CardButton(props: {
  readonly primary?: boolean;
  readonly children: ReactNode;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      tabIndex={-1}
      className={props.primary ? 'primary-button' : 'trash-action'}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** One thing to try, ticked once it was done. */
const TourTask = (props: {
  readonly done: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <li className={props.done ? 'done' : ''} aria-label={props.done ? 'Done' : undefined}>
    <span className="tour-tick" aria-hidden="true">
      {props.done && <CheckIcon size={10} />}
    </span>
    <span>{props.children}</span>
  </li>
);

/** How the walkthrough ended, for App (D-115: Esc and Skip all say where to replay it). */
export type TourEnd = 'done' | 'skipped' | 'remove';

/**
 * APP-10, D-233: the walkthrough, from `from` (0-based). It tells main each step (D-119: a restart in
 * step 1 goes on at step 2), and moves on when the step's thing happens. After the five steps: what
 * else there is, each a stop of its own. A stop's button starts the thing itself: the tour then
 * waits as a small card in the corner, nothing dimmed.
 */
export function Walkthrough(props: {
  readonly from: number;
  readonly folder: string;
  readonly onPlace: (place: TourPlace) => void;
  readonly onStart: (what: TourStart) => void;
  readonly onEnd: (how: TourEnd) => void;
}): ReactElement | null {
  const { from, folder, onPlace, onStart, onEnd } = props;
  const [step, setStep] = useState(Math.min(from, CHOICES_STEP));
  const [stop, setStop] = useState<Stop | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<StopId>>(new Set());
  const [waiting, setWaiting] = useState(false);
  const [choice, setChoice] = useState<FolderChoice | null>(null);
  const current: Step | null = waiting ? null : (stop ?? STEPS[step] ?? null);
  const choosing = !waiting && !stop && step >= CHOICES_STEP;
  /** Which card this is. */
  const at = waiting ? 'waiting' : (stop?.id ?? String(step));
  const holes = useHoles(current);
  const view = useWindowSize();
  const { view: hotkeys } = useHotkeys();
  const keys = useMemo<Keys>(() => {
    if (!hotkeys) return OWN_KEYS;
    const shown = (name: keyof Keys): string | null =>
      hotkeys[name].registered ? displayAccelerator(hotkeys[name].accelerator) : null;
    return { capture: shown('capture'), selection: shown('selection'), mini: shown('mini') };
  }, [hotkeys]);
  /** The mini step: the side its tab is on (null: resting on it opens nothing), and what was done. */
  const [miniSide, setMiniSide] = useState<'left' | 'right' | null>('right');
  const [peeked, setPeeked] = useState(false);
  const [opened, setOpened] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  // A fresh tour (or a replay) says so; a resumed one (D-119) goes on where it was.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (from === 0) void window.flintMain.tour({ kind: 'start' });
  }, [from]);

  const next = useCallback((): void => {
    setChoice(null);
    setStep((now) => {
      const after = Math.min(now + 1, CHOICES_STEP);
      void window.flintMain.tour({ kind: 'step', step: after });
      return after;
    });
  }, []);
  /** From a stop to the page to choose from, which has it ticked. */
  const back = useCallback((): void => {
    setStop((now) => {
      if (now) setSeen((before) => new Set([...before, now.id]));
      return null;
    });
  }, []);
  const begin = (what: TourStart): void => {
    back();
    setWaiting(true);
    onStart(what);
  };

  // Where the card is at home.
  const home = current?.place;
  useEffect(() => {
    if (home) onPlace(home);
  }, [home, at, onPlace]);

  // What moves the step on: main's events. D-122: the dim and the card stay while the capture
  // popup or mini mode is open (they float above them).
  const until = current?.until;
  useEffect(
    () =>
      onTourEvent((event) => {
        if (event === until) next();
      }),
    [until, next],
  );

  // D-233: mini's tab pulses at the edge of the screen; the step is done once it was seen both ways.
  const onMini = step === MINI_STEP && !waiting;
  useEffect(() => {
    if (!onMini) return;
    setPeeked(false);
    setOpened(false);
    void window.flintMain
      .tour({ kind: 'mini' })
      .then((side) => setMiniSide(side === 'left' || side === 'right' ? side : null));
    return onTourEvent((event) => {
      if (event === 'mini-peek') setPeeked(true);
      else if (event === 'mini-open') setOpened(true);
    });
  }, [onMini]);
  const miniDone = onMini && opened && (peeked || miniSide === null);
  useEffect(() => {
    if (!miniDone) return;
    const timer = setTimeout(next, DONE_MS);
    return () => clearTimeout(timer);
  }, [miniDone, next]);

  // D-115: Esc ends it (as Skip all), unless a menu, picker or the palette takes it first; from a
  // stop it goes back. While the tour waits, Esc is the app's.
  useEffect(() => {
    if (waiting) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || document.querySelector(FLOATING)) return;
      event.preventDefault();
      event.stopPropagation();
      if (stop) back();
      else onEnd(step >= CHOICES_STEP ? 'done' : 'skipped');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onEnd, step, stop, back, waiting]);

  // The card beside its targets, measured once it is laid out.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element || waiting) return;
    const { width, height } = element.getBoundingClientRect();
    const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect();
    const placed = cardPlace(
      current?.central ? [] : holes,
      { width, height },
      view,
      sidebar ? sidebar.right : null,
    );
    setPlace((now) => (now?.left === placed.left && now.top === placed.top ? now : placed));
  });
  // D-125: once placed, a card moving out of the way glides there (not from where it was measured).
  const [placedAt, setPlacedAt] = useState('');
  useEffect(() => {
    if (!place || placedAt === at) return;
    const frame = requestAnimationFrame(() => setPlacedAt(at));
    return () => cancelAnimationFrame(frame);
  }, [place, placedAt, at]);

  const ringed = current !== null && current.targets.length > 0;
  const dim = useMemo(
    () => (ringed && holes.length === 0 ? null : dimPath(holes, view.width, view.height)),
    [ringed, holes, view],
  );

  if (waiting)
    return (
      <div className="tip-card tour-waiting" role="status">
        <p className="tip-text">There is more to see when you&rsquo;re ready.</p>
        <div className="spotlight-actions">
          <CardButton onClick={() => onEnd('done')}>Close</CardButton>
          <CardButton primary onClick={() => setWaiting(false)}>
            Show me
          </CardButton>
        </div>
      </div>
    );

  const body = choosing ? (
    <>
      <div className="spotlight-head">
        <span className="spotlight-title">
          That&rsquo;s the everyday part. What else would help you?
        </span>
      </div>
      <p className="spotlight-text">
        Pick what interests you. The rest is there when you need it; replay this any time from
        Settings.
      </p>
      <div className="tour-choices">
        {STOPS.map((each) => (
          <button
            key={each.id}
            type="button"
            tabIndex={-1}
            className={seen.has(each.id) ? 'tour-choice seen' : 'tour-choice'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setStop(each)}
          >
            <span className="tile">{seen.has(each.id) ? <CheckIcon size={14} /> : each.icon}</span>
            <span className="tour-choice-text">
              <strong>{each.name}</strong>
              <span>{each.detail}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="spotlight-actions apart">
        <CardButton onClick={() => onEnd('remove')}>
          Remove what I created during the tour
        </CardButton>
        <CardButton
          primary
          onClick={() => {
            onPlace('inbox');
            onEnd('done');
          }}
        >
          Start using Flint
        </CardButton>
      </div>
    </>
  ) : (
    <>
      <div className="spotlight-head">
        <span className="spotlight-title">{current?.title}</span>
        {!stop && (
          <span className="tour-dots" role="img" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
            {STEPS.map((each, index) => (
              <i key={each.title} className={index < step ? 'past' : index === step ? 'on' : ''} />
            ))}
          </span>
        )}
      </div>
      {step === MINI_STEP && !stop ? <MiniPicture side={miniSide ?? 'right'} /> : current?.picture}
      {!stop && step === 0 ? (
        <>
          <p className="spotlight-text">
            Your lists and notes are plain markdown files on this PC, in{' '}
            <span className="settings-path">{folder}</span>, readable in any editor. There is no
            Flint account and no Flint server.
          </p>
          {choice ? (
            <FolderChangePanel
              choice={choice}
              onChooseAgain={() =>
                void window.flintMain.chooseFolder().then((again) => setChoice(again))
              }
              onCancel={() => setChoice(null)}
            />
          ) : (
            <div className="spotlight-folder">
              <CardButton
                onClick={() =>
                  void window.flintMain.chooseFolder().then((picked) => setChoice(picked))
                }
              >
                Change folder…
              </CardButton>
            </div>
          )}
          <p className="spotlight-note">
            Five short steps, about a minute. Skip them now, and replay them any time from Settings.
          </p>
        </>
      ) : (
        <p className="spotlight-text">
          {typeof current?.text === 'function' ? current.text(keys) : current?.text}
        </p>
      )}
      {step === MINI_STEP && !stop && (
        <ul className="tour-tasks">
          {miniSide && (
            <TourTask done={peeked}>
              {opened && !peeked ? (
                <>
                  Now put it away with <Key>Ctrl+M</Key>, and rest the mouse on the small Flint at
                  the {miniSide} edge of your screen.
                </>
              ) : (
                <>
                  Rest the mouse on the small Flint at the {miniSide} edge of your screen. It peeks
                  out.
                </>
              )}
            </TourTask>
          )}
          <TourTask done={opened}>
            Click it
            {keys.mini && (
              <>
                , or press <Key>{keys.mini}</Key>,
              </>
            )}{' '}
            to keep it open.
          </TourTask>
        </ul>
      )}
      {current?.until === 'captured' && !keys.capture && (
        <div className="spotlight-folder">
          <CardButton onClick={() => void window.flintMain.tour({ kind: 'capture' })}>
            Open it now
          </CardButton>
        </div>
      )}
      {current?.tryIt && (
        <p className="spotlight-note try">{current.tryIt}, and it goes on by itself.</p>
      )}
      <div className="spotlight-actions apart">
        {stop ? (
          <CardButton onClick={back}>Back</CardButton>
        ) : (
          <CardButton onClick={() => onEnd('skipped')}>Skip all</CardButton>
        )}
        {stop ? (
          <CardButton
            primary
            onClick={() => {
              if (stop.start) begin(stop.start.what);
              else back();
            }}
          >
            {stop.start?.label ?? 'Got it'}
          </CardButton>
        ) : (
          <CardButton primary onClick={next}>
            {step === 0 ? 'Start' : 'Next'}
          </CardButton>
        )}
      </div>
    </>
  );

  return (
    <div className="spotlight" data-step={at}>
      {dim !== null && (
        <div className="spotlight-dim" style={{ clipPath: dim }} aria-hidden="true" />
      )}
      {holes.map((hole, index) => (
        <div
          key={index}
          className="spotlight-ring"
          aria-hidden="true"
          style={{
            left: hole.x,
            top: hole.y,
            width: hole.width,
            height: hole.height,
            borderRadius: hole.radius,
          }}
        />
      ))}
      <div
        key={at}
        ref={card}
        className={`spotlight-card${choosing ? ' choices' : ''}${place ? '' : ' measuring'}${placedAt === at ? ' placed' : ''}`}
        role="dialog"
        aria-label={choosing ? 'What else would help you?' : (current?.title ?? '')}
        style={place ? { left: place.left, top: place.top } : undefined}
      >
        {body}
      </div>
    </div>
  );
}

const ALL_ENTRIES = readWhatsNew(whatsNewText);

/**
 * APP-15, D-117: What's new: the plain-language entries of `docs/whats-new.md` since the last
 * version seen (`since` undefined: every entry, from the palette or Settings). A card over the
 * dimmed app (D-125); Got it, Esc or × closes it.
 */
export function WhatsNew(props: {
  readonly version: string;
  readonly since: string | null | undefined;
  readonly onClose: () => void;
}): ReactElement | null {
  const { version, since, onClose } = props;
  const entries: WhatsNewEntry[] = useMemo(
    () => entriesSince(ALL_ENTRIES, since === undefined ? '0.0.0' : since, version),
    [since, version],
  );
  const [leaving, setLeaving] = useState(false);
  const close = useCallback((): void => {
    if (reducedMotion()) onClose();
    else setLeaving(true);
  }, [onClose]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || document.querySelector(FLOATING)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close]);
  useEffect(() => {
    if (entries.length === 0) onClose();
  }, [entries, onClose]);
  if (entries.length === 0) return null;
  return (
    <>
      {/* D-125: the app dimmed behind it, as in the walkthrough, until Got it, Esc or ×. */}
      <div
        className={leaving ? 'spotlight-dim whats-new-dim leaving' : 'spotlight-dim whats-new-dim'}
        aria-hidden="true"
      />
      <div
        className={leaving ? 'spotlight-card whats-new leaving' : 'spotlight-card whats-new'}
        role="dialog"
        aria-label="What’s new"
        onAnimationEnd={(event) => {
          if (leaving && event.target === event.currentTarget) onClose();
        }}
      >
        <div className="spotlight-head">
          <span className="spotlight-title">What&rsquo;s new</span>
          <button
            type="button"
            tabIndex={-1}
            className="whats-new-close"
            aria-label="Close"
            onMouseDown={(event) => event.preventDefault()}
            onClick={close}
          >
            <CloseIcon size={13} />
          </button>
        </div>
        <div className="whats-new-entries">
          {entries.map((entry) => (
            <section key={entry.version} className="whats-new-entry">
              <h3 className="whats-new-version">
                Flint {entry.version}
                {entry.date && <span className="whats-new-date">{entry.date}</span>}
              </h3>
              <div
                className="whats-new-text"
                dangerouslySetInnerHTML={{ __html: bodyHtml(entry.markdown) }}
              />
            </section>
          ))}
        </div>
        <div className="spotlight-actions">
          <CardButton primary onClick={close}>
            Got it
          </CardButton>
        </div>
      </div>
    </>
  );
}
