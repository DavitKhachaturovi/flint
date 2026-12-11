import { describe, expect, it } from 'vitest';
import {
  mergeSpacePeople,
  readSpacePeople,
  withMembers,
  currentPeople,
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

  it('someone the provider no longer lists is marked left (S3c): their name stays, they are no member; back when shared again', () => {
    const you = { name: 'You', address: 'you@example.com', owner: true };
    const sam = { name: 'Sam', address: 'sam@example.com', owner: false };
    const both = withMembers(undefined, [you, sam], new Date('2026-03-10T09:00:00Z'));
    const removed = withMembers(both, [you], new Date('2026-03-11T09:00:00Z'));
    const people = readSpacePeople(removed);
    expect(people.get('sam@example.com')).toMatchObject({ name: 'Sam', left: true });
    expect([...currentPeople(people).keys()]).toEqual(['you@example.com']);
    // A copy that still lists Sam from before loses to the later ask, either way round.
    const merged = mergeSpacePeople(readSpacePeople(both), people);
    expect(merged.get('sam@example.com')?.left).toBe(true);
    expect(mergeSpacePeople(people, readSpacePeople(both)).get('sam@example.com')?.left).toBe(true);
    // Shared with again: a member again.
    const back = readSpacePeople(
      withMembers(removed, [you, sam], new Date('2026-03-12T09:00:00Z')),
    );
    expect(back.get('sam@example.com')?.left).toBeUndefined();
    expect(currentPeople(back).size).toBe(2);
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

  it('another copy’s times are no later than its upload: a far-future "left" can’t win every merge (the S3 review)', () => {
    const forged = JSON.stringify({
      flint: 1,
      people: {
        'sam@example.com': { name: 'Sam', owner: false, at: '2099-01-01T00:00:00Z', left: true },
      },
    });
    const uploaded = Date.parse('2026-03-10T09:00:00Z');
    expect(readSpacePeople(forged, uploaded).get('sam@example.com')?.at).toBe(
      '2026-03-10T09:00:00.000Z',
    );
    // The next ask of the provider, later, puts Sam back.
    const asked = withMembers(
      writeSpacePeople(readSpacePeople(forged, uploaded)),
      [{ name: 'Sam', address: 'sam@example.com', owner: false }],
      new Date('2026-03-10T10:00:00Z'),
    );
    expect(readSpacePeople(asked).get('sam@example.com')?.left).toBeUndefined();
  });
});
