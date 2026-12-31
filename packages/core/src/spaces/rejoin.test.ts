import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { rejoinBase, rejoinState } from './rejoin.js';
import { readSpaceArchive, writeSpaceArchive } from './space-archive.js';
import type { ZipCodec } from './zip.js';

/** D-227: the base for a copy that is joined again, without what was only deleted in it. */

const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) =>
    new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(1, size) })),
};
const head = (id: string, mode: string): string => `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const SPACE = '{"flint":1,"id":"s-home1","name":"Home"}';
const rejoin = (
  base: Readonly<Record<string, string>>,
  here: Readonly<Record<string, string>>,
): Record<string, string> => {
  const bytes = writeSpaceArchive(
    { lists: new Map(Object.entries(base)), meta: new Map([['space.json', SPACE]]) },
    codec,
  );
  const next = rejoinBase(bytes, new Map(Object.entries(here)), codec);
  return Object.fromEntries(readSpaceArchive(next, codec).lists);
};
/** What is left of one text, by its lines after the frontmatter. */
const left = (base: string, here: string, mode = 'note'): string[] =>
  (rejoin({ A: head('aaa1', mode) + base }, { A: head('aaa1', mode) + here })['A'] ?? '')
    .split('\n')
    .slice(5)
    .filter((line) => line !== '');

describe('the base of a space joined again', () => {
  it('stays as it is when nothing went', () => {
    const list = `${head('aaa1', 'tasks')}- [ ] Milk [id:: mi01]\n`;
    expect(rejoin({ A: list }, { A: list.replace('Milk', 'Oat milk') })).toEqual({ A: list });
  });

  it('lets a deleted paragraph go, and keeps one that was changed or moved', () => {
    expect(left('One\n\nTwo\n\nThree\n', 'One\n\nThree\n')).toEqual(['One', 'Three']);
    expect(left('One\n\nTwo\n\nThree\n', 'One\n\nTwo!\n\nThree\n')).toEqual([
      'One',
      'Two',
      'Three',
    ]);
    expect(left('One\n\nTwo\n\nThree\n', 'Three\n\nOne\n\nTwo\n')).toEqual(['One', 'Two', 'Three']);
    expect(left('One\n\nTwo\n', '')).toEqual([]);
  });

  it('lets a deleted task go at any depth, with its text, and keeps the others', () => {
    const base = [
      '- [ ] A [id:: a001]',
      '  about A',
      '  - [ ] B [id:: b001]',
      '    - [ ] C [id:: c001]',
      '- [ ] D [id:: d001]',
      '',
    ].join('\n');
    expect(left(base, '- [x] D [id:: d001]\n', 'tasks')).toEqual(['- [ ] D [id:: d001]']);
    const noC = base.replace('    - [ ] C [id:: c001]\n', '').replace('[ ] B', '[x] B');
    expect(left(base, noC, 'tasks').join('\n')).toBe(
      base.replace('    - [ ] C [id:: c001]\n', '').trimEnd(),
    );
  });

  it('knows a task in the list it is in now, when its own is gone', () => {
    const base = {
      A: `${head('aaa1', 'tasks')}- [ ] Milk [id:: mi01]\n- [ ] Eggs [id:: eg01]\n`,
      B: head('bbb1', 'tasks'),
    };
    expect(rejoin(base, { B: `${head('bbb1', 'tasks')}- [x] Milk [id:: mi01]\n` })).toEqual({
      B: `${head('bbb1', 'tasks')}- [ ] Milk [id:: mi01]\n`,
    });
  });

  it('forgets what a round that was cut off had sent, and keeps the rest of its state', () => {
    expect(rejoinState(null)).toBeNull();
    expect(
      JSON.parse(rejoinState('{"carried":{},"stage":{"base":"x"},"pending":1}') ?? ''),
    ).toEqual({ carried: {}, pending: 1 });
    expect(rejoinState('not json')).toBe('not json');
  });
});
