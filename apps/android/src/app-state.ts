import { File, Paths } from 'expo-file-system';

/**
 * What the app itself remembers (docs/04 §8): the last tab, the capture draft, whether reminders
 * were explained. Beside the Flint folder, never in it; harmless to lose.
 */
export interface AppState {
  readonly tab?: 'today' | 'inbox' | 'lists';
  readonly draft?: string;
  /** The Lists screen's sort and folded groups (LIST-05, LIST-06). */
  readonly listsSort?: 'manual' | 'edited' | 'created';
  readonly folded?: readonly string[];
  readonly askedReminders?: boolean;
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
