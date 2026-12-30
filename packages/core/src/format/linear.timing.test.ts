import { describe, it } from 'vitest';
import { expectLinear } from '../../test/scaling.js';
import { outline } from '../agents/text.js';
import {
  compileLinkPatterns,
  findShortForms,
  hasPresetLink,
  knownLinks,
} from '../links/link-patterns.js';
import { fromBase64url } from '../microsoft/base64url.js';
import { findConflicts } from '../sync/conflict.js';
import { attachmentNames, linkedTargets } from '../sync/engine.js';

/** The shapes on which these took time quadratic in the length of one line (D-30, 31 Dec 2026). */
const N = 20_000;
const START = '> [!conflict] Also changed ';
const conflicts = (line: string): unknown => findConflicts([line]);
const SHORT = compileLinkPatterns([{ short: 'AB#{id}', url: 'https://a.example/{id}' }]);
const numbered = (size: number, start: string): string =>
  Array.from({ length: size / 10 }, (_, index) => `${start}${index}`).join(' ');
const CASES: [string, (size: number) => string, (text: string) => unknown][] = [
  ['base64 padding', (n) => `${'='.repeat(n)}a`, fromBase64url],
  ['a link before a run of "!"', (n) => `https://a.example/${'!'.repeat(n)}a`, hasPresetLink],
  ['a typed link before a run of "!"', (n) => `https://a.example/${'!'.repeat(n)}a`, knownLinks],
  ['many short forms', (n) => numbered(n, 'AB#'), (text) => findShortForms(text, SHORT)],
  ['many links', (n) => numbered(n, 'https://github.com/acme/web/pull/'), knownLinks],
  ['a heading with a run of tabs', (n) => `# a${'\t'.repeat(n)}a`, outline],
  ['a heading of tabs, then U+2028', (n) => `#${'\t'.repeat(n)}\u2028`, outline],
  ['attachment links with no end', (n) => '](attachments/!'.repeat(n / 10), attachmentNames],
  ['file links with no end', (n) => '](file:///'.repeat(n / 10), linkedTargets],
  ['a conflict of tabs', (n) => `${START}on a, 1 Jan 1:00${'\t'.repeat(n)}a`, conflicts],
  ['a conflict of "a on a"', (n) => `${START}by ${'a on a'.repeat(n / 5)}`, conflicts],
  ['a conflict of times', (n) => `${START}on a${', 1 Jan 1:00 ('.repeat(n / 10)}`, conflicts],
];

describe('reading a long line takes time in proportion to its length', () => {
  for (const [name, make, run] of CASES)
    it(name, () => {
      expectLinear(make, (text) => void run(text), N);
    });
});
