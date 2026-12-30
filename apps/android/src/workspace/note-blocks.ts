import {
  activeLinkPatterns,
  findShortForms,
  linkTitle,
  withoutEndPunctuation,
} from '@flint/core/links';
import { titlePlain } from '@flint/core/markdown';

/**
 * A task's or note's text for the native preview (TASK-05, MOB-06, MOB-09): what the editor shows
 * formatted, simplified. Only for looking: the text itself never goes through here.
 */
export interface Span {
  readonly text: string;
  readonly bold?: true;
  readonly code?: true;
  /** Opens this address. */
  readonly href?: string;
}

export type Block =
  | { readonly kind: 'heading' | 'text'; readonly spans: readonly Span[] }
  | {
      readonly kind: 'item';
      readonly depth: number;
      /** `•`, `1.`, or a checkbox. */
      readonly mark: string | { readonly done: boolean };
      readonly spans: readonly Span[];
    }
  | { readonly kind: 'code'; readonly text: string }
  /** A picture, video or other file; `away`: linked where it is on a PC (MEDIA-03). */
  | {
      readonly kind: 'file';
      readonly link: string;
      readonly name: string;
      readonly type: FileType;
    };

export type FileType = 'image' | 'video' | 'file' | 'away';

export const fileType = (link: string): FileType =>
  /^file:/i.test(link)
    ? 'away'
    : /\.(png|jpe?g|gif|webp|bmp)$/i.test(link)
      ? 'image'
      : /\.(mp4|m4v|webm|mov)$/i.test(link)
        ? 'video'
        : 'file';

/** A link's file name, as it reads. */
export function fileName(link: string): string {
  const last = link.split('/').at(-1) ?? link;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

const TOKENS =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+)/g;

/** Plain text with the user's short forms (`AB#12`) as links (NOTE-07). */
function plain(text: string): Span[] {
  const shown = titlePlain(text);
  const spans: Span[] = [];
  let at = 0;
  for (const link of findShortForms(shown, activeLinkPatterns())) {
    const start = shown.indexOf(link.text, at);
    if (start < 0) continue;
    if (start > at) spans.push({ text: shown.slice(at, start) });
    spans.push({ text: link.text, href: link.href });
    at = start + link.text.length;
  }
  if (at < shown.length) spans.push({ text: shown.slice(at) });
  // titlePlain trims: a space at an edge parts two spans.
  const first = spans[0];
  const last = spans.at(-1);
  if (first && /^\s/.test(text) && !/^\s/.test(first.text))
    spans[0] = { ...first, text: ` ${first.text}` };
  if (last && /\s$/.test(text) && !/\s$/.test(last.text))
    spans[spans.length - 1] = { ...(spans.at(-1) ?? last), text: `${spans.at(-1)?.text ?? ''} ` };
  return spans.length === 0 && text !== '' ? [{ text: ' ' }] : spans;
}

export function spansOf(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  for (const match of text.matchAll(TOKENS)) {
    if (match.index > at) spans.push(...plain(text.slice(at, match.index)));
    at = match.index + match[0].length;
    const [, , code, bold, under, label, target, url] = match;
    if (code !== undefined) spans.push({ text: code, code: true });
    else if (bold !== undefined || under !== undefined)
      spans.push({ text: titlePlain(bold ?? under ?? ''), bold: true });
    else if (label !== undefined && target !== undefined)
      spans.push({ text: titlePlain(label), href: target });
    else if (url !== undefined) {
      const href = withoutEndPunctuation(url);
      spans.push({ text: linkTitle(href, activeLinkPatterns()), href });
      if (href.length < url.length) spans.push({ text: url.slice(href.length) });
    }
  }
  if (at < text.length) spans.push(...plain(text.slice(at)));
  return spans;
}

const FILE = /!\[[^\]\n]*\]\(<?([^)\n>]+?)>?\)/g;

/** A block with what the editor also shows of it: the blank lines before it, a heading's level. */
export interface Part {
  readonly block: Block;
  readonly blank: number;
  readonly level: number;
}

export const noteBlocks = (text: string): Block[] => noteParts(text).map(({ block }) => block);

export function noteParts(text: string): Part[] {
  const parts: Part[] = [];
  let blank = 0;
  const add = (block: Block, level = 0): void => {
    parts.push({ block, blank, level });
    blank = 0;
  };
  let fence: { readonly mark: string; readonly lines: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence.mark) && line.trim() === mark) {
        add({ kind: 'code', text: fence.lines.join('\n') });
        fence = null;
      } else fence.lines.push(line);
      continue;
    }
    if (mark) {
      fence = { mark, lines: [] };
      continue;
    }
    const files = [...line.matchAll(FILE)].map((match) => match[1]?.trim() ?? '');
    const rest = files.length > 0 ? line.replace(FILE, '').trimEnd() : line;
    const [, marks, heading] = /^ {0,3}(#{1,6})\s+(.*)$/.exec(rest) ?? [];
    const item = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(rest);
    if (heading !== undefined) add({ kind: 'heading', spans: spansOf(heading) }, marks?.length);
    else if (item)
      add({
        kind: 'item',
        depth: Math.floor((item[1] ?? '').replace(/\t/g, '  ').length / 2),
        mark: item[3] !== undefined ? { done: item[3] !== ' ' } : item[2] ? `${item[2]}.` : '•',
        spans: spansOf(item[4] ?? ''),
      });
    else if (rest.trim() !== '') add({ kind: 'text', spans: spansOf(rest.trim()) });
    else if (files.length === 0) blank += 1;
    for (const link of files)
      if (!/^[a-z][a-z0-9+.-]*:/i.test(link) || /^file:/i.test(link))
        add({ kind: 'file', link, name: fileName(link), type: fileType(link) });
      else add({ kind: 'text', spans: [{ text: linkTitle(link, []), href: link }] });
  }
  if (fence) add({ kind: 'code', text: fence.lines.join('\n') });
  return parts;
}
