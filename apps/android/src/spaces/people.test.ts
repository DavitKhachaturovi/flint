import { describe, expect, it } from 'vitest';
import { notShared, takeAddresses } from './people';

describe('the people to invite (SPACE-05)', () => {
  it('are taken as soon as an address is whole, the last one when typing is done', () => {
    expect(takeAddresses('sam@exam', false)).toEqual({ found: [], rest: 'sam@exam' });
    expect(takeAddresses('Sam@Example.com ', false)).toEqual({
      found: ['sam@example.com'],
      rest: '',
    });
    expect(takeAddresses('sam@example.com', false)).toEqual({ found: [], rest: 'sam@example.com' });
    expect(takeAddresses('sam@example.com', true).found).toEqual(['sam@example.com']);
  });

  it('come out of a pasted line with names', () => {
    expect(
      takeAddresses('Sam Example <sam@example.com>, nino@example.com; alex@example.com', true)
        .found,
    ).toEqual(['sam@example.com', 'nino@example.com', 'alex@example.com']);
  });

  it('are no addresses without a domain', () => {
    expect(takeAddresses('sam', true)).toEqual({ found: [], rest: 'sam' });
    expect(takeAddresses('sam@example', true).found).toEqual([]);
  });

  it('say whom it wasn’t shared with', () => {
    expect(
      notShared(
        { shared: ['a@b.example'], noAccount: [], outside: [], left: [] },
        'Home',
        'google',
      ),
    ).toBe(null);
    expect(
      notShared(
        { shared: [], noAccount: ['a@b.example'], outside: [], left: [] },
        'Home',
        'google',
      ),
    ).toContain('a@b.example has no Google account');
  });
});
