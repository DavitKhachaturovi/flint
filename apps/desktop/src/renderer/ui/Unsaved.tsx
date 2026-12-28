/** D-201: what couldn't be saved, said until it is: a message, and a line on the list or note. */
import { useEffect, useState, type ReactElement } from 'react';
import type { UnsavedItem, UnsavedState } from '../../shared/ipc.js';
import { usePresence } from './presence.js';

const NOTHING: UnsavedState = { items: [], others: [] };
let known = NOTHING;
let listening = false;
const listeners = new Set<(state: UnsavedState) => void>();

function hear(state: UnsavedState): void {
  known = state;
  for (const listener of listeners) listener(state);
}

/** What isn't saved, as main last said (one listener for the page). */
export function useUnsaved(): UnsavedState {
  const [state, setState] = useState(known);
  useEffect(() => {
    if (!listening) {
      listening = true;
      window.flintMain.onUnsaved(hear);
      void window.flintMain.unsaved().then((now) => now && hear(now));
    }
    listeners.add(setState);
    setState(known);
    return () => {
      listeners.delete(setState);
    };
  }, []);
  return state;
}

const WHY: Record<UnsavedItem['reason'], string> = {
  held: 'another program is using its file',
  protected: 'its file is write-protected',
  full: 'the disk is full',
  other: 'its file can’t be written',
};

function CopyText(props: { readonly id: string; readonly chip?: boolean }): ReactElement {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={props.chip ? 'sync-chip' : 'toast-dismiss'}
      onClick={() =>
        void window.flintMain
          .unsavedAct({ kind: 'copy', id: props.id })
          .then((done) => setCopied(done === true))
      }
    >
      {copied ? 'Copied' : 'Copy text'}
    </button>
  );
}

/** On the list or note itself: it isn't saved yet, why, and what can be done. */
export function UnsavedLine(props: { readonly id: string }): ReactElement | null {
  const { items } = useUnsaved();
  const { entries, gone } = usePresence(
    items.filter((each) => each.listId === props.id),
    (each) => each.listId,
  );
  const [entry] = entries;
  if (!entry) return null;
  return (
    <p
      className={entry.leaving ? 'unsaved-line leaving' : 'unsaved-line'}
      role="status"
      onAnimationEnd={() => {
        if (entry.leaving) gone(entry.key);
      }}
    >
      <span>Not saved yet: {WHY[entry.item.reason]}. Flint keeps trying.</span>
      <button
        type="button"
        className="sync-chip"
        onClick={() => void window.flintMain.unsavedAct({ kind: 'retry' })}
      >
        Try now
      </button>
      <CopyText id={entry.item.listId} chip />
    </p>
  );
}

type Said =
  | { readonly kind: 'waiting'; readonly items: readonly UnsavedItem[] }
  | { readonly kind: 'other'; readonly other: UnsavedState['others'][number] };

const sentence = (items: readonly UnsavedItem[]): string => {
  const [first, second] = items;
  if (!first) return '';
  if (!second) return `“${first.name}” isn’t saved yet: ${WHY[first.reason]}`;
  return items.length === 2
    ? `“${first.name}” and “${second.name}” aren’t saved yet`
    : `“${first.name}” and ${items.length - 1} others aren’t saved yet`;
};

/**
 * The message at the bottom, for what isn't saved in the lists not on screen; it stays until that is
 * saved. It gives way to the ordinary toasts (`quiet`) and comes back after them.
 */
export function UnsavedToast(props: {
  /** The list or note on screen: its own line says it. */
  readonly current: string | null;
  readonly quiet: boolean;
  readonly className?: string;
  readonly onOpen: (id: string) => void;
}): ReactElement | null {
  const { items, others } = useUnsaved();
  const elsewhere = items.filter((each) => each.listId !== props.current);
  const [other] = others;
  const said: Said[] = props.quiet
    ? []
    : elsewhere.length > 0
      ? [{ kind: 'waiting', items: elsewhere }]
      : other
        ? [{ kind: 'other', other }]
        : [];
  // One message whose words change; another version is a new one.
  const { entries, gone } = usePresence(said, (each) =>
    each.kind === 'waiting' ? 'waiting' : each.other.listId,
  );
  const entry = entries.find((each) => !each.leaving) ?? entries[0];
  if (!entry) return null;
  const value = entry.item;
  const id = value.kind === 'waiting' ? (value.items[0]?.listId ?? '') : value.other.listId;
  const note = value.kind === 'other' || value.items[0]?.kind === 'note';
  return (
    <div
      key={entry.key}
      className={['toast', 'unsaved', props.className ?? '', entry.leaving ? 'leaving' : '']
        .filter(Boolean)
        .join(' ')}
      role="status"
      onAnimationEnd={() => {
        if (entry.leaving) gone(entry.key);
      }}
    >
      <span>
        {value.kind === 'waiting'
          ? sentence(value.items)
          : value.other.typed
            ? `A newer Flint changed “${value.other.of}”. What you typed is in “${value.other.name}”`
            : `“${value.other.of}” changed meanwhile. The other version is in “${value.other.name}”`}
      </span>
      <button
        type="button"
        onClick={() => {
          props.onOpen(id);
          if (value.kind === 'other') void window.flintMain.unsavedAct({ kind: 'seen', id });
        }}
      >
        {note ? 'Open note' : 'Open list'}
      </button>
      {value.kind === 'waiting' ? (
        <CopyText id={id} />
      ) : (
        <button
          type="button"
          className="toast-dismiss"
          onClick={() => void window.flintMain.unsavedAct({ kind: 'seen', id })}
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
