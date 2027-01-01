import type { LinkPattern } from '@flint/core/links';
import type { Picked } from '@flint/core/shorthand';
import { File, Paths } from 'expo-file-system';
import type { Draft } from './workspace/drafts';
import type { Guide } from './workspace/guide';
import { usedList } from './workspace/recent-lists';
import { openedPlace, type Place } from './workspace/recent-places';
import type { Rung } from './workspace/reminder-plan';

/**
 * What the app itself remembers (docs/04 §8): the last tab, the capture draft, whether reminders
 * were explained. Beside the Flint folder, never in it; harmless to lose.
 */
export interface AppState {
  readonly tab?: 'today' | 'inbox' | 'lists' | 'notes';
  /** Notes as cards, or as the sidebar's rows (MOB-18); cards unless chosen. */
  readonly notesView?: 'cards' | 'compact';
  /** Today's timeline is open (MOB-20). */
  readonly timeline?: boolean;
  readonly draft?: string;
  /** The Lists screen's sort and folded groups (LIST-05, LIST-06). */
  readonly listsSort?: 'manual' | 'edited' | 'created';
  readonly folded?: readonly string[];
  /** The space Lists and Notes show (SPACE-11); your own unless chosen. */
  readonly space?: string;
  readonly askedReminders?: boolean;
  /** Asked once whether sync may go on while the phone sleeps (MOB-13). */
  readonly askedAsleep?: boolean;
  /** What a lock is, and isn't, was said on this phone (NOTE-11). */
  readonly lockExplained?: boolean;
  /** Which reminders this phone has taken care of (REM-07). */
  readonly rung?: Rung;
  /** What was being captured when its sheet was closed (D-220). */
  readonly previousDraft?: Draft | null;
  /** Files added to the draft, `attachments/…`. */
  readonly draftFiles?: readonly string[];
  /** The list picked for it in the `##` menu (SPACE-04). */
  readonly draftList?: Picked | null;
  /** The first-use screen was answered (MOB-12). */
  readonly started?: boolean;
  /** Get started (D-233); none on a phone that had Flint before it. */
  readonly guide?: Guide;
  /** A row was swiped once: Inbox's hint about it is gone (MOB-05). */
  readonly swiped?: boolean;
  readonly snoozeMinutes?: number;
  /** REM-10. */
  readonly hideReminderText?: boolean;
  /** NOTE-07, as in the PC's settings. */
  readonly linkPatterns?: readonly LinkPattern[];
  readonly builtInLinksOff?: readonly string[];
  /** NOTE-06: notes shown in monospace on this phone. */
  readonly monoNotes?: readonly string[];
  /** The note something was shared to last (MOB-03). */
  readonly lastSharedNote?: string;
  /** The task lists moved or captured to, last used first (CAP-05). */
  readonly recentLists?: readonly string[];
  /** Search before anything is typed (MOB-11): the last searches, and the places opened last. */
  readonly searches?: readonly string[];
  readonly places?: readonly string[];
  /** The draft is for a note (CAP-12): its ID, `+` for a new one, or null for today's latest. */
  readonly draftNote?: { readonly id: string | null } | null;
  /** Where notes and tasks' notes were left, the last one last (D-218). */
  readonly spots?: readonly (readonly [key: string, line: number, offset: number])[];
  /** The last move of your lists by another device that this phone told about (D-222). */
  readonly toldMoved?: string;
  /** What syncs on mobile data (D-224 Q3); lists and notes unless chosen. */
  readonly mobileData?: 'nothing' | 'text' | 'everything';
  /** The newest release seen, and when it was looked for (MOB-12). */
  readonly newest?: { readonly version: string; readonly at: number };
}

const file = (): File => new File(Paths.document, 'app-state.json');
let state: AppState | null = null;

export function appState(): AppState {
  if (state) return state;
  try {
    const parsed: unknown = file().exists ? JSON.parse(file().textSync()) : {};
    state = typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    state = {};
  }
  return state;
}

export function saveAppState(change: AppState): void {
  state = { ...appState(), ...change };
  try {
    file().writeSync(JSON.stringify(state));
  } catch {
    // Harmless to lose: a full phone must not stop the user.
  }
}

/** Something was moved or captured to this list. */
export const rememberList = (id: string): void =>
  saveAppState({ recentLists: usedList(appState().recentLists ?? [], id) });

/** A list, a note or a task was opened. */
export const rememberPlace = (place: Place): void =>
  saveAppState({ places: openedPlace(appState().places ?? [], place) });

/** How many notes' places are kept. */
const SPOTS = 100;

export const spotOf = (key: string): { readonly line: number; readonly offset: number } | null => {
  const spot = appState().spots?.find(([each]) => each === key);
  return spot ? { line: spot[1], offset: spot[2] } : null;
};

/** Left here; null: at its top, which needs no keeping. */
export function keepSpot(
  key: string,
  spot: { readonly line: number; readonly offset: number } | null,
): void {
  const before = appState().spots ?? [];
  const known = before.find(([each]) => each === key);
  if (known ? known[1] === spot?.line && known[2] === spot.offset : spot === null) return;
  const rest = before.filter(([each]) => each !== key);
  saveAppState({
    spots: (spot ? [...rest, [key, spot.line, spot.offset] as const] : rest).slice(-SPOTS),
  });
}
