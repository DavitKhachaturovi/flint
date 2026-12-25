import { randomUUID } from 'node:crypto';
import { BrowserWindow } from 'electron';
import { bodyHtml, mediaUrl } from '../shared/body-markdown.js';
import { APP_SCHEME } from './renderer-url.js';

/**
 * DATA-05, D-198: Export as PDF…: a note on paper: dark text on white, A4, its name as the title,
 * rendered with the markdown rules bodies use. A hidden window without scripts draws the page and
 * prints it to a file; nothing leaves the PC.
 */

const escape = (text: string): string =>
  text.replace(/[&<>"]/g, (each) => `&#${each.charCodeAt(0)};`);

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Paper, not a window: its own greys (tokens are the dark theme's). */
const STYLE = `
  * { box-sizing: border-box; }
  body { margin: 0; color: #1a1b1e; font: 11pt/1.55 'Segoe UI', system-ui, sans-serif; overflow-wrap: anywhere; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.3em 0 0.45em; break-after: avoid; }
  h1 { font-size: 19pt; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; } h4, h5, h6 { font-size: 11pt; }
  .title { margin: 0 0 0.7em; font-size: 23pt; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 0.75em; }
  ul, ol { padding-left: 1.6em; }
  li > p { margin: 0 0 0.25em; }
  li.todo { list-style: none; position: relative; }
  li.todo > .box { position: absolute; left: -1.45em; top: 0.28em; width: 0.95em; height: 0.95em; border: 1px solid #6b6f76; border-radius: 3px; }
  li.todo.done > .box::after { content: ''; position: absolute; left: 0.26em; top: 0.06em; width: 0.26em; height: 0.52em; border: solid #1a1b1e; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
  li.todo.done { color: #6b6f76; }
  a { color: inherit; text-underline-offset: 2px; }
  code { font: 0.88em Consolas, monospace; background: #f0f1f3; border-radius: 3px; padding: 0.1em 0.3em; }
  pre { background: #f5f6f7; border: 1px solid #dfe1e4; border-radius: 6px; padding: 9px 12px; white-space: pre-wrap; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid #c9ccd1; padding-left: 12px; margin-left: 0; color: #55585d; }
  mark { background: #e6e8eb; color: inherit; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #c9ccd1; padding: 4px 9px; text-align: left; vertical-align: top; }
  tr, img { break-inside: avoid; }
  img { display: block; max-width: 100%; max-height: 230mm; margin: 4px 0 8px; }
  hr { border: 0; border-top: 1px solid #c9ccd1; margin: 1.2em 0; }
`;

/** Flint's own task fields in a note (hidden or chips in the editor) stay out of the paper. */
const FIELD = /[ \t]?\[(?:id|priority|reminder|today|completion|muted)::[^\]\n]*\]/g;

/** The note as a whole page. */
export function notePage(name: string, text: string): string {
  const body = bodyHtml(text.replace(FIELD, ''))
    // A picture linked where it is shows; a video or another file is its name.
    .replace(
      /<span class="fl-media-slot" data-link="([^"]*)" data-alt="([^"]*)"[^>]*><\/span>/g,
      (_all, link: string, alt: string) => {
        const src = IMAGE.test(link) ? mediaUrl(link.replaceAll('&amp;', '&')) : null;
        const file = link.split(/[\\/]/).pop() ?? link;
        return src ? `<img src="${escape(src)}" alt="${alt}">` : `<em>${alt || file}</em>`;
      },
    )
    .replace(/<li>(\s*(?:<p>)?)\[([ xX])\] /g, (_all, start: string, mark: string) =>
      mark === ' '
        ? `<li class="todo"><span class="box"></span>${start}`
        : `<li class="todo done"><span class="box"></span>${start}`,
    );
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${APP_SCHEME}:; style-src 'unsafe-inline'">`,
    `<title>${escape(name)}</title><style>${STYLE}</style></head><body>`,
    `<h1 class="title">${escape(name)}</h1>${body}</body></html>`,
  ].join('');
}

/** A file name from the note's name (a quick note's may be a time, or its first line). */
export function pdfName(name: string): string {
  const safe = name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .slice(0, 100)
    .replace(/[. ]+$/, '');
  return `${safe === '' ? 'Note' : safe}.pdf`;
}

/** The pages being printed, by address: `app://pdf/<random>` serves them while they are. */
const pages = new Map<string, string>();
export const pdfPage = (url: string): string | null => pages.get(url) ?? null;

export async function printNote(name: string, text: string): Promise<Buffer> {
  const url = `${APP_SCHEME}://pdf/${randomUUID()}`;
  pages.set(url, notePage(name, text));
  const window = new BrowserWindow({
    show: false,
    width: 794,
    height: 1123,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      javascript: false,
    },
  });
  try {
    // Resolves once the page has loaded, its pictures too.
    await window.loadURL(url);
    return await window.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.75, bottom: 0.75, left: 0.8, right: 0.8 },
    });
  } finally {
    pages.delete(url);
    window.destroy();
  }
}
