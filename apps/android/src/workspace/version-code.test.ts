import { describe, expect, it } from 'vitest';
import { versionCode } from './version-code';

describe('Android’s number for a version (D-165)', () => {
  it('grows with every version', () => {
    const versions = ['0.1.0', '1.0.0', '1.0.1', '1.1.0', '1.10.3', '2.0.0', '10.0.0'];
    const codes = versions.map(versionCode);
    expect(codes).toEqual([100, 10_000, 10_001, 10_100, 11_003, 20_000, 100_000]);
  });

  it('refuses what it can’t count', () => {
    for (const version of ['1.0', '1.100.0', '1.0.0-beta.1', ''])
      expect(() => versionCode(version)).toThrow();
  });
});
