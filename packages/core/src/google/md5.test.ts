import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { md5 } from './md5.js';

const node = (content: Uint8Array): string => createHash('md5').update(content).digest('hex');

describe('md5 (Google’s name for a content, D-199)', () => {
  it('is Node’s for every length around the block edges, and for a large file', () => {
    let seed = 7;
    const bytes = Uint8Array.from(
      { length: 300_007 },
      () => (seed = (seed * 75 + 74) % 65537) & 255,
    );
    for (let length = 0; length <= 200; length++)
      expect(md5(bytes.subarray(0, length)), String(length)).toBe(node(bytes.subarray(0, length)));
    expect(md5(bytes)).toBe(node(bytes));
  });
});
