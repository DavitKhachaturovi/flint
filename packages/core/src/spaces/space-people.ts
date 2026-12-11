/**
 * SPACE-02, D-190 Q12 (docs/04 §9): a space's `people.json`, each member's display name as the
 * provider reports it, by their account's address (what `items.json` names them by): `{ "flint":
 * 1, "people": { "<address>": { "name": "Sam", "owner": false, "at": "<ISO time>" } } }`. Each
 * device writes what the provider told it (at most hourly); copies merge per address, the later
 * `at` winning, so a device that can't ask the provider still shows names. Someone the provider
 * no longer lists stays, marked `"left": true` as of that ask (S3c, Proposed), so "Created by Sam"
 * still reads while the space's people are only its members. Names come from other people's
 * Flint and the provider: plain text only.
 */
import { isSafeLabel } from './untrusted-names.js';
import type { SpaceMember } from './store.js';

export interface SpacePerson {
  readonly name: string;
  /** Whose account holds the space's files. */
  readonly owner: boolean;
  /** When a device last heard it from the provider (ISO). */
  readonly at: string;
  /** No longer a member (the provider stopped listing them as of `at`). */
  readonly left?: boolean;
}

const LABEL_MAX = 320;
const clean = (value: unknown): string | null =>
  typeof value === 'string' && value.length <= LABEL_MAX && isSafeLabel(value) ? value : null;

export function readSpacePeople(
  source: string | undefined,
  /**
   * Another copy's upload time (ms): no time in it is later (a far-future time would win every
   * merge, the S3 review).
   */
  notAfter?: number,
): Map<string, SpacePerson> {
  const out = new Map<string, SpacePerson>();
  let data: unknown;
  try {
    data = source === undefined ? null : JSON.parse(source);
  } catch {
    return out;
  }
  const people =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['people'] : null;
  if (typeof people !== 'object' || people === null || Array.isArray(people)) return out;
  for (const [address, value] of Object.entries(people as Record<string, unknown>)) {
    if (clean(address) === null || !address.includes('@')) continue;
    if (typeof value !== 'object' || value === null) continue;
    const { name, owner, at, left } = value as Record<string, unknown>;
    const shown = clean(name) ?? address;
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) continue;
    out.set(address.toLowerCase(), {
      name: shown,
      owner: owner === true,
      at:
        notAfter !== undefined && Date.parse(at) > notAfter ? new Date(notAfter).toISOString() : at,
      ...(left === true && { left: true }),
    });
  }
  return out;
}

export function writeSpacePeople(people: ReadonlyMap<string, SpacePerson>): string {
  const out: Record<string, SpacePerson> = {};
  for (const address of [...people.keys()].sort()) {
    const person = people.get(address);
    if (person)
      out[address] = {
        name: person.name,
        owner: person.owner,
        at: person.at,
        ...(person.left === true && { left: true }),
      };
  }
  return `${JSON.stringify({ flint: 1, people: out }, null, 2)}\n`;
}

/** Two copies as one: per address, the later `at` (the same either way round). */
export function mergeSpacePeople(
  a: ReadonlyMap<string, SpacePerson>,
  b: ReadonlyMap<string, SpacePerson>,
): Map<string, SpacePerson> {
  const out = new Map(a);
  for (const [address, person] of b) {
    const known = out.get(address);
    const later =
      !known ||
      Date.parse(person.at) > Date.parse(known.at) ||
      (person.at === known.at && person.name > known.name);
    if (later) out.set(address, person);
  }
  return out;
}

/** The space's members now (those who left kept only for their names). */
export function currentPeople(people: ReadonlyMap<string, SpacePerson>): Map<string, SpacePerson> {
  return new Map([...people].filter(([, person]) => person.left !== true));
}

/** The file with what the provider reports now, as of `now`; whoever it no longer lists, left. */
export function withMembers(
  source: string | undefined,
  members: readonly SpaceMember[],
  now: Date,
): string {
  const known = readSpacePeople(source);
  const heard = new Map<string, SpacePerson>();
  for (const member of members) {
    const address = member.address.toLowerCase();
    if (clean(address) === null || !address.includes('@')) continue;
    heard.set(address, {
      name: clean(member.name) ?? address,
      owner: member.owner,
      at: now.toISOString(),
    });
  }
  if (members.length > 0)
    for (const [address, person] of known)
      if (!heard.has(address) && person.left !== true)
        heard.set(address, { ...person, owner: false, at: now.toISOString(), left: true });
  return writeSpacePeople(mergeSpacePeople(known, heard));
}
