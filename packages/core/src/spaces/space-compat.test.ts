import { describe, expect, it } from 'vitest';
import {
  SPACE_SYNC_VERSION,
  SpaceVersionError,
  checkSpaceVersion,
  mergeSpaceCompat,
  readSpaceCompat,
  withSpaceDevice,
  writeSpaceCompat,
} from './space-compat.js';

/** SYNC-02 (D-166) for spaces: the sync version and the devices in a space's `compat.json`. */
const at = (iso: string): Date => new Date(iso);

describe('a space’s compat.json (SYNC-02)', () => {
  it('each device enters itself; keys this version doesn’t know survive', () => {
    const start = JSON.stringify({ flint: 1, sync: 1, devices: {}, later: { kept: true } });
    const text = withSpaceDevice(
      start,
      { device: 'ALEX-PC', app: 'Flint', version: '1.8.0' },
      at('2026-03-10T09:00:00.000Z'),
    );
    const compat = readSpaceCompat(text);
    expect(compat.devices.get('ALEX-PC')).toMatchObject({
      app: 'Flint',
      version: '1.8.0',
      sync: SPACE_SYNC_VERSION,
      seen: '2026-03-10T09:00:00.000Z',
    });
    expect(JSON.parse(text)).toMatchObject({ later: { kept: true } });
  });

  it('merged per device (the later seen), the same either way round', () => {
    const a = readSpaceCompat(
      withSpaceDevice(
        undefined,
        { device: 'ALEX-PC', app: 'Flint', version: '1.8.0' },
        at('2026-03-10T09:00:00Z'),
      ),
    );
    const b = readSpaceCompat(
      withSpaceDevice(
        withSpaceDevice(
          undefined,
          { device: 'SAM-PC', app: 'Flint', version: '1.8.1' },
          at('2026-03-10T09:05:00Z'),
        ),
        { device: 'ALEX-PC', app: 'Flint', version: '1.7.0' },
        at('2026-03-01T09:00:00Z'),
      ),
    );
    const one = writeSpaceCompat(mergeSpaceCompat(a, b));
    expect(one).toBe(writeSpaceCompat(mergeSpaceCompat(b, a)));
    const merged = readSpaceCompat(one);
    expect([...merged.devices.keys()].sort()).toEqual(['ALEX-PC', 'SAM-PC']);
    expect(merged.devices.get('ALEX-PC')?.version).toBe('1.8.0');
  });

  it('a space a newer Flint raised is refused, naming who raised it', () => {
    const newer = JSON.stringify({
      flint: 1,
      sync: SPACE_SYNC_VERSION + 1,
      raisedBy: { device: 'NINO-PC', app: 'Flint', version: '2.0.0' },
      devices: {},
    });
    expect(() => checkSpaceVersion(newer)).toThrow(SpaceVersionError);
    try {
      checkSpaceVersion(newer);
    } catch (error) {
      expect((error as SpaceVersionError).raisedBy).toEqual({
        device: 'NINO-PC',
        app: 'Flint',
        version: '2.0.0',
      });
    }
    expect(() => checkSpaceVersion(undefined)).not.toThrow();
    expect(() => checkSpaceVersion('not json')).not.toThrow();
  });
});
