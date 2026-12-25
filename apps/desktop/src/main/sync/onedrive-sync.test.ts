/**
 * SYNC-01 (D-197): whole syncs of a few PCs through the OneDrive client, against the scripted
 * Microsoft Graph: cut off at any step, writes landing on each other (R-S4), files renamed by hand,
 * lists deleted on one PC and edited on another. `FLINT_FUZZ_RUNS` and `FLINT_FUZZ_SEED` as in core.
 */
import type { FakeDrive } from '@flint/core/sync';
import { describe, expect, it } from 'vitest';
import { CutPc } from '../../../../../packages/core/test/cut-off-pcs.js';
import { Graph } from './graph.fake.js';
import { oneDriveFiles } from './onedrive-files.js';

const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 60);
const SEED = Number(process.env['FLINT_FUZZ_SEED'] ?? 1);

/** mulberry32: small and the same everywhere. */
function numbers(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** The Graph as the PCs' drive: each with a client of its own. */
const driveOf = (graph: Graph): FakeDrive =>
  ({
    as: () => oneDriveFiles(graph.drive('alex@example.com')),
    isTrashed: (id: string) => graph.items.get(id)?.gone === true,
    get clock() {
      return graph.clock;
    },
  }) as unknown as FakeDrive;

const note = (id: string, body: string): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${body}`;
const START = 'first\n\nmiddle\n\nlast\n';

async function pcs(names: readonly string[]) {
  const graph = new Graph();
  graph.narrow = true;
  const all = names.map((name) => new CutPc(name, driveOf(graph)));
  for (const id of ['n1', 'n2'])
    all[0]?.lists.set(id, { name: `List ${id}`, text: note(id, START) });
  for (const pc of all) await pc.sync();
  return { graph, all };
}

async function settle(all: readonly CutPc[]): Promise<void> {
  for (let round = 0; round < 6; round++) for (const pc of all) await pc.sync();
}

describe('syncs through OneDrive', () => {
  it('two PCs: made, edited on both, renamed, deleted', async () => {
    const { graph, all } = await pcs(['DESKTOP', 'LAPTOP']);
    const [a, b] = all as [CutPc, CutPc];
    expect(b.text('n1')).toBe(note('n1', START));
    a.edit('n1', (text) => text.replace('first', 'first\nfrom A'));
    b.edit('n1', (text) => text.replace('last', 'last\nfrom B'));
    await settle(all);
    for (const pc of all)
      expect(pc.text('n1')).toBe(note('n1', 'first\nfrom A\n\nmiddle\n\nlast\nfrom B\n'));
    const list = a.lists.get('n2');
    if (list) list.name = 'Plans';
    await settle(all);
    expect(b.lists.get('n2')?.name).toBe('Plans');
    a.leave('n2', 'deleted');
    await settle(all);
    expect(b.lists.has('n2')).toBe(false);
    expect(graph.named('Plans.md')).toBeUndefined();
  });

  it('deleted there after a change not seen here, edited here: both are back, wherever it is cut off', async () => {
    for (let at = 1; at <= 40; at++)
      for (const how of ['offline', 'closed'] as const) {
        const { graph, all } = await pcs(['DESKTOP', 'LAPTOP']);
        const [a, b] = all as [CutPc, CutPc];
        a.edit('n1', (text) => text.replace('first', 'first\nfrom A'));
        await a.sync();
        a.leave('n1', 'deleted');
        await a.sync();
        b.edit('n1', (text) => text.replace('last', 'last\nfrom B'));
        await b.sync({ how, at, after: at % 2 === 0 }).catch(() => undefined);
        b.restart();
        await settle(all);
        for (const pc of all)
          expect(pc.text('n1'), `${how} at ${at}`).toBe(
            note('n1', 'first\nfrom A\n\nmiddle\n\nlast\nfrom B\n'),
          );
        const files = [...graph.items.values()].filter(
          (each) => each.description === 'Flint list: n1',
        );
        expect(files.filter((each) => !each.gone)).toHaveLength(1);
      }
  }, 60_000);

  it('nothing changed: nothing is written, and nothing but the lists is read', async () => {
    const { graph, all } = await pcs(['DESKTOP', 'LAPTOP']);
    await settle(all);
    const before = graph.calls.length;
    for (const pc of all) await pc.sync();
    const calls = graph.calls.slice(before);
    expect(calls.filter((call) => !call.startsWith('GET'))).toEqual([]);
    expect(calls.filter((call) => call.endsWith('/content'))).toEqual([]);
  });

  it(`any order, cut off anywhere, writes on writes: every word typed is on every PC (${RUNS} runs)`, async () => {
    let gaps = 0;
    let deletes = 0;
    for (let run = 0; run < RUNS; run++) {
      const below = numbers(SEED * 100_003 + run);
      const { graph, all } = await pcs(below(3) === 0 ? ['A', 'B', 'C'] : ['A', 'B']);
      const typed: { id: string; word: string }[] = [];
      let words = 0;
      const pick = (): CutPc => all[below(all.length)] as CutPc;
      for (let step = 0; step < 14; step++) {
        const pc = pick();
        const id = below(2) === 0 ? 'n1' : 'n2';
        const what = below(10);
        if (what < 5 && pc.lists.has(id)) {
          const word = `w${String(++words)}x`;
          const at = ['first', 'middle', 'last'][below(3)] ?? 'last';
          pc.edit(id, (text) => text.replace(`${at}\n`, `${at}\n${word}\n`));
          if (pc.text(id).includes(word)) typed.push({ id, word });
        } else if (what === 5) {
          const file = graph.items.get(
            [...graph.items.values()].find((each) => each.description === `Flint list: ${id}`)
              ?.id ?? '',
          );
          if (file && !file.gone) graph.rename(file, `By hand ${step}.md`);
        } else if (
          what === 6 &&
          deletes % 3 === 0 &&
          typed.every((each) => each.id !== id) &&
          pc.lists.has(id)
        ) {
          deletes++;
          pc.leave(id, 'deleted');
          await pc.sync();
        } else {
          const other = pick();
          if (below(3) === 0 && other !== pc) {
            // Another PC's whole sync between this one's check and its landing: both accepted.
            graph.gap = () => {
              gaps++;
              const item = [...graph.items.values()].find(
                (each) => each.description === `Flint list: ${id}` && !each.gone,
              );
              const last = item?.versions.at(-1);
              if (!item || !last) return;
              const word = `w${String(++words)}x`;
              const text = new TextDecoder().decode(last.content);
              const next = text.replace('last\n', `last\n${word}\n`);
              if (!next.includes(word)) return;
              graph.push(item, new TextEncoder().encode(next));
              typed.push({ id, word });
            };
          }
          const cut = below(3);
          await pc
            .sync(
              cut === 0
                ? {
                    how: below(2) === 0 ? 'offline' : 'closed',
                    at: 1 + below(25),
                    after: below(2) === 0,
                  }
                : null,
            )
            .catch(() => undefined);
          graph.gap = null;
          pc.restart();
        }
      }
      await settle(all);
      const texts = all.map((pc) => [pc.text('n1'), pc.text('n2')]);
      for (const other of texts) expect(other, `run ${run}`).toEqual(texts[0]);
      for (const { id, word } of typed) {
        const lines = (all[0]?.text(id) ?? '').split('\n').filter((line) => line.includes(word));
        expect(lines.length, `run ${run}: ${word} in ${id}`).toBeGreaterThan(0);
        // Never doubled; only a conflict callout may say again what an earlier one has (two PCs at
        // one spot more than once in a moment: how notes merge, with any Drive).
        const plain = lines.filter((line) => !line.startsWith('>'));
        expect(plain.length, `run ${run}: ${word} in ${id}`).toBeLessThan(2);
        if (!(all[0]?.text(id) ?? '').includes('[!conflict]')) expect(lines).toHaveLength(1);
      }
    }
    expect(gaps).toBeGreaterThan(0);
  }, 150_000);
});
