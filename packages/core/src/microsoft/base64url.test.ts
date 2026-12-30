import { describe, expect, it } from 'vitest';
import { fromBase64url, toBase64url } from './base64url.js';

describe('base64url (D-223)', () => {
  it('writes and reads as Node does', () => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'b!x-1 01ABC', 'საყიდლები 🙂 ~~??']) {
      const encoded = Buffer.from(text, 'utf8').toString('base64url');
      expect(toBase64url(text)).toBe(encoded);
      expect(fromBase64url(encoded)).toBe(text);
      expect(fromBase64url(Buffer.from(text, 'utf8').toString('base64'))).toBe(text);
    }
  });

  it('answers null for anything else', () => {
    for (const text of ['a', 'ab c', 'ab.c', 'abcde']) expect(fromBase64url(text)).toBeNull();
  });
});
