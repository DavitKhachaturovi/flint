/**
 * What the native preview finds in one line (MOB-06), in time proportional to its length: a pasted
 * log or minified JSON is one long line, and a regular expression that looks for a closing mark
 * reads the rest of the line again from every opening one (D-30, D-143).
 */
export interface Token {
  readonly from: number;
  readonly to: number;
  readonly kind: 'code' | 'bold' | 'link' | 'url';
  /** The words inside the marks; the address for `url`. */
  readonly text: string;
  /** Where a `link` goes. */
  readonly href?: string;
}

/** A picture or file: `![name](link)`. */
export interface FileToken {
  readonly from: number;
  readonly to: number;
  readonly link: string;
}

/** `(?!\s)`: only the whole run of spaces, not every shorter one again when the rest doesn't fit. */
export const HEADING = /^ {0,3}(#{1,6})\s+(?!\s)(.*)$/;
export const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?!\s)(?:\[([ xX])\]\s+(?!\s))?(.*)$/;

/**
 * Where `what` (a global expression) is next, at or after a place that only moves forward; the
 * text's length when nowhere. Each part of the text is read once, however often it is asked.
 */
function nextOf(text: string, what: RegExp): (from: number) => number {
  let found = -1;
  return (from) => {
    if (found < from) {
      what.lastIndex = from;
      found = what.exec(text)?.index ?? text.length;
    }
    return found;
  };
}

interface Found {
  readonly to: number;
  readonly text: string;
}

/**
 * Inline code from a backtick on, `` (`+)(.+?)\1 ``: as many backticks as also close it on the same
 * line, the first place they do. Asked for places that only move forward.
 */
function codeSpans(text: string): (from: number) => Found | null {
  // The runs of backticks, with the longest one after each on its line; a line break is a run of 0.
  const runs = [...text.matchAll(/`+|[\n\r\u2028\u2029]/g)].map(({ 0: run, index }) => ({
    from: index,
    to: index + run.length,
    size: run.startsWith('`') ? run.length : 0,
    longestAfter: 0,
  }));
  for (let at = runs.length - 2; at >= 0; at--) {
    const run = runs[at];
    const after = runs[at + 1];
    if (run && after && run.size > 0) run.longestAfter = Math.max(after.size, after.longestAfter);
  }
  let at = 0;
  return (from) => {
    while ((runs[at]?.to ?? Infinity) <= from) at++;
    const run = runs[at];
    if (!run) return null;
    const left = run.to - from;
    // A long run closes itself around one of its own backticks.
    const within = Math.floor((left - 1) / 2);
    const size = Math.max(within, Math.min(left, run.longestAfter));
    if (size === 0) return null;
    let end = from + size + 1;
    if (size > within) {
      let close = at + 1;
      while ((runs[close]?.size ?? size) < size) close++;
      end = runs[close]?.from ?? text.length;
    }
    return { to: end + size, text: text.slice(from + size, end) };
  };
}

/** Code, bold, links and addresses in a text, in order, never overlapping. */
export function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  const lineEnd = nextOf(text, /[\n\r\u2028\u2029]/g);
  const labelEnd = nextOf(text, /[\]\n]/g);
  const targetEnd = nextOf(text, /[)\s]/g);
  const stars = nextOf(text, /\*\*/g);
  const lines = nextOf(text, /__/g);
  let code: ReturnType<typeof codeSpans> | null = null;

  const boldAt = (from: number, close: number): Token | null =>
    close < lineEnd(from)
      ? { from, to: close + 2, kind: 'bold', text: text.slice(from + 2, close) }
      : null;
  const linkAt = (from: number): Token | null => {
    if (text[from - 1] === '!') return null;
    const close = labelEnd(from + 1);
    if (close === from + 1 || !text.startsWith('](', close)) return null;
    const end = targetEnd(close + 2);
    if (end === close + 2 || text[end] !== ')') return null;
    return {
      from,
      to: end + 1,
      kind: 'link',
      text: text.slice(from + 1, close),
      href: text.slice(close + 2, end),
    };
  };
  const tokenAt = (from: number, start: string): Token | null => {
    if (start === '[') return linkAt(from);
    if (start === '**') return boldAt(from, stars(from + 3));
    if (start === '__') return boldAt(from, lines(from + 3));
    if (start !== '`') return { from, to: from + start.length, kind: 'url', text: start };
    code ??= codeSpans(text);
    const found = code(from);
    return found && { from, kind: 'code', ...found };
  };

  const starts = /`|\*\*|__|\[|https?:\/\/[^\s<>()]+/g;
  for (let start = starts.exec(text); start; start = starts.exec(text)) {
    const token = tokenAt(start.index, start[0]);
    if (token) tokens.push(token);
    starts.lastIndex = token ? token.to : start.index + 1;
  }
  return tokens;
}

/** The pictures and files in a line, `!\[[^\]\n]*\]\(<?([^)\n>]+?)>?\)`. */
export function filesOf(line: string): FileToken[] {
  const files: FileToken[] = [];
  const nameEnd = nextOf(line, /[\]\n]/g);
  const linkEnd = nextOf(line, /[)\n>]/g);
  const starts = /!\[/g;
  for (let start = starts.exec(line); start; start = starts.exec(line)) {
    const close = nameEnd(start.index + 2);
    if (!line.startsWith('](', close)) continue;
    const open = close + 2;
    const end = linkEnd(open);
    const last = line[end] === '>' ? end + 1 : end;
    if (end === open || line[last] !== ')') continue;
    // `<` belongs to the marks unless it is all there is.
    const from = line[open] === '<' && end > open + 1 ? open + 1 : open;
    files.push({ from: start.index, to: last + 1, link: line.slice(from, end) });
    starts.lastIndex = last + 1;
  }
  return files;
}

/** The line without its pictures and files. */
export function withoutFiles(line: string, files: readonly FileToken[]): string {
  let rest = '';
  let at = 0;
  for (const { from, to } of files) {
    rest += line.slice(at, from);
    at = to;
  }
  return rest + line.slice(at);
}
