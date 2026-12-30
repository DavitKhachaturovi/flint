/**
 * The text without the characters at its end that `strip` accepts: `text.replace(/[…]+$/, '')` for
 * a character class `[…]`, which starts over at every such character inside the text and so takes
 * time quadratic in a long run of them (D-143). This reads the end once.
 */
export function trimEndOf(text: string, strip: (char: string) => boolean): string {
  let end = text.length;
  while (end > 0 && strip(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}
