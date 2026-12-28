import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import type { EditorView } from '@codemirror/view';
import { noteAppend } from '@flint/core/shorthand';
import { SavedText } from '@flint/editor';
import { UnsavedLine } from '../ui/Unsaved.js';
import { MarkdownEditor } from '../editor/MarkdownEditor.js';
import { useNoteEditing, type EditorWindow } from '../editor/note-editing.js';
import type { ShowImage } from './Body.js';
import { SourceLine } from './SourceLine.js';

const SAVE_AFTER_MS = 600;
const RETRY_SAVE_MS = 3000;

/**
 * A note in the live-preview editor (M5, NOTE-01, D-79): saved 600 ms after typing stops, when the
 * editor loses focus, and when another list is opened. A change from outside Flint shows at once
 * unless there is unsaved typing, which wins (it is saved over it, like any edit).
 *
 * D-109: one window edits a note at a time (`useNoteEditing`): while the other window edits it,
 * it shows here updating live, read-only, with "Editing in mini mode"; a click into it takes the
 * editing over once the other window has saved. Mini mode's Note tab uses it too, with no note yet:
 * the quick note is made on the first keystroke (`create`).
 */
export function NoteEditor(props: {
  /** The note; '' for one not made yet (it is made on the first keystroke, `create`). */
  readonly id: string;
  readonly text: string;
  readonly readOnly: boolean;
  /**
   * Flint added its header to a file that had none (D-23), or the note was made: its ID, and the
   * one this editor had for it before ('' for a note not made yet). D-143: the window keeps this
   * editor for that one step only.
   */
  readonly onId: (id: string, from: string) => void;
  /** MEDIA-01: an image opens the lightbox. */
  readonly onImage: ShowImage;
  /** NOTE-06, D-84: shown in monospace (this machine's choice); null: no Monospace toggle. */
  readonly mono: boolean | null;
  /** NOTE-09, D-141: in Source mode (this machine's choice); null or absent: no toggle. */
  readonly source?: boolean | null;
  /** D-86: just made by Convert to note: the cursor goes to the end of the text, ready to type. */
  readonly focus?: boolean;
  /**
   * D-107: the caret has arrived. The request stands until then, so an editor made again as the
   * view settles (or a render over it) still takes it.
   */
  readonly onFocused?: () => void;
  /** D-109: which window this is (the main window unless said). */
  readonly window?: EditorWindow;
  /** D-109: makes the note on the first keystroke (mini mode's Note tab); its ID, or null. */
  readonly create?: () => Promise<string | null>;
  readonly className?: string;
  readonly placeholder?: string;
  /** D-110: what is typed, as it is typed (mini's Note tab knows when the note is empty). */
  readonly onText?: (value: string) => void;
  /**
   * MINI-02, D-157: a selection captured into the note (mini's hotkey): added at the end as a
   * paragraph of its own, code fenced, then saved at once; `focus`: the caret goes after it. One
   * request at a time, answered with `onAppended`.
   */
  readonly append?: { readonly id: number; readonly text: string; readonly focus: boolean } | null;
  readonly onAppended?: (id: number) => void;
}): ReactElement {
  const { id, text, readOnly, onId, onImage, mono, focus, onFocused } = props;
  const view = useRef<EditorView | null>(null);
  const me = props.window ?? 'main';
  const latest = useRef({ id });
  /** D-200: what was typed here, and what the file has of it. */
  const [ledger] = useState(() => new SavedText(text));
  const timer = useRef<number | undefined>(undefined);
  /** The save under way, and how often one failed in a row. */
  const saving = useRef<Promise<unknown> | null>(null);
  const failed = useRef(0);
  const creating = useRef<Promise<string | null> | null>(null);
  // What the editor shows: the note's text, or the other window's live text (also what it handed
  // over, kept until a newer read).
  const [base, setBase] = useState(text);

  useEffect(() => {
    latest.current.id = id;
  }, [id]);
  useEffect(() => {
    setBase(text);
  }, [text]);

  /** Saves what is waiting (making the note first if it has none); the text it has. */
  const saveNow = async (): Promise<string> => {
    window.clearTimeout(timer.current);
    // Nothing the file hasn't got, or won't have in a moment (typed and taken back, say): what
    // changed elsewhere meanwhile isn't written over.
    if (!ledger.unsaved) {
      await saving.current;
      return ledger.value;
    }
    if (!latest.current.id) {
      if (!props.create) return ledger.value;
      creating.current ??= props.create();
      const made = await creating.current;
      if (!made) return ledger.value;
      if (!latest.current.id) {
        latest.current.id = made;
        onId(made, '');
      }
      // Another key that waited for the note too has sent it all: sent again, it would count as
      // written even if that save fails (D-200).
      if (!ledger.unsaved) {
        await saving.current;
        return ledger.value;
      }
    }
    const { id: noteId } = latest.current;
    const sent = ledger.value;
    // D-198: with the text the file had, so main keeps what was added at its end meanwhile.
    const before = ledger.save();
    const save = window.flintMain.saveNote(noteId, sent, before).catch(() => null);
    saving.current = save;
    const outcome = await save;
    ledger.saved(sent, outcome?.ok === true);
    if (outcome?.ok) failed.current = 0;
    // Not saved (another program holds the file, a full disk): tried again, for a while.
    else if (view.current && ++failed.current <= 20)
      timer.current = window.setTimeout(() => void saveRef.current(), RETRY_SAVE_MS);
    if (outcome?.ok && outcome.listId !== noteId) {
      latest.current.id = outcome.listId;
      onId(outcome.listId, noteId);
    }
    return sent;
  };
  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const save = (): void => void saveRef.current();
  // Opening another list saves what was typed.
  useEffect(() => () => void saveRef.current(), []);

  const editing = useNoteEditing(
    id || null,
    me,
    () => {
      save();
      return ledger.value;
    },
    (value) => ledger.handOver(value),
  );
  // In the step it comes in, before a key can (D-201): the editor may unlock in the same one.
  useLayoutEffect(() => {
    if (editing.liveText) setBase(editing.liveText.text);
  }, [editing.liveText]);
  const { locked } = editing;
  // A note made on the first keystroke was focused before it had an ID: it claims it once it has.
  // (Only then: claiming again whenever the editing moved would take it straight back.)
  const focused = useRef(false);
  const hadId = useRef(id !== '');
  const claimRef = useRef(editing.claim);
  claimRef.current = editing.claim;
  useEffect(() => {
    if (id === '' || hadId.current) return;
    hadId.current = true;
    if (focused.current) claimRef.current();
  }, [id]);

  // MINI-02, D-157: a captured selection goes at the end of the note, as a paragraph of its own
  // (`noteAppend`), and is saved at once (a late read of the file must never show without it).
  // While another window edits the note, the editing is claimed first; the text goes in once it has.
  const appendRef = useRef(props.append);
  appendRef.current = props.append;
  const onAppendedRef = useRef(props.onAppended);
  onAppendedRef.current = props.onAppended;
  const appendId = props.append?.id;
  useEffect(() => {
    const request = appendRef.current;
    const editor = view.current;
    if (!request || !editor || appendId === undefined) return;
    if (locked && !readOnly) {
      claimRef.current();
      return;
    }
    const doc = editor.state.doc.toString();
    const insert = readOnly ? '' : noteAppend(doc, request.text);
    editor.dispatch({
      ...(insert !== '' && { changes: { from: doc.length, insert } }),
      selection: { anchor: doc.length + insert.length },
      scrollIntoView: true,
    });
    if (insert !== '') save();
    if (request.focus) editor.focus();
    onAppendedRef.current?.(request.id);
  }, [appendId, locked, readOnly]);

  return (
    <>
      {id !== '' && <UnsavedLine id={id} />}
      {editing.elsewhere && (
        <p className="note-elsewhere" role="status">
          {editing.elsewhere}
        </p>
      )}
      <SourceLine
        on={props.source === true && id !== ''}
        onOff={() => void window.flintMain.noteSource(id, false)}
      />
      <MarkdownEditor
        text={base}
        className={[
          props.className ?? 'note-editor',
          mono ? 'mono' : '',
          locked ? 'locked' : '',
        ].join(' ')}
        {...(mono !== null && {
          monospace: { on: mono, toggle: () => void window.flintMain.noteMono(id, !mono) },
        })}
        {...(props.source != null &&
          id !== '' && {
            source: {
              on: props.source,
              toggle: () => void window.flintMain.noteSource(id, props.source !== true),
            },
          })}
        ariaLabel="Note"
        readOnly={readOnly}
        locked={locked}
        {...(focus && !readOnly ? { autoFocus: true, caretAtEnd: true } : {})}
        {...(readOnly ? {} : { placeholder: props.placeholder ?? 'Write here' })}
        handlers={{
          openLink: (href) => window.flintMain.openLink(href),
          openImage: (images, index) => onImage(images, index),
        }}
        ledger={ledger}
        onChange={(value) => {
          props.onText?.(value);
          editing.typed(value);
          window.clearTimeout(timer.current);
          // The first keystroke of a note not made yet makes it at once.
          if (!latest.current.id && props.create) save();
          else timer.current = window.setTimeout(save, SAVE_AFTER_MS);
        }}
        onBlur={() => {
          focused.current = false;
          save();
        }}
        onFocus={() => {
          focused.current = true;
          editing.claim();
          if (focus) onFocused?.();
        }}
        onView={(editor) => {
          view.current = editor;
        }}
      />
    </>
  );
}
