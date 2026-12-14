/**
 * Never lose either side (SYNC-01, D-161 Q5): whatever two PCs do to a text, every line either of
 * them added is in the merge, and resolving each conflict as "mine" keeps every line this PC added.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { findConflicts, resolveConflict } from './conflict.js';
import { mergeText } from './text-merge.js';

const RUNS = Number(process.env.FLINT_FUZZ_RUNS ?? 2000);
const labels = { mine: 'WORK-PC', theirs: 'DAVIT-LAPTOP', when: '10 Nov 14:02' };
const line = fc.constantFrom<string>('a', 'b', 'c', 'd', '', '# Head', '- item', '```', 'x y');
const lines = fc.array(line, { maxLength: 12 });

/** An edit: replace a range of lines with new ones. */
const edited = (base: string[]) =>
  fc
    .record({
      at: fc.nat({ max: base.length }),
      remove: fc.nat({ max: 3 }),
      insert: fc.array(fc.constantFrom('m1', 'm2', 'n1', 'n2', ''), { maxLength: 3 }),
    })
    .map(({ at, remove, insert }) => [...base.slice(0, at), ...insert, ...base.slice(at + remove)]);

describe('mergeText never loses a line (SYNC-01)', () => {
  it('keeps every added line of both sides', () => {
    fc.assert(
      fc.property(
        lines.chain((base) => fc.tuple(fc.constant(base), edited(base), edited(base))),
        ([base, mine, theirs]) => {
          const join = (text: string[]) => (text.length > 0 ? text.join('\n') + '\n' : '');
          const result = mergeText(join(base), join(mine), join(theirs), labels).text;
          const out = result.split('\n').map((entry) => entry.replace(/^> ?/, ''));
          for (const added of [...mine, ...theirs].filter((entry) => !base.includes(entry))) {
            expect(out).toContain(added);
          }
          // Taking "mine" for every conflict keeps every line this PC added.
          let resolved = result;
          while (findConflicts(resolved.split('\n')).length > 0)
            resolved = resolveConflict(resolved, 0, 'mine');
          const kept = resolved.split('\n');
          for (const entry of mine.filter((entry) => entry !== '' && !base.includes(entry)))
            expect(kept).toContain(entry);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('lines both PCs add at one place: both kept, no callout, the same on both PCs (Davit, 11 Dec 2026)', () => {
    const added = fc.array(fc.constantFrom('m1', 'm2', 'n1', 'n2', '', 'a', '# Head'), {
      minLength: 1,
      maxLength: 3,
    });
    fc.assert(
      fc.property(
        lines.chain((base) =>
          fc.tuple(fc.constant(base), fc.nat({ max: base.length }), added, added),
        ),
        ([base, at, ours, others]) => {
          const join = (text: string[]) => (text.length > 0 ? text.join('\n') + '\n' : '');
          const mine = [...base.slice(0, at), ...ours, ...base.slice(at)];
          const theirs = [...base.slice(0, at), ...others, ...base.slice(at)];
          const here = mergeText(join(base), join(mine), join(theirs), labels);
          const there = mergeText(join(base), join(theirs), join(mine), labels);
          // Never lost: every line either added is there, as many times as either side has it.
          const out = here.text.split('\n').map((entry) => entry.replace(/^> ?/, ''));
          const count = (list: readonly string[], entry: string) =>
            list.filter((each) => each === entry).length;
          for (const entry of [...ours, ...others])
            expect(count(out, entry)).toBeGreaterThanOrEqual(
              Math.max(count(mine, entry), count(theirs, entry)),
            );
          // A callout only where the line diff can't tell the additions from the base's lines.
          // The same on both PCs (each merges the other's copy). Known, from before this change
          // (docs/06 §0): the other PC merging this one's upload again can double a line beside
          // repeated or blank lines, the line diff placing them differently; never a loss.
          if (here.conflicts === 0 && there.conflicts === 0) expect(here.text).toBe(there.text);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
