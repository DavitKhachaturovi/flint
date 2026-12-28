import { activeLinkPatterns, findShortForms, linkTitle } from '@flint/core/links';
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
      const href = url.replace(/[.,;:!?]+$/, '');
      spans.push({ text: linkTitle(href, activeLinkPatterns()), href });
      if (href.length < url.length) spans.push({ text: url.slice(href.length) });
    }
  }
  if (at < text.length) spans.push(...plain(text.slice(at)));
  return spans;
}

const FILE = /!\[[^\]\n]*\]\(<?([^)\n>]+?)>?\)/g;

export function noteBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let fence: { readonly mark: string; readonly lines: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence.mark) && line.trim() === mark) {
        blocks.push({ kind: 'code', text: fence.lines.join('\n') });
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
    const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(rest)?.[1];
    const item = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(rest);
    if (heading !== undefined) blocks.push({ kind: 'heading', spans: spansOf(heading) });
    else if (item)
      blocks.push({
        kind: 'item',
        depth: Math.floor((item[1] ?? '').replace(/\t/g, '  ').length / 2),
        mark: item[3] !== undefined ? { done: item[3] !== ' ' } : item[2] ? `${item[2]}.` : '•',
        spans: spansOf(item[4] ?? ''),
      });
    else if (rest.trim() !== '') blocks.push({ kind: 'text', spans: spansOf(rest.trim()) });
    for (const link of files)
      if (!/^[a-z][a-z0-9+.-]*:/i.test(link) || /^file:/i.test(link))
        blocks.push({ kind: 'file', link, name: fileName(link), type: fileType(link) });
      else blocks.push({ kind: 'text', spans: [{ text: linkTitle(link, []), href: link }] });
  }
  if (fence) blocks.push({ kind: 'code', text: fence.lines.join('\n') });
  return blocks;
}
