/**
 * What Flint asks of Android around its lists (docs/05 §8): photos and files (MOB-09), shares and
 * what the home screen opens (MOB-03, MOB-22), Export (MOB-12). Fonts are registered as it starts (D-60).
 */
import { requireNativeModule } from 'expo';

/** A file another app offers, not copied yet. */
export interface OfferedFile {
  readonly uri: string;
  readonly name: string;
  readonly size: number;
  readonly mime: string;
}

/** A file copied into the Flint folder: `attachments/…`. */
export interface AddedFile extends OfferedFile {
  readonly path: string;
}

export type Launch =
  /** A widget: Today, a list or a task by its ID, or the camera for a new task (MOB-22). */
  | {
      readonly kind: 'open';
      readonly what: 'today' | 'list' | 'task' | 'photo';
      readonly id: string;
    }
  /** An invite link was tapped; not checked yet (SPACE-06). */
  | { readonly kind: 'join'; readonly link: string }
  | {
      readonly kind: 'share';
      readonly text: string;
      readonly subject: string;
      readonly files: readonly OfferedFile[];
    };

interface FlintSystem {
  readonly root: string;
  takeLaunch(): Launch | null;
  leave(): void;
  importShared(uris: readonly string[], base: string): Promise<AddedFile[]>;
  pick(kind: 'gallery' | 'camera' | 'file', base: string): Promise<AddedFile[]>;
  /** One e-mail address from Android's contacts; null when none was picked (SPACE-05). */
  pickEmail(): Promise<string | null>;
  export(name: string): Promise<number>;
  open(path: string): Promise<void>;
  firstFrame(path: string): Promise<string | null>;
  deviceName(): string;
  /** What the phone is on now; `onNetwork` says when that changes. */
  network(): 'none' | 'wifi' | 'mobile';
  addListener(
    event: 'onNetwork',
    listener: (event: { readonly network: 'none' | 'wifi' | 'mobile' }) => void,
  ): { remove(): void };
  /** Whether Android lets Flint sync while the phone sleeps (battery use Unrestricted). */
  worksAsleep(): boolean;
  /** Has Android ask the user for it. */
  askToWorkAsleep(): void;
  /** NOTE-11: whether the phone has a screen lock (a PIN, a pattern, a password). */
  hasScreenLock(): boolean;
  /** NOTE-11: Android asks for the fingerprint, face or screen lock. */
  unlock(title: string): Promise<'verified' | 'cancelled' | 'none' | 'failed'>;
  openLockSettings(): void;
  /** NOTE-11: no screenshots, and nothing among the recent apps, while a locked note is open. */
  keepPrivate(on: boolean): Promise<void>;
  /** The keyboard for the note editor, once its page has the cursor. */
  showEditorKeyboard(): Promise<boolean>;
}

/** `root` is the Flint folder's own address, `file:///…/Flint`. */
export const flintSystem = requireNativeModule<FlintSystem>('FlintSystem');
