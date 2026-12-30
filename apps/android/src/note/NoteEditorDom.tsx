'use dom';

/**
 * The note editor on the phone (MOB-07, D-165 Q3): the desktop's CodeMirror live preview
 * (packages/editor) in a web view. One web view stays for as long as Flint runs (docs/05 §8): each
 * note is a new document in it, so opening one waits for nothing. The text comes in with `note`;
 * every change goes back to the native screen, which saves it. The native keyboard bar calls `run`.
 */
import '../../../../docs/design/tokens.css';
import '@flint/editor/editor.css';
import { indentLess, indentMore, redo, undo } from '@codemirror/commands';
import { forceParsing, syntaxTree } from '@codemirror/language';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { setBuiltInLinksOff, setLinkPatterns, type LinkPattern } from '@flint/core/links';
import { lookAgain, ON_ITS_WAY_MS } from '@flint/core/sync';
import {
  conflictView,
  countText,
  EDITOR_COMMANDS,
  editorExtensions,
  endFind,
  findAgain,
  findText,
  flashMatches,
  fromEditor,
  lineEndingOf,
  setConflictDevice,
  setEditorHost,
  textChanges,
  toEditor,
} from '@flint/editor';
import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom';
import { memo, useEffect, useRef, useState, type ReactElement, type Ref } from 'react';

/**
 * What this page may do (docs/05 §8): run its own code and show local fonts and pictures; never ask
 * the network, whatever a note says. (A development build's page comes from the bundler.)
 */
if (!__DEV__) {
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content =
    "default-src 'none'; script-src file:; style-src file: 'unsafe-inline'; font-src file:; img-src file: data:";
  document.head.append(policy);
}

/** Why the text comes to be saved: while typing, on leaving Flint, on leaving the note. */
export type SaveMoment = 'typing' | 'away' | 'leaving';

export interface NoteEditorHandle extends DOMImperativeFactory {
  /**
   * A keyboard-bar command: an editor command's id, or `indent`, `outdent`, `undo`, `redo`;
   * `insert` with a text for a block of its own; or `flush`: the text goes to be saved now (with
   * it, why: 'away' or 'leaving'); or `focus`: the cursor into it, `blur`: out of it, and the
   * keyboard goes. Find in the note (MOB-15): `find` with the words, `findNext`,
   * `findPrevious`, `findEnd`.
   */
  run: (...args: unknown[]) => void;
}

/** Where a note was left: the line at the top of the screen, and how much of it was scrolled by. */
export interface NotePlace {
  readonly line: number;
  readonly offset: number;
}

/** A note to show. A new `turn` opens it again, whatever the editor has. */
export interface OpenNote {
  readonly turn: number;
  readonly text: string;
  readonly mono: boolean;
  readonly readOnly: boolean;
  /** Opens there and lights it once: a line the search found, from 0 (MOB-14). */
  readonly line: number | null;
  /** Where it was left (D-218). */
  readonly place: NotePlace | null;
}

/**
 * What the open note is now, when something else changed it (a sync, or this very save merged with
 * another device's change). `from`: the text it was made from; an editor with anything else in it
 * has typing that isn't saved yet, and that save brings the two together (`Workspace.overlaid`).
 */
export interface OutsideText {
  readonly turn: number;
  readonly from: string;
  readonly text: string;
}

export interface LinkSettings {
  readonly patterns: readonly LinkPattern[];
  readonly builtInOff: readonly string[];
}

const NO_PICKER = { pickImage: (): Promise<string | null> => Promise.resolve(null) };

/** How long after the last keystroke the text goes to the native side to be saved. */
const SAVE_AFTER_MS = 400;
/** While a keyboard still composes a word, a change from outside waits this long. */
const RETRY_MS = 500;

const VIDEO = /\.(mp4|m4v|webm|mov)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Which of the keyboard bar's formats the cursor is in. */
function formatsAt(state: EditorState): string {
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head).text;
  const found: string[] = [];
  if (/^\s*[-*+] \[[ xX]\]/.test(line)) found.push('task');
  else if (/^\s*[-*+] /.test(line)) found.push('bullet');
  else if (/^\s*\d+[.)] /.test(line)) found.push('number');
  if (/^ {0,3}#{1,6} /.test(line)) found.push('h2');
  for (let node = syntaxTree(state).resolveInner(head, -1); node.parent; node = node.parent)
    if (node.name === 'StrongEmphasis') {
      found.push('bold');
      break;
    }
  return found.join(' ');
}

/** Scrolled by no more than its name and a line or two, a note is still at its start. */
const AT_START = 60;

/** The line at the top of the screen; null at the start, and for a text that is all on screen. */
function placeOf(editor: EditorView): NotePlace | null {
  const above = -editor.documentTop;
  const end = editor.lineBlockAt(editor.state.doc.length).bottom;
  if (above <= AT_START || end < window.innerHeight) return null;
  const block = editor.lineBlockAtHeight(above);
  return {
    line: editor.state.doc.lineAt(block.from).number - 1,
    offset: Math.max(0, Math.round(above - block.top)),
  };
}

const WIFI = 'M3 9.5a13 13 0 0 1 18 0M6 13a8.5 8.5 0 0 1 12 0M9 16.4a4.2 4.2 0 0 1 6 0M12 19.5v.01';

/** The card in a note for a picture or file that waits for Wi-Fi: what, how large, and Get now. */
function waitingCard(
  name: string,
  onGet: () => void,
): { readonly element: HTMLElement; readonly show: (what: string, share: number | null) => void } {
  const make = (tag: string, className: string, ...inside: Node[]): HTMLElement => {
    const element = document.createElement(tag);
    element.className = className;
    element.append(...inside);
    return element;
  };
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', WIFI);
  icon.append(line);
  const title = make('div', 'title');
  const detail = make('div', 'what');
  const button = make('button', '');
  button.textContent = 'Get now';
  button.setAttribute('type', 'button');
  button.setAttribute('aria-label', `Get ${name} on mobile data`);
  const done = document.createElement('i');
  const bar = make('div', 'bar', done);
  bar.setAttribute('role', 'progressbar');
  const element = make(
    'div',
    'fl-phone-wait',
    icon,
    make('div', 'words', title, detail),
    button,
    bar,
  );
  element.contentEditable = 'false';
  // A tap on it is no tap in the text: no cursor, and no keyboard.
  for (const event of ['pointerdown', 'mousedown', 'mouseup', 'touchstart', 'touchend'])
    element.addEventListener(event, (tap) => tap.stopPropagation());
  element.addEventListener('mousedown', (tap) => tap.preventDefault());
  element.addEventListener('click', (tap) => {
    tap.stopPropagation();
    tap.preventDefault();
  });
  button.addEventListener('click', onGet);
  return {
    element,
    show: (what, share) => {
      const percent = Math.round((share ?? 0) * 100);
      element.classList.toggle('loading', share !== null);
      title.textContent =
        share === null ? 'Waiting for Wi-Fi' : percent === 0 ? 'Loading…' : `Loading… ${percent}%`;
      detail.textContent = `${name} · ${what}`;
      done.style.width = `${Math.max(3, percent)}%`;
      bar.setAttribute('aria-valuenow', String(percent));
    },
  };
}

function NoteEditorDom(props: {
  readonly ref: Ref<NoteEditorHandle>;
  /** The address of the folder its pictures are in, with its `/` at the end. */
  readonly root: string;
  readonly note: OpenNote | null;
  readonly outside: OutsideText | null;
  /** This phone's name, for the conflict cards. */
  readonly device: string;
  readonly links: LinkSettings;
  /** The note's name, large above its text (mockup 14); a task's title over its notes, smaller. */
  readonly title: string;
  readonly ofTask: boolean;
  /** Its name can be typed in place (a note, not a task's notes); an untitled one starts empty. */
  readonly naming: 'no' | 'yes' | 'untitled';
  /** The cursor is in the name, or no more. */
  readonly onNaming: (on: boolean) => Promise<void>;
  /** Why a name can't be used, or null. */
  readonly onCheckName: (turn: number, name: string) => Promise<string | null>;
  /** Renamed, or not: then the old name is back. */
  readonly onRename: (turn: number, name: string) => Promise<boolean>;
  /** Where it is as it is left; null at its top. */
  readonly onPlace: (turn: number, place: NotePlace | null) => Promise<void>;
  readonly onChange: (turn: number, text: string, moment: SaveMoment) => Promise<void>;
  /** Something is being typed: a sync leaves the note alone meanwhile. */
  readonly onTyping: (turn: number) => Promise<void>;
  /** The editor shows this text from outside now. */
  readonly onTook: (turn: number, text: string) => Promise<void>;
  /** The web view (re)started, with nothing open. */
  readonly onStart: () => Promise<void>;
  /** This note's text is on screen, formatted: the native preview over it can go. */
  readonly onReady: (turn: number) => Promise<void>;
  /** It has the cursor (`focus`): the keyboard can come. */
  readonly onFocused: () => Promise<void>;
  readonly onFormats: (formats: string) => Promise<void>;
  /** While finding: `2 of 7`, `No matches`, or nothing. */
  readonly onFound: (count: string) => Promise<void>;
  readonly onOpenLink: (href: string) => Promise<void>;
  readonly onOpenFile: (link: string) => Promise<void>;
  /** A video's first frame, as a picture's address. */
  readonly firstFrame: (link: string) => Promise<string | null>;
  /** Whether an attachment's file is on this phone. */
  readonly isHere: (link: string) => Promise<boolean>;
  /** What waits for Wi-Fi, with its size; null: nothing does. And loads it (D-224 Q3). */
  readonly filesWait: string | null;
  /** How much of it has come, while it loads. */
  readonly filesShare: number | null;
  readonly onGetFiles: () => Promise<void>;
  readonly dom?: DOMProps;
}): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  /** The note in the editor: what it was opened with, and how its lines end. */
  const open = useRef<{ turn: number; saved: string; eol: '\n' | '\r\n' } | null>(null);
  /** The pictures drawn whose file isn't here, each with what draws its card anew. */
  const missing = useRef(new Map<HTMLElement, () => void>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const formats = useRef('');

  /** The text goes to be saved; when leaving (Flint or the note), an unchanged one too. */
  const save = (moment: SaveMoment): void => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const editor = view.current;
    const note = open.current;
    if (!editor || !note) return;
    const text = editor.state.doc.toString();
    if (text === note.saved && moment === 'typing') return;
    // Unchanged, it goes back as it came: not a line ending is touched (docs/04 §4).
    note.saved = text;
    void latest.current.onChange(note.turn, fromEditor(text, note.eol), moment);
  };

  useEffect(() => {
    setLinkPatterns(props.links.patterns);
    setBuiltInLinksOff(props.links.builtInOff);
    // Texts already drawn show their links the new way.
    view.current?.dispatch({ selection: view.current.state.selection });
  }, [props.links]);

  useEffect(() => {
    setEditorHost({
      mediaElement: (link, alt) => {
        const holder = document.createElement('span');
        holder.className = 'fl-phone-media';
        const name = decodeURIComponent(link.split('/').at(-1) ?? link);
        if (/^file:/i.test(link)) {
          // MEDIA-03: a large file linked where it is on a PC; this phone doesn't have it.
          holder.classList.add('away');
          holder.textContent = `${name} · only on a PC`;
          return holder;
        }
        const picture = (source: string): HTMLImageElement => {
          const image = document.createElement('img');
          image.src = source;
          image.alt = alt || name;
          image.dataset['src'] = link;
          image.onerror = () => {
            // Sync brings a note's text first (D-222): an empty card while the file may only be on
            // its way, the words after a while, and the picture by itself once it is there.
            const note = document.createElement('span');
            note.textContent = `${name} · not found`;
            note.className = 'waiting';
            holder.replaceChildren(note);
            holder.classList.add('away');
            const say = (): void => note.classList.remove('waiting');
            setTimeout(say, ON_ITS_WAY_MS);
            // On mobile data it waits for Wi-Fi: said at once, with a button for it (D-224 Q3).
            const card = waitingCard(name, () => void latest.current.onGetFiles());
            const dress = (): void => {
              const { filesWait, filesShare } = latest.current;
              const waits = filesWait !== null;
              holder.classList.toggle('wifi', waits);
              holder.classList.toggle('away', !waits);
              const shown = waits ? card.element : note;
              if (holder.firstChild !== shown) holder.replaceChildren(shown);
              if (waits) card.show(filesWait, filesShare);
            };
            dress();
            missing.current.set(holder, dress);
            void latest.current.isHere(link).then((here) => {
              if (here) {
                say();
                return;
              }
              lookAgain({
                exists: () => latest.current.isHere(link),
                shown: () => holder.isConnected,
                found: () => {
                  missing.current.delete(holder);
                  holder.classList.remove('away', 'wifi');
                  holder.classList.add('found');
                  holder.replaceChildren(picture(source));
                },
              });
            });
          };
          return image;
        };
        const source = `${latest.current.root}${link}`;
        if (IMAGE.test(link)) holder.append(picture(source));
        else {
          holder.classList.add('file');
          holder.textContent = name;
          if (VIDEO.test(link))
            void latest.current.firstFrame(link).then((frame) => {
              if (!frame) return;
              holder.classList.add('video');
              holder.replaceChildren(picture(frame));
            });
        }
        holder.addEventListener('click', (event) => {
          event.preventDefault();
          if (holder.classList.contains('wifi')) return;
          void latest.current.onOpenFile(link);
        });
        return holder;
      },
    });
    void latest.current.onStart();
  }, []);

  // What waits, or how much of it has come, changed: each card in the note says so.
  const { filesWait, filesShare } = props;
  useEffect(() => {
    for (const [holder, dress] of missing.current)
      if (holder.isConnected) dress();
      else missing.current.delete(holder);
  }, [filesWait, filesShare]);

  // A change from outside (another device's): the parts that differ, the cursor stays where it is.
  const { outside, device } = props;
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const take = (): void => {
      const editor = view.current;
      const note = open.current;
      if (!editor || !note || outside?.turn !== note.turn) return;
      const text = toEditor(outside.text);
      const shown = editor.state.doc.toString();
      if (shown !== toEditor(outside.from) || shown === text) return;
      if (editor.composing) {
        retry = setTimeout(take, RETRY_MS);
        return;
      }
      note.saved = text;
      editor.dispatch({
        changes: textChanges(shown, text),
        annotations: Transaction.addToHistory.of(false),
      });
      void latest.current.onTook(note.turn, outside.text);
    };
    take();
    return () => clearTimeout(retry);
  }, [outside]);
  useEffect(() => setConflictDevice(device), [device]);

  const turn = props.note?.turn;
  useEffect(() => {
    const { note } = latest.current;
    if (!host.current || !note) return;
    // What was typed last in the one before is saved to that one (a locked note closing, NOTE-11).
    if (timer.current !== undefined) save('away');
    const text = toEditor(note.text);
    open.current = { turn: note.turn, saved: text, eol: lineEndingOf(note.text) };
    const state = EditorState.create({
      doc: text,
      extensions: [
        // The live preview is part of the editor's extensions (not Source mode, NOTE-09).
        ...editorExtensions({
          placeholder: 'Write something…',
          readOnly: note.readOnly,
          handlers: { openLink: (href) => void latest.current.onOpenLink(href) },
        }),
        conflictView,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && update.state.doc.toString() !== open.current?.saved) {
            if (timer.current === undefined) void latest.current.onTyping(note.turn);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => save('typing'), SAVE_AFTER_MS);
          }
          if (!update.docChanged && !update.selectionSet) return;
          const now = formatsAt(update.state);
          if (now === formats.current) return;
          formats.current = now;
          void latest.current.onFormats(now);
        }),
      ],
    });
    if (view.current) view.current.setState(state);
    else view.current = new EditorView({ parent: host.current, state });
    const editor = view.current;
    host.current.classList.toggle('mono', note.mono);
    window.scrollTo(0, 0);
    const { place } = note;
    const back = place && place.line < state.doc.lines ? state.doc.line(place.line + 1) : null;
    if (back) {
      forceParsing(editor, back.to, 500);
      editor.dispatch({ effects: EditorView.scrollIntoView(back.from, { y: 'start' }) });
    }
    // Parsed as far as it shows, so the first picture has its checkboxes and not their markdown.
    forceParsing(editor, editor.viewport.to, 500);
    if (note.line !== null && note.line < state.doc.lines) {
      const { from, to } = state.doc.line(note.line + 1);
      forceParsing(editor, to, 500);
      editor.dispatch({ effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      flashMatches(editor, [{ from, to }]);
    }
    requestAnimationFrame(() => {
      // The lines above it have their true heights now.
      if (back && place)
        window.scrollBy(0, editor.documentTop + editor.lineBlockAt(back.from).top + place.offset);
      requestAnimationFrame(() => void latest.current.onReady(note.turn));
    });
  }, [turn]);

  useDOMImperativeHandle(
    props.ref,
    () => ({
      run: (...args: unknown[]) => {
        const editor = view.current;
        const [id, detail] = args;
        if (!editor || typeof id !== 'string') return;
        if (id === 'flush') {
          if (open.current) void latest.current.onPlace(open.current.turn, placeOf(editor));
          save(detail === 'leaving' ? 'leaving' : 'away');
          // A name being typed is finished: hiding the keyboard doesn't take it out of its field.
          const active = document.activeElement;
          if (active instanceof HTMLElement && active.matches('.fl-phone-title')) active.blur();
          if (detail === 'leaving') editor.contentDOM.blur();
          return;
        }
        if (id === 'blur') {
          editor.contentDOM.blur();
          return;
        }
        if (id.startsWith('find')) {
          if (id === 'find') findText(editor, typeof detail === 'string' ? detail : '');
          else if (id === 'findEnd') endFind(editor);
          else findAgain(editor, id === 'findNext' ? 'next' : 'previous');
          void latest.current.onFound(id === 'findEnd' ? '' : countText(editor));
          return;
        }
        if (editor.state.readOnly) return;
        if (id === 'focus') {
          editor.focus();
          void latest.current.onFocused();
          return;
        }
        if (id === 'indent') indentMore(editor);
        else if (id === 'outdent') indentLess(editor);
        else if (id === 'undo') undo(editor);
        else if (id === 'redo') redo(editor);
        else if (id === 'insert' && typeof detail === 'string') {
          const line = editor.state.doc.lineAt(editor.state.selection.main.head);
          const insert = `${line.text.trim() === '' ? '' : '\n'}${detail}\n`;
          editor.dispatch({
            changes: { from: line.to, insert },
            selection: { anchor: line.to + insert.length },
            scrollIntoView: true,
          });
        } else EDITOR_COMMANDS.find((command) => command.id === id)?.run(editor, NO_PICKER);
        editor.focus();
      },
    }),
    [],
  );

  return (
    <>
      <style>{PAGE_CSS}</style>
      {/* One box: Expo's page lays out what is in it side by side. */}
      <div className="fl-phone-page">
        {props.naming === 'no' ? (
          <h1 className={props.ofTask ? 'fl-phone-title task' : 'fl-phone-title'}>{props.title}</h1>
        ) : (
          <NoteName
            // Another note's name is another field: what was typed in this one never shows there.
            key={props.note?.turn ?? 0}
            turn={props.note?.turn ?? 0}
            title={props.title}
            untitled={props.naming === 'untitled'}
            onNaming={props.onNaming}
            onFocused={props.onFocused}
            onCheck={props.onCheckName}
            onRename={props.onRename}
          />
        )}
        <div ref={host} className="fl-phone-note" />
      </div>
    </>
  );
}

/** The note's name, typed where it stands (D-218); what is wrong with it is said under it. */
function NoteName(props: {
  readonly turn: number;
  readonly title: string;
  readonly untitled: boolean;
  readonly onNaming: (on: boolean) => Promise<void>;
  /** The keyboard can come: a page just opened doesn't bring it by itself. */
  readonly onFocused: () => Promise<void>;
  readonly onCheck: (turn: number, name: string) => Promise<string | null>;
  readonly onRename: (turn: number, name: string) => Promise<boolean>;
}): ReactElement {
  const { title, untitled } = props;
  const name = useRef<HTMLHeadingElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [wrong, setWrong] = useState<string | null>(null);
  const typed = (): string => (name.current?.textContent ?? '').replace(/\s+/g, ' ').trim();
  // React leaves the text of a field that is typed in alone: it is set here.
  useEffect(() => {
    if (name.current && document.activeElement !== name.current) name.current.textContent = title;
  }, [title]);
  // It is one line: Enter, however a keyboard sends it, is done with it.
  useEffect(() => {
    const field = name.current;
    const enter = (event: InputEvent): void => {
      if (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak') return;
      event.preventDefault();
      field?.blur();
    };
    field?.addEventListener('beforeinput', enter);
    return () => field?.removeEventListener('beforeinput', enter);
  }, []);
  const leave = (): void => {
    const to = typed();
    const back = (): void => {
      if (name.current && document.activeElement !== name.current)
        name.current.textContent = latest.current.title;
    };
    setWrong(null);
    void latest.current.onNaming(false);
    if (to === '' || to === latest.current.title) back();
    else void latest.current.onRename(props.turn, to).then((done) => (done ? undefined : back()));
  };
  return (
    <>
      <h1
        ref={name}
        className="fl-phone-title"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        aria-label="The note’s name"
        enterKeyHint="done"
        data-placeholder="Note name"
        onFocus={() => {
          if (untitled && name.current) name.current.textContent = '';
          void latest.current.onNaming(true);
          void latest.current.onFocused();
        }}
        onInput={() => {
          const now = typed();
          if (now === '') setWrong(null);
          else
            void latest.current
              .onCheck(props.turn, now)
              .then((said) => typed() === now && setWrong(said));
        }}
        onBlur={leave}
      />
      {wrong !== null && <p className="fl-phone-wrong">{wrong}</p>}
    </>
  );
}

export default memo(NoteEditorDom);

/** D-60: the desktop's font files, from the app's own assets (`modules/flint-system`). */
const FACES = [
  ['Onest', 'Onest-Variable', '100 900', ''],
  ...[400, 500, 600, 700].map((weight, index) => [
    'FiraGO',
    `FiraGO-${['Regular', 'Medium', 'SemiBold', 'Bold'][index] ?? 'Regular'}`,
    String(weight),
    'unicode-range: U+10A0-10FF, U+1C90-1CBF, U+2D00-2D2F;',
  ]),
  ['Geist Mono', 'GeistMono-Variable', '100 900', ''],
]
  .map(
    ([family, file, weight, range]) =>
      `@font-face { font-family: '${family ?? ''}'; src: url('file:///android_asset/${file ?? ''}.woff2') format('woff2'); font-weight: ${weight ?? ''}; font-display: block; ${range ?? ''} }`,
  )
  .join('\n');

const PAGE_CSS = `
${FACES}
html, body { margin: 0; background: var(--fl-ground-window); color: var(--fl-text-body); }
body { font-family: var(--fl-font-ui); -webkit-text-size-adjust: 100%; -webkit-tap-highlight-color: transparent; }
/* The desktop's own button reset (app.css). */
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; }
/* min-width: a long code line scrolls or wraps in the page, it doesn't widen it. */
.fl-phone-page { width: 100%; min-width: 0; }
/* Mockup 14: 44.8 px for a name on one line; a longer one's lines stay close. */
.fl-phone-title {
  margin: 0; padding: 9.6px 22px 11.6px; font-size: 28px; font-weight: 700; line-height: 1.2;
  letter-spacing: -0.025em; color: var(--fl-text-heading-soft); overflow-wrap: anywhere;
}
.fl-phone-title.task {
  padding-bottom: 14px; font-size: 22px; font-weight: 600; line-height: 1.3;
  letter-spacing: -0.01em; color: var(--fl-text-highlight);
}
.fl-phone-title:focus { outline: none; }
.fl-phone-title:empty::before { content: attr(data-placeholder); color: var(--fl-text-faint); }
.fl-phone-wrong {
  margin: -6px 22px 10px; font-size: 13.5px; line-height: 1.4; color: var(--fl-text-secondary);
  animation: fl-phone-in var(--fl-dur-fast) ease-out;
}
@keyframes fl-phone-in { from { opacity: 0; } }
.fl-phone-note { min-height: 100vh; }
.fl-phone-note .cm-editor { font-size: 16px; line-height: 1.6; }
.fl-phone-note.mono .cm-content { font-family: var(--fl-font-mono); font-size: 14px; }
/* CodeMirror's lines have no side padding, so the text starts at the title's 22 px. */
/* Only the note's own: a table's cell being edited is an editor inside it (NOTE-10). */
.fl-phone-note > .cm-editor > .cm-scroller > .cm-content { padding: 0 22px 40vh 22px; }
.fl-phone-note .cm-line { padding: 0; }
.fl-phone-note .cm-fl-h1, .fl-phone-note .cm-fl-h2, .fl-phone-note .cm-fl-h3 { color: var(--fl-text-highlight); }
.fl-phone-note .cm-fl-h2 { padding-bottom: 4px; font-size: 19px; }
/* A note that starts with a heading: a little room under its name. */
.fl-phone-note .cm-line.cm-fl-h1:first-child, .fl-phone-note .cm-line.cm-fl-h2:first-child { padding-top: 8px; }
/* 12 px to the text, a space among them. */
.fl-phone-note .cm-fl-bullet { margin: 0 8px 0 0; }
.fl-phone-note .cm-fl-task-box { margin-right: 8px; }
.fl-phone-note .cm-fl-inline-code { padding: 1px 5px; font-size: 14px; }
.fl-phone-note .cm-fl-link { color: var(--fl-text-highlight); text-decoration-color: var(--fl-checkbox-border); }
/* A link pattern's short form (NOTE-07) as any link here, as in a task's notes. */
.fl-phone-note .cm-fl-auto-link {
  padding: 0; border-radius: 0; background: none; box-shadow: none; font: inherit;
  color: var(--fl-text-highlight); text-decoration: underline;
  text-decoration-color: var(--fl-checkbox-border); text-underline-offset: 3px;
}
.fl-phone-note .cm-fl-done { color: var(--fl-text-faint); text-decoration-color: var(--fl-checkbox-border); }
.fl-phone-note .cm-editor.cm-focused { outline: none; }
/* MOB-15: find's bar is a native one; the matches and a found line's light as on the desktop. */
.fl-phone-note .cm-panels { display: none; }
.fl-phone-note .cm-searchMatch { border-radius: 3px; outline: 0; background: color-mix(in srgb, var(--fl-accent) 22%, transparent); }
.fl-phone-note .cm-searchMatch.cm-searchMatch-selected { background: color-mix(in srgb, var(--fl-text-primary) 38%, transparent); }
.fl-phone-note .fl-match-flash { border-radius: 3px; background: color-mix(in srgb, var(--fl-text-primary) var(--fl-match-flash), transparent); }
.fl-phone-note .fl-match-flash-a { animation: fl-match-flash-a 1600ms ease-out forwards; }
.fl-phone-note .fl-match-flash-b { animation: fl-match-flash-b 1600ms ease-out forwards; }
/* The checklist's checkbox (the desktop's .check, app.css), a little larger for a finger. */
.fl-phone-note .check {
  width: 20px; height: 20px; box-sizing: border-box; display: inline-flex;
  align-items: center; justify-content: center; vertical-align: -4px;
  border-radius: 6px; border: 1.5px solid var(--fl-checkbox-border);
  color: var(--fl-strong-fg);
  transition: background-color var(--fl-dur-fast), border-color var(--fl-dur-fast);
}
.fl-phone-note .check.on { background: var(--fl-accent); border-color: var(--fl-accent); }
.fl-phone-note .check svg { width: 12px; height: 12px; }
/* SYNC-01: two devices changed the same lines: the other version, and what to keep (app.css). */
.fl-phone-note .cm-fl-conflict {
  margin: 6px 0; padding: 12px 14px; border-radius: var(--fl-radius-tile); line-height: 1.5;
  background: var(--fl-ground-well); box-shadow: inset 0 0 0 1px var(--fl-edge-float);
}
.fl-phone-note .cm-fl-conflict-head { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--fl-text-muted); }
.fl-phone-note .cm-fl-conflict-text { margin: 8px 0 12px; white-space: pre-wrap; color: var(--fl-text-body); }
.fl-phone-note .cm-fl-conflict-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
.fl-phone-note .cm-fl-conflict-buttons button {
  min-height: 40px; padding: 0 14px; border-radius: 10px; font-size: 14px; color: var(--fl-text-primary);
  box-shadow: inset 0 0 0 1px var(--fl-edge-chip);
}
/* MOB-09: other files and videos as a chip; what this phone doesn't have, dashed. */
.fl-phone-media.file, .fl-phone-media.away {
  display: inline-block; margin: 4px 0; padding: 8px 12px; border-radius: var(--fl-radius-tile);
  background: var(--fl-ground-tile); box-shadow: inset 0 0 0 1px var(--fl-edge-chip);
  font-size: 14px; color: var(--fl-text-primary);
}
.fl-phone-media.away { background: none; color: var(--fl-text-muted); box-shadow: none; border: 1px dashed var(--fl-edge-chip); }
.fl-phone-media.away > .waiting { visibility: hidden; }
/* D-224 Q3: a picture that waits for Wi-Fi, with a button of its own (mockup 24, screen 5). */
.fl-phone-media.wifi { display: block; margin: 6px 0; }
.fl-phone-note .cm-fl-image:has(> .fl-phone-media.wifi) { display: block; }
.fl-phone-wait {
  position: relative; display: flex; align-items: center; gap: 12px; padding: 14px; overflow: hidden;
  border-radius: 14px; background: var(--fl-ground-card); box-shadow: inset 0 0 0 1px var(--fl-edge-card);
  user-select: none; -webkit-user-select: none; caret-color: transparent;
}
.fl-phone-wait svg { flex: 0 0 auto; width: 18px; height: 18px; fill: none; stroke: var(--fl-text-secondary); stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.fl-phone-wait .words { flex: 1; min-width: 0; }
.fl-phone-wait .title { font-size: 14.5px; line-height: 20px; font-weight: 500; color: var(--fl-text-body); }
.fl-phone-wait .what { margin-top: 2px; font-size: 12.5px; line-height: 17px; color: var(--fl-text-muted); overflow-wrap: anywhere; }
.fl-phone-wait button {
  flex: 0 0 auto; min-height: 40px; padding: 0 14px; border: 0; border-radius: 10px; font: inherit;
  font-size: 14px; font-weight: 600; background: var(--fl-strong-bg); color: var(--fl-strong-fg);
}
.fl-phone-wait button:active { opacity: 0.7; }
.fl-phone-wait .bar { position: absolute; left: 14px; right: 14px; bottom: 6px; height: 3px; border-radius: 2px; overflow: hidden; background: var(--fl-edge-chip); opacity: 0; }
.fl-phone-wait .bar > i { display: block; width: 3%; height: 100%; border-radius: 2px; background: var(--fl-text-primary); }
.fl-phone-wait.loading .bar { opacity: 1; }
.fl-phone-wait.loading button { display: none; }
@media (prefers-reduced-motion: no-preference) { .fl-phone-wait .bar { transition: opacity 160ms ease; } .fl-phone-wait .bar > i { transition: width 200ms ease; } }
@media (prefers-reduced-motion: no-preference) { .fl-phone-media.away > :not(.waiting), .fl-phone-media.found img { animation: fl-phone-in 160ms ease; } }
.fl-phone-media.video { position: relative; padding: 0; background: none; box-shadow: none; }
.fl-phone-media.video::after {
  content: ''; position: absolute; left: 50%; top: 50%; margin: -22px 0 0 -14px;
  border-left: 32px solid var(--fl-text-highlight); border-top: 22px solid transparent;
  border-bottom: 22px solid transparent; filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.7));
}
`;
