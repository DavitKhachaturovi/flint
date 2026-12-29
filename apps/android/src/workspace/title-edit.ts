import {
  escapeInert,
  shiftRanges,
  type CaptureParse,
  type TextRange,
  type Token,
} from '@flint/core/shorthand';

/**
 * A task's title while it is edited, as on the PC (D-45, D-111): the title that was there stays
 * text, whatever `!`, `##` and `@` it has; only what is typed now is shorthand.
 */
export interface TitleEdit {
  /** The title as it was, as written in the file (LIST-02). */
  readonly from: string;
  readonly text: string;
  readonly inert: readonly TextRange[];
}

export const startEdit = (source: string): TitleEdit => ({
  from: source,
  text: source,
  inert: source === '' ? [] : [{ start: 0, end: source.length }],
});

/** `live`: Flint's own insertion (a chosen list), shorthand wherever it lands. */
export function typed(edit: TitleEdit, next: string, live = false): TitleEdit {
  // The title is one line.
  const text = next.replace(/\r?\n/g, ' ');
  return { ...edit, text, inert: shiftRanges(edit.inert, edit.text, text, live) };
}

/** What is saved: the shorthand in the old text escaped. */
export const toSave = (edit: TitleEdit): string => escapeInert(edit.text, edit.inert).text;

/** What it means so far, its tokens where they are in the text as shown. */
export function readEdit(
  edit: TitleEdit,
  parse: (text: string) => CaptureParse,
): { readonly parsed: CaptureParse; readonly tokens: readonly Token[] } {
  const { text, toOriginal } = escapeInert(edit.text, edit.inert);
  const parsed = parse(text);
  const tokens = parsed.tokens.map((token) => ({
    ...token,
    start: toOriginal(token.start),
    end: toOriginal(token.end),
  }));
  return { parsed, tokens };
}
