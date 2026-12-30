/** Base64url without padding, for core, which has neither Node's Buffer nor the DOM's atob. */
import { trimEndOf } from '../format/trim-end.js';
import { decodeUtf8, encodeUtf8 } from '../sync/utf8.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function toBase64url(text: string): string {
  const bytes = encodeUtf8(text);
  let out = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const three = [0, 1, 2].map((each) => bytes[at + each] ?? 0);
    const bits = ((three[0] ?? 0) << 16) | ((three[1] ?? 0) << 8) | (three[2] ?? 0);
    const letters = Math.min(3, bytes.length - at) + 1;
    for (let each = 0; each < letters; each++) out += LETTERS[(bits >> (18 - each * 6)) & 63] ?? '';
  }
  return out;
}

/** The text; null when it isn't base64url (plain base64's `+`, `/` and `=` are taken too). */
export function fromBase64url(encoded: string): string | null {
  const plain = trimEndOf(encoded, (char) => char === '=')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  if (plain.length % 4 === 1) return null;
  const bytes: number[] = [];
  let bits = 0;
  let held = 0;
  for (const letter of plain) {
    const value = LETTERS.indexOf(letter);
    if (value < 0) return null;
    bits = (bits << 6) | value;
    held += 6;
    if (held < 8) continue;
    held -= 8;
    bytes.push((bits >> held) & 255);
    bits &= (1 << held) - 1;
  }
  return decodeUtf8(Uint8Array.from(bytes));
}
