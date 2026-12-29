import type { Token, TokenKind } from '@flint/core/shorthand';

/**
 * CAP-11, MOB-14: a picker's choice in the text being captured, as the shorthand typing would give:
 * what was there of its kind goes (it would stay as text, D-25), the new one ends the first line.
 * `null` only removes it.
 */
export function withToken(
  text: string,
  tokens: readonly Token[],
  kind: TokenKind,
  token: string | null,
): string {
  const [first = '', ...rest] = text.split('\n');
  let line = first;
  for (const { start, end } of tokens
    .filter((each) => each.kind === kind)
    .sort((a, b) => b.start - a.start)) {
    const after = line.slice(end);
    // One of the spaces around it goes with it.
    line = line.slice(0, start) + (/^\s/.test(after) ? after.slice(1) : after);
  }
  if (token !== null) line = line.trim() === '' ? `${token} ` : `${line.trimEnd()} ${token} `;
  return [line, ...rest].join('\n');
}
