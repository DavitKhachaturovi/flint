import { describe, expect, it } from 'vitest';

import { pickedOf } from './picked';

describe('What was picked in the small window (SPACE-04, MOB-23)', () => {
  it('comes from the window as an ID, a name, both or neither', () => {
    expect(pickedOf()).toBeNull();
    expect(pickedOf('gro')).toBe('gro');
    expect(pickedOf('gro', 'Groceries')).toEqual({ id: 'gro', token: 'Groceries' });
    expect(pickedOf('', 'gro')).toEqual({ id: null, token: 'gro' });
  });
});
