import { describe, expect, it } from 'vitest';
import {
  mergeSpacePeople,
  readSpacePeople,
  withMembers,
  writeSpacePeople,
} from './space-people.js';

/** D-190 Q12: members' names for "Created by Sam", from the provider, merged per address. */
describe('a space’s people.json (D-190 Q12)', () => {
  it('what the provider reports goes in; copies merge per address, the later report winning', () => {
    const early = withMembers(
      undefined,
      [{ name: 'Sam', address: 'Sam@Example.com', owner: false }],
      new Date('2026-03-10T09:00:00Z'),
    );
    const later = withMembers(
      undefined,
      [
        { name: 'Sam Smith', address: 'sam@example.com', owner: false },
        { name: 'Alex', address: 'alex@example.com', owner: true },
      ],
      new Date('2026-03-10T10:00:00Z'),
    );
    const one = writeSpacePeople(mergeSpacePeople(readSpacePeople(early), readSpacePeople(later)));
    expect(one).toBe(
      writeSpacePeople(mergeSpacePeople(readSpacePeople(later), readSpacePeople(early))),
    );
    const people = readSpacePeople(one);
    expect(people.get('sam@example.com')?.name).toBe('Sam Smith');
    expect(people.get('alex@example.com')).toMatchObject({ name: 'Alex', owner: true });
  });

  it('a member who left keeps their name (for “Created by Sam”)', () => {
    const before = withMembers(
      undefined,
      [{ name: 'Sam', address: 'sam@example.com', owner: false }],
      new Date('2026-03-10T09:00:00Z'),
    );
    const after = withMembers(before, [], new Date('2026-03-11T09:00:00Z'));
    expect(readSpacePeople(after).get('sam@example.com')?.name).toBe('Sam');
  });

  it('another member’s file: names that aren’t plain text show the address; bad entries go', () => {
    const people = readSpacePeople(
      JSON.stringify({
        flint: 1,
        people: {
          'sam@example.com': { name: 'Sam‮gnp.exe', at: '2026-03-10T09:00:00Z' },
          'no-at-sign': { name: 'X', at: '2026-03-10T09:00:00Z' },
          'nino@example.com': { name: 'Nino', at: 'yesterday' },
        },
      }),
    );
    expect([...people.keys()]).toEqual(['sam@example.com']);
    expect(people.get('sam@example.com')?.name).toBe('sam@example.com');
  });
});
