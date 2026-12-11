import { describe, expect, it } from 'vitest';
import { agentSpacesOf } from './spaces.js';

describe('the spaces as agents see them (D-190 Q12, Q26; the S3 review)', () => {
  const spaces = [
    { id: 'personal', name: 'Personal' },
    { id: 's-home1', name: 'Home' },
    { id: 's-trip1', name: 'Trip crew' },
    { id: 's-new01', name: 'New' },
  ];
  it('a space not read yet is read-only; one only you are in follows Personal; a shared one only reads; a choice wins', () => {
    const view = agentSpacesOf({
      spaces,
      choices: {},
      known: new Set(['s-home1', 's-trip1']),
      shared: new Set(['s-trip1']),
    });
    expect(view.has('personal')).toBe(false);
    expect(view.get('s-home1')).toEqual({ name: 'Home', shared: false, writable: true });
    expect(view.get('s-trip1')).toEqual({ name: 'Trip crew', shared: true, writable: false });
    expect(view.get('s-new01')?.writable).toBe(false);
    const chosen = agentSpacesOf({
      spaces,
      choices: { 's-trip1': true, 's-home1': false },
      known: new Set(['s-home1', 's-trip1']),
      shared: new Set(['s-trip1']),
    });
    expect(chosen.get('s-trip1')?.writable).toBe(true);
    expect(chosen.get('s-home1')?.writable).toBe(false);
  });
  it('before anything is read, nothing is writable (agents can start before the spaces are known)', () => {
    const view = agentSpacesOf({ spaces, choices: {}, known: new Set(), shared: new Set() });
    expect([...view.values()].every((space) => !space.writable)).toBe(true);
  });
});
