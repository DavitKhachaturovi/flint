import MarkdownIt from 'markdown-it';
import { parseUrl } from '../links/url.js';
import { flintMarkdown } from './markdown-extras.js';

/**
 * Inline markdown in task titles (LIST-02, D-52): bold, italic, strikethrough, inline code, links
 * and bare URLs. Raw HTML is never rendered (it shows as text), and links pass markdown-it's
 * check, which refuses `javascript:`, `vbscript:`, `file:` and `data:` URLs. Titles are stored with
 * Flint's escapes (`\[` before a field opener, docs/04 §3); markdown reads them back as `[`.
 */
const md = new MarkdownIt('zero', { html: false, linkify: true })
  .enable(['text', 'escape', 'backticks', 'emphasis', 'strikethrough', 'link', 'autolink'])
  .enable(['entity', 'linkify', 'text_join'])
  .use(flintMarkdown);

/** The title as HTML for a row (safe to set as innerHTML: markdown-it escapes everything else). */
export function titleHtml(title: string): string {
  return md.renderInline(title);
}

/** The title as plain text, for places that can't show markdown (notifications). */
export function titlePlain(title: string): string {
  let text = '';
  for (const token of md.parseInline(title, {})[0]?.children ?? []) {
    if (token.type === 'text' || token.type === 'code_inline') text += token.content;
    else if (token.type === 'softbreak' || token.type === 'hardbreak') text += ' ';
  }
  return text;
}

export interface TitleLink {
  /** As the title shows it: its words, or the short form of an address (TASK-10). */
  readonly label: string;
  readonly href: string;
}

/** The links in a title that Flint opens, in order, each address once (MOB-14). */
export function titleLinks(title: string): TitleLink[] {
  const links: TitleLink[] = [];
  let open: { href: string; label: string } | null = null;
  for (const token of md.parseInline(title, {})[0]?.children ?? []) {
    if (token.type === 'link_open') open = { href: String(token.attrGet('href') ?? ''), label: '' };
    else if (token.type === 'link_close') {
      const link = open;
      open = null;
      if (link && isOpenableLink(link.href) && !links.some(({ href }) => href === link.href))
        links.push({ href: link.href, label: link.label.trim() || link.href });
    } else if (open && (token.type === 'text' || token.type === 'code_inline'))
      open.label += token.content;
  }
  return links;
}

/**
 * D-71: where a point in the shown title lands in its raw markdown, for the caret when a click
 * starts editing. The raw text is walked along with the shown text, skipping what isn't shown:
 * markup such as `**`, `[`, `](url)` and escapes.
 */
export function rawOffset(raw: string, shown: string, offset: number): number {
  let at = 0;
  for (let index = 0; index < Math.min(offset, shown.length); index++) {
    while (at < raw.length && raw[at] !== shown[index]) at++;
    if (at < raw.length) at++;
  }
  return at;
}

/** Links Flint opens in the browser; anything else stays unopened. */
export function isOpenableLink(href: string): boolean {
  try {
    const url = parseUrl(href);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}
