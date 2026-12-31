import type { Shared } from '@flint/core/space-sync';
import type { SpaceProvider } from '@flint/core/spaces';
import { COMPANY, join } from '../sync/words';
import { DRIVE_NAMES } from '../sync/service';
import { spaceProblem } from './join';

/** The addresses typed for an invite (SPACE-05, mockup 25). */

const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** The whole addresses in what was typed or pasted, and what is left of it. */
export function takeAddresses(
  typed: string,
  /** Done typing: the last one counts too. */
  all: boolean,
): { readonly found: readonly string[]; readonly rest: string } {
  const parts = typed.split(/[\s,;<>]+/);
  const last = all ? '' : (parts.pop() ?? '');
  const found = parts.filter((part) => ADDRESS.test(part)).map((part) => part.toLowerCase());
  const wrong = parts.filter((part) => part !== '' && !ADDRESS.test(part));
  // (A name before an address, as mail apps copy it, is no address left over.)
  return { found, rest: found.length > 0 || !all ? last : [...wrong, last].join(' ').trim() };
}

/** Whom it wasn't shared with, and why; null: with everyone. */
export function notShared(
  { noAccount, outside, left, error }: Shared,
  name: string,
  provider: SpaceProvider,
): string | null {
  const said = [
    ...(noAccount.length > 0
      ? [
          `${join(noAccount)} ${noAccount.length === 1 ? 'has' : 'have'} no ${COMPANY[provider]} account. Everyone in a ${DRIVE_NAMES[provider]} space needs one.`,
        ]
      : []),
    ...(outside.length > 0
      ? [
          `Microsoft didn’t share ${name} with ${join(outside)}: a space in a work or school OneDrive is for people in the same organisation.`,
        ]
      : []),
  ];
  if (left.length > 0)
    said.push(
      `Not shared with ${join(left)} yet. ${spaceProblem(error, provider)} Invite them again.`,
    );
  return said.length === 0 ? null : said.join(' ');
}
