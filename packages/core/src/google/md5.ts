/**
 * MD5 (RFC 1321), as lower-case hex: how Google names a file's content. Never for security. For the
 * phone, which has none of its own; the desktop uses Node's.
 */
const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SINES = Int32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32),
);

export function md5(content: Uint8Array): string {
  const { length } = content;
  // Padded to whole blocks: a one bit, zeros, the length in bits (64 bits, low word first).
  const tail = new Uint8Array(length % 64 < 56 ? 64 : 128);
  tail.set(content.subarray(length - (length % 64)));
  tail[length % 64] = 0x80;
  const bits = [(length * 8) >>> 0, Math.floor(length / 2 ** 29)];
  for (let i = 0; i < 8; i++)
    tail[tail.length - 8 + i] = ((bits[i >> 2] ?? 0) >>> (8 * (i % 4))) & 255;

  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  const words = new Int32Array(16);
  const block = (from: Uint8Array, at: number): void => {
    for (let i = 0; i < 16; i++) {
      const o = at + i * 4;
      words[i] =
        (from[o] ?? 0) |
        ((from[o + 1] ?? 0) << 8) |
        ((from[o + 2] ?? 0) << 16) |
        ((from[o + 3] ?? 0) << 24);
    }
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      let f: number;
      let g: number;
      if (round === 0) [f, g] = [(b & c) | (~b & d), i];
      else if (round === 1) [f, g] = [(d & b) | (~d & c), (5 * i + 1) % 16];
      else if (round === 2) [f, g] = [b ^ c ^ d, (3 * i + 5) % 16];
      else [f, g] = [c ^ (b | ~d), (7 * i) % 16];
      const sum = (a + f + (SINES[i] ?? 0) + (words[g] ?? 0)) | 0;
      const shift = SHIFTS[round * 4 + (i % 4)] ?? 0;
      [a, d, c, b] = [d, c, b, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0];
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  };
  for (let at = 0; at + 64 <= length; at += 64) block(content, at);
  for (let at = 0; at < tail.length; at += 64) block(tail, at);
  return [a0, b0, c0, d0]
    .flatMap((word) => [0, 8, 16, 24].map((by) => (word >>> by) & 255))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
