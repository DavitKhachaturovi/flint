import { parseCapture, type CaptureParse } from '@flint/core/shorthand';
import { spaceLetter } from '../spaces/words';
import { pickedOf } from './picked';
import { INBOX, type Workspace } from './workspace';

/** What is in the small window (MOB-23), as Android's side asks about it. */
export interface QuickAsk {
  readonly text: string;
  readonly note: boolean;
  /** The list picked in its menu: of two with one name, the one that is meant (SPACE-04). */
  readonly picked: string;
  /** How its `##` was written; with no `picked`: "New list" was chosen. */
  readonly pickedAs?: string;
  readonly locked: boolean;
}

/** What Flint will make of it: the chips above the text. */
export interface QuickReading {
  /** The text this is about: another one may be in the window by now. */
  readonly text: string;
  readonly priority: CaptureParse['priority'];
  readonly reminder: string;
  readonly list: {
    readonly name: string;
    readonly letter: string;
    readonly space: string;
    /** `typed`: on a locked phone only what was typed is said, not whether there is such a list. */
    readonly kind: 'there' | 'inbox' | 'new' | 'typed';
  } | null;
  /** Where each sign is in the text, for a menu to put another in its place. */
  readonly tokens: readonly {
    readonly kind: string;
    readonly start: number;
    readonly end: number;
  }[];
}

export function readQuick(flint: Workspace, ask: QuickAsk, now: Date): QuickReading {
  const { text, note, locked } = ask;
  const nothing = { text, priority: null, reminder: '', list: null, tokens: [] };
  // CAP-12: nothing in a note is shorthand.
  if (note) return nothing;
  const parsed = locked
    ? parseCapture(text, { now, lists: [] })
    : flint.parse(text, now, pickedOf(ask.picked, ask.pickedAs));
  const { target } = parsed;
  const list = ((): QuickReading['list'] => {
    if (target.kind === 'new')
      return { name: target.name, letter: '', space: '', kind: locked ? 'typed' : 'new' };
    if (target.kind !== 'existing' && target.kind !== 'close-match') return null;
    const { id, name, space } = target.list;
    return {
      name,
      letter: space ? spaceLetter(space.name) : '',
      space: space?.name ?? '',
      kind: id === INBOX ? 'inbox' : 'there',
    };
  })();
  return {
    text,
    priority: parsed.priority,
    reminder: parsed.reminderLabel ?? '',
    list,
    tokens: parsed.tokens.map(({ kind, start, end }) => ({ kind, start, end })),
  };
}
