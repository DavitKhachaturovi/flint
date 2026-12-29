/**
 * What Flint asks of Android around its lists (docs/05 §8): photos and files (MOB-09), shares and
 * the New task shortcut (MOB-02, MOB-03), Export (MOB-12). Fonts are registered as it starts (D-60).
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
  | { readonly kind: 'new-task' }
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
  export(name: string): Promise<number>;
  open(path: string): Promise<void>;
  firstFrame(path: string): Promise<string | null>;
  deviceName(): string;
  /** Whether Android lets Flint sync while the phone sleeps (battery use Unrestricted). */
  worksAsleep(): boolean;
  /** Has Android ask the user for it. */
  askToWorkAsleep(): void;
  /** The keyboard for the note editor, once its page has the cursor. */
  showEditorKeyboard(): Promise<boolean>;
}

/** `root` is the Flint folder's own address, `file:///…/Flint`. */
export const flintSystem = requireNativeModule<FlintSystem>('FlintSystem');
