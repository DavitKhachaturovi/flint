import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { writeSpaceArchive, type ZipCodec } from '../spaces/index.js';
import { delivered } from './delivered.js';

const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) => new Uint8Array(inflateRawSync(data, { maxOutputLength: size })),
};
const base = (id: string): Uint8Array =>
  writeSpaceArchive(
    {
      lists: new Map([['Plans', `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n- [ ] Boat\n`]]),
      meta: new Map([['space.json', JSON.stringify({ flint: 1, id: 's-home1', name: 'Home' })]]),
    },
    codec,
  );
const ask = (content: Uint8Array | null, lastSync: number | null | undefined): Promise<boolean> =>
  delivered({ read: () => Promise.resolve(content) }, codec, 'plan', lastSync, 100);

describe('whether a space has a list at its provider (D-224 Q5)', () => {
  it('has it once a round that ended since then brought it there', async () => {
    expect(await ask(base('plan'), 100)).toBe(true);
    expect(await ask(base('other'), 100)).toBe(false);
  });

  it('hasn’t while the last round was before, or there was none since Flint started', async () => {
    expect(await ask(base('plan'), 99)).toBe(false);
    expect(await ask(base('plan'), null)).toBe(false);
    expect(await ask(base('plan'), undefined)).toBe(false);
  });

  it('hasn’t what can’t be read', async () => {
    expect(await ask(null, 100)).toBe(false);
    expect(await ask(new Uint8Array([1, 2, 3]), 100)).toBe(false);
  });
});
