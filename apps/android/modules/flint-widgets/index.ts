/**
 * The home screen (MOB-22, MOB-23, docs/05 §8): the native module's typed face. Android draws the
 * widgets from what `show` gave it, and keeps what is ticked or written there in a queue that Flint
 * applies to the lists (`src/workspace/outbox.ts`).
 */
import { requireNativeModule } from 'expo';
import type { Outbox, OutboxEntry } from '../../src/workspace/outbox';
import type { QuickAsk, QuickReading } from '../../src/workspace/quick-read';

interface FlintWidgets {
  placed(): string[];
  show(snapshot: string): void;
  waiting(): string;
  begin(entry: string, id: string): boolean;
  finish(entry: string): void;
  /** Whose side button it is: the steps in Settings are Samsung's own then. */
  readonly samsung: boolean;
  readonly quickName: string;
  mayWriteLocked(): boolean;
  setMayWriteLocked(on: boolean): void;
  isListed(): boolean;
  setListed(on: boolean): void;
  addTile(): Promise<boolean>;
  addBar(): boolean;
  hasTile(): boolean;
  hasBar(): boolean;
  openButtonSettings(): void;
  quickReady(): void;
  quickAnswer(reading: string): void;
  addListener(
    event: 'onQuick',
    listener: (event: { readonly ask: string }) => void,
  ): { remove(): void };
}

const native = requireNativeModule<FlintWidgets>('FlintWidgets');

/** The lists that have a widget. */
export const placedLists = (): readonly string[] => native.placed();
export const showWidgets = (snapshot: string): void => native.show(snapshot);

export const phoneOutbox: Outbox = {
  waiting: () => JSON.parse(native.waiting()) as OutboxEntry[],
  begin: (entry, id) => native.begin(entry, id),
  finish: (entry) => native.finish(entry),
};

/** The small window, while it is open (MOB-23). */
export const quickWindow = {
  /** What is in it, each time that changes; null: it closed. */
  onAsk: (listener: (ask: QuickAsk | null) => void): { remove(): void } =>
    native.addListener('onQuick', ({ ask }) =>
      listener(ask === '' ? null : (JSON.parse(ask) as QuickAsk)),
    ),
  ready: (): void => native.quickReady(),
  answer: (reading: QuickReading): void => native.quickAnswer(JSON.stringify(reading)),
};

/** Settings → Quick capture. */
export const quickCapture = {
  samsung: native.samsung,
  /** “Flint quick note”; the development app’s says so. */
  name: native.quickName,
  mayWriteLocked: (): boolean => native.mayWriteLocked(),
  setMayWriteLocked: (on: boolean): void => native.setMayWriteLocked(on),
  /** “Flint quick note” is among the phone's apps, for its button to be set to. */
  isListed: (): boolean => native.isListed(),
  setListed: (on: boolean): void => native.setListed(on),
  /** Has Android offer the tile; false when it can't be asked. */
  addTile: (): Promise<boolean> => native.addTile(),
  /** Has the home screen offer the write bar; false when it can't. */
  addBar: (): boolean => native.addBar(),
  hasTile: (): boolean => native.hasTile(),
  hasBar: (): boolean => native.hasBar(),
  /** Where the phone's button is set: Samsung's own page, else the phone's settings. */
  openButtonSettings: (): void => native.openButtonSettings(),
};
