import './host.js';
import { useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { blockFor, classifyPaste, fencedBlock } from '@flint/core/shorthand';
import {
  conflictView,
  editorExtensions,
  fromEditor,
  insertBlock,
  activeCell,
  inMissingCell,
  isCellsMarkdown,
  lineEndingOf,
  previewMode,
  textChanges,
  type SavedText,
  replaceLink,
  sourceMode,
  toEditor,
  type LineEnding,
  type PreviewHandlers,
} from '@flint/editor';
import {
  announce,
  announceLinked,
  isImageLink,
  isVideoLink,
  openAttachment,
} from '../media/media.js';
import { durationMs, reducedMotion } from '../ui/motion.js';
import { attachTarget } from '../attach-target.js';

/**
 * The note editor in React (M5, D-79): notes, and task bodies on their page and inline. It owns its
 * text while it lives; `text` from outside replaces it only while nothing typed is pending (a
 * change from outside Flint, an undo), like the plain note field before it.
 *
 * Pasting follows CAP-06 (D-79): raw code, JSON and stack traces go in fenced, on lines of their
 * own; a pasted image is saved to `attachments/` and linked; markdown and plain text paste as they
 * are.
 */
export function MarkdownEditor(props: {
  readonly text: string;
  readonly className: string;
  readonly ariaLabel: string;
  readonly readOnly?: boolean;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  /** Put the cursor at the end when it starts (a body opened to be edited). */
  readonly caretAtEnd?: boolean;
  readonly handlers?: PreviewHandlers;
  /** Every change, as it is typed. */
  readonly onChange?: (text: string) => void;
  /** D-200: what was typed and what the file has of it: whether `text` may go in now. */
  readonly ledger: SavedText;
  /** Leaving the editor (focus elsewhere; from a table's cell to another isn't leaving). */
  readonly onBlur?: (text: string) => void;
  /** D-107: the editor took the focus (a caret asked for has arrived). */
  readonly onFocus?: () => void;
  /** D-157: the editor's view once it exists (null when it goes), for an insertion from outside. */
  readonly onView?: (view: EditorView | null) => void;
  /**
   * D-109: shown read-only for now (another window edits the note), yet still focusable, so a click
   * into it can take the editing over.
   */
  readonly locked?: boolean;
  /** Esc (a body's field saves and closes). */
  readonly onEscape?: (text: string) => void;
  /** NOTE-06, D-84: a note's Monospace toggle, in its menu (and Ctrl+Shift+M). */
  readonly monospace?: { readonly on: boolean; readonly toggle: () => void };
  /** NOTE-09, D-141: a note's Source mode, in its menu (and Ctrl+Shift+E); notes only. */
  readonly source?: { readonly on: boolean; readonly toggle: () => void };
}): ReactElement {
  const {
    text,
    className,
    ariaLabel,
    readOnly = false,
    placeholder,
    autoFocus,
    caretAtEnd,
    locked = false,
  } = props;
  const lock = useRef(new Compartment());
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  /** The note's line ending, given back with every text (D-141: byte-exact files). */
  const eol = useRef<LineEnding>(lineEndingOf(text));
  const out = (editor: EditorView): string => fromEditor(editor.state.doc.toString(), eol.current);
  /** A text from outside that waits: looked at again until it can go in. */
  const retry = useRef(0);
  const takeRef = useRef(() => {});

  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc: toEditor(text),
        ...(caretAtEnd ? { selection: { anchor: toEditor(text).length } } : {}),
        extensions: [
          editorExtensions({
            readOnly,
            source: props.source?.on === true,
            ...(placeholder ? { placeholder } : {}),
            handlers: {
              // D-84: a link to an attachment (a document) opens in its default app, by Flint's rules.
              openLink: (href) => {
                if (/^(https?|mailto):/i.test(href)) latest.current.handlers?.openLink?.(href);
                else void openAttachment(null, href);
              },
              openImage: (images, index) => latest.current.handlers?.openImage?.(images, index),
            },
            onEscape: () => {
              const done = latest.current.onEscape;
              if (!done) return false;
              done(out(editor));
              return true;
            },
            onPaste: (event, target) => paste(event, target),
            // NOTE-02, NOTE-03 (D-82): the formatting menus, in the main window's terms.
            commands: () => ({
              pickImage: () => window.flintMain.pickImage(attachTarget()),
              monospace: latest.current.monospace,
              source: latest.current.source,
              edit: (command) => window.flintMain.edit(command),
              pastePlain: () => {
                plainPaste = true;
                window.flintMain.edit('pasteAndMatchStyle');
                // A paste that brings no text fires no paste event: the next one is normal again.
                window.setTimeout(() => {
                  plainPaste = false;
                }, 500);
              },
            }),
          }),
          EditorView.updateListener.of((update) => {
            const outside = update.transactions.some((tr) => tr.annotation(fromOutside));
            if (update.docChanged && !outside) {
              const typed = out(update.view);
              latest.current.ledger.typed(typed);
              latest.current.onChange?.(typed);
            }
            if (update.focusChanged && !update.view.hasFocus && !keysIn(update.view)) {
              latest.current.onBlur?.(out(update.view));
              latest.current.ledger.left();
            }
            if (update.focusChanged && update.view.hasFocus) latest.current.onFocus?.();
          }),
          // SYNC-01, D-161 Q5: sync's conflict callouts as cards.
          conflictView,
          EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
          lock.current.of(locked ? EditorState.readOnly.of(true) : []),
          // MEDIA-01, D-84: files dragged in (from Explorer) go where they are dropped.
          EditorView.domEventHandlers({
            drop: (event, target) => {
              const files = [...(event.dataTransfer?.files ?? [])];
              if (files.length === 0 || readOnly || latest.current.locked) return false;
              event.preventDefault();
              const at = target.posAtCoords({ x: event.clientX, y: event.clientY });
              if (at !== null) target.dispatch({ selection: { anchor: at } });
              void addFiles(target, files);
              return true;
            },
          }),
        ],
      }),
    });
    view.current = editor;
    latest.current.onView?.(editor);
    if (autoFocus) editor.focus();
    // D-200: a table's cell has an editor of its own, so the note's hears nothing of the keyboard
    // coming to one or leaving from it: the same as for the note (it saves, it takes the editing).
    const inCell = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('.cm-fl-cell-active') !== null;
    let leaving = 0;
    const onIn = (event: FocusEvent): void => {
      window.clearTimeout(leaving);
      if (inCell(event.target)) latest.current.onFocus?.();
    };
    const onOut = (event: FocusEvent): void => {
      if (!inCell(event.target)) return;
      window.clearTimeout(leaving);
      // Once the keyboard is where it goes (the next cell, the note, or away).
      leaving = window.setTimeout(() => {
        if (view.current !== editor || editor.hasFocus || keysIn(editor)) return;
        latest.current.onBlur?.(out(editor));
        latest.current.ledger.left();
      }, 10);
    };
    // D-201: a press into a note another window has asks for it, also when the keyboard was here all
    // along (then nothing says it came).
    // Not a press on a picture: that only looks at it (D-205).
    const onPress = (event: MouseEvent): void => {
      const looking = (event.target as Element).closest('.cm-fl-image img') !== null;
      if (latest.current.locked && !looking) latest.current.onFocus?.();
    };
    editor.contentDOM.addEventListener('mousedown', onPress, true);
    editor.contentDOM.addEventListener('focusin', onIn);
    editor.contentDOM.addEventListener('focusout', onOut);
    return () => {
      window.clearTimeout(leaving);
      window.clearTimeout(retry.current);
      view.current = null;
      latest.current.onView?.(null);
      editor.destroy();
    };
    // The editor is made once; its handlers are read through `latest`.
  }, []);

  // D-106: asked for the caret (a quick note, a new note): it takes it even when the editor was
  // there already, and again over the next frames if something took it back as the view settled.
  useEffect(() => {
    const editor = view.current;
    if (!autoFocus || !editor) return;
    if (!editor.hasFocus) editor.focus();
    // Not cancelled when the request is cleared (that happens at once); gone with the editor.
    let frames = 0;
    const check = (): void => {
      if (view.current !== editor) return;
      if (!editor.hasFocus) editor.focus();
      if (++frames < 2) requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, [autoFocus]);

  // A change from outside shows when nothing typed is waiting to be saved. D-143: not an undo step
  // (Ctrl+Z here undoes only what was done here, never the file changed elsewhere, nor another
  // note's text brought back into this one), so undo maps what was typed over it.
  // D-200: one that had to wait is looked at again, so it is never left out for good (a letter
  // typed and taken back saves nothing, so no newer text would come and settle it).
  takeRef.current = (): void => {
    window.clearTimeout(retry.current);
    const editor = view.current;
    if (!editor) return;
    eol.current = lineEndingOf(text);
    const composing =
      editor.composing || (EditorView.findFromDOM(cellOf(editor))?.composing ?? false);
    const { ledger, locked: elsewhere = false } = latest.current;
    const verdict = ledger.judge(text, {
      composing,
      locked: elsewhere,
      keys: keysIn(editor),
    });
    if (verdict === 'wait') retry.current = window.setTimeout(() => takeRef.current(), RETRY_MS);
    if (verdict !== 'take') return;
    ledger.took(text);
    const changes = editor.state.changes(textChanges(editor.state.doc.toString(), toEditor(text)));
    const inCell = editor.hasFocus ? null : activeCell(editor.state);
    const row = inCell?.table.rows[inCell.row];
    const cell = row?.cells[inCell?.column ?? 0];
    const covered = (part: { from: number; to: number } | undefined): boolean =>
      part !== undefined && changes.touchesRange(part.from, part.to) === 'cover';
    const missing = inMissingCell(editor.state);
    editor.dispatch({
      changes,
      annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)],
    });
    // The cell being typed in went away: the keys go nowhere rather than into its neighbour.
    const gone = covered(row) || covered(cell) || (missing && !inMissingCell(editor.state));
    if (gone && keysIn(editor)) (document.activeElement as HTMLElement | null)?.blur();
  };
  // In the same step, before the editor unlocks (below): a note handed over is typed in as it is.
  useLayoutEffect(() => takeRef.current(), [text]);

  // NOTE-09, D-141: Source mode switched: the live preview off or on, the text fading over (Q12).
  const sourceOn = props.source?.on === true;
  const shownSource = useRef(sourceOn);
  useEffect(() => {
    const editor = view.current;
    if (!editor || shownSource.current === sourceOn) return;
    shownSource.current = sourceOn;
    editor.dispatch({ effects: previewMode.reconfigure(sourceMode(sourceOn)) });
    if (!reducedMotion())
      editor.contentDOM.animate([{ opacity: 0.25 }, { opacity: 1 }], {
        duration: durationMs('--fl-dur-state', 260),
        easing: 'ease-out',
      });
  }, [sourceOn]);

  // D-109: locked while another window edits the note, unlocked once this one may type: in the same
  // step as the line that says so goes (D-200), or a first letter typed right then was ignored.
  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: lock.current.reconfigure(locked ? EditorState.readOnly.of(true) : []),
    });
  }, [locked]);

  return <div ref={host} className={`md-editor ${className}`} />;
}

/** How often a text from outside that has to wait is looked at again. */
const RETRY_MS = 500;

/**
 * D-200: whether the keyboard is in the note, a table's cell included: a cell has an editor of its
 * own, so the note's has no focus then, and a change from outside took back what was being typed.
 */
const keysIn = (editor: EditorView): boolean =>
  editor.hasFocus || (document.hasFocus() && editor.contentDOM.contains(document.activeElement));

/** The active cell's own editor element, or the note's. */
const cellOf = (editor: EditorView): HTMLElement =>
  editor.contentDOM.querySelector<HTMLElement>('.cm-fl-cell-active .cm-editor') ?? editor.dom;

/** D-109: a change that came from outside (a save, another window's typing): not typing here. */
const fromOutside = Annotation.define<boolean>();

/** Paste as plain text (NOTE-02): the next paste skips CAP-06's fencing. */
let plainPaste = false;

function paste(event: ClipboardEvent, view: EditorView): boolean {
  if (plainPaste) {
    plainPaste = false;
    return false;
  }
  const data = event.clipboardData;
  if (!data) return false;
  // D-84: files copied in Explorer come with their paths: copied in, or linked when large.
  const files = [...data.files].filter((file) => window.flintMain.pathFor(file) !== '');
  if (files.length > 0) {
    event.preventDefault();
    void addFiles(view, files);
    return true;
  }
  const image = [...data.items]
    .find((item) => item.kind === 'file' && item.type.startsWith('image/'))
    ?.getAsFile();
  if (image) {
    event.preventDefault();
    void image
      .arrayBuffer()
      .then((buffer) => window.flintMain.attach(new Uint8Array(buffer), image.type, attachTarget()))
      .then((link) => {
        if (link) insertBlock(view, `![](${link})`);
      });
    return true;
  }
  // D-144 (Proposed): cells copied from a Flint table (their markdown beside the tab-separated
  // text) paste into a note as a table of their own; Ctrl+Shift+V pastes the plain text.
  const cells = data.getData('text/markdown');
  if (cells !== '' && isCellsMarkdown(cells)) {
    event.preventDefault();
    insertBlock(view, cells, cells.length, true);
    return true;
  }
  const pasted = data.getData('text/plain');
  const kind = classifyPaste(pasted);
  if (kind === 'text') return false;
  event.preventDefault();
  try {
    insertBlock(view, fencedBlock(blockFor(pasted).text, kind === 'json' ? 'json' : ''));
  } catch {
    // D-91: a paste always lands: as it is, when the code block can't be made.
    view.dispatch(view.state.replaceSelection(pasted.replace(/\r\n?/g, '\n')));
  }
  return true;
}

/**
 * MEDIA-01, MEDIA-03, D-84: files dragged or pasted in: each copied into attachments/ (or linked
 * where it is when over 25 MB, with the notice), inserted at the cursor: pictures and videos as
 * images, other files as links. Programs and scripts are refused.
 */
async function addFiles(view: EditorView, files: readonly File[]): Promise<void> {
  for (const file of files) {
    const path = window.flintMain.pathFor(file);
    if (path === '') continue;
    const outcome = await window.flintMain.attachFile(path, attachTarget());
    if (!outcome) continue;
    if (!outcome.ok) {
      announce(outcome.problem);
      continue;
    }
    const media = isImageLink(outcome.link) || isVideoLink(outcome.link);
    insertBlock(view, media ? `![](${outcome.link})` : `[${outcome.name}](${outcome.link})`);
    if (outcome.linked)
      announceLinked({
        name: outcome.name,
        link: outcome.link,
        relink: (next) => view.dom.isConnected && replaceLink(view, outcome.link, next),
      });
  }
}
