/**
 * SPACE-02, SYNC-02 (D-166, docs/04 §7, §9): a space's `compat.json`, its sync version and the
 * devices that sync it: `{ "flint": 1, "sync": 1, "raisedBy": null | { "device", "app",
 * "version" }, "devices": { "<device>": { "app", "version", "sync", "seen": "<ISO time>" } } }`.
 * A space file at a higher sync version than this Flint handles is never merged or written: the
 * round stops before anything else (`SpaceVersionError`, "Update Flint to keep syncing"). Merged
 * per device (the later `seen`), the higher `sync` with whoever raised it; keys this version
 * doesn't know are kept, so a field added later never breaks an older Flint.
 */

/** The space sync version this Flint reads and writes. */
export const SPACE_SYNC_VERSION = 1;

export interface SpaceDeviceEntry {
  readonly app: string;
  readonly version: string;
  readonly sync: number;
  /** When it last synced the space (ISO). */
  readonly seen: string;
}

export interface SpaceCompat {
  readonly sync: number;
  readonly raisedBy: {
    readonly device: string;
    readonly app: string;
    readonly version: string;
  } | null;
  readonly devices: ReadonlyMap<string, SpaceDeviceEntry & Readonly<Record<string, unknown>>>;
  /** Keys this version doesn't know, kept as they were. */
  readonly extra: Readonly<Record<string, unknown>>;
}

/** This device, as it enters itself in `compat.json`. */
export interface SpaceDevice {
  readonly device: string;
  readonly app: string;
  readonly version: string;
  /** The member syncing on it (their account's address): who wrote a copy, for callouts. */
  readonly person?: string;
}

export class SpaceVersionError extends Error {
  readonly sync: number;
  readonly raisedBy: SpaceCompat['raisedBy'];

  constructor(compat: SpaceCompat) {
    super(`the space is at sync version ${compat.sync}; this Flint handles ${SPACE_SYNC_VERSION}`);
    this.name = 'SpaceVersionError';
    this.sync = compat.sync;
    this.raisedBy = compat.raisedBy;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, max = 64): string =>
  typeof value === 'string'
    ? [...value]
        .filter((char) => char >= ' ')
        .join('')
        .slice(0, max)
    : '';

/** Reads a space's `compat.json` (missing or unreadable: sync version 1, no devices). */
export function readSpaceCompat(source: string | undefined): SpaceCompat {
  let data: unknown;
  try {
    data = source === undefined ? null : JSON.parse(source);
  } catch {
    data = null;
  }
  const record = isRecord(data) ? data : {};
  const { flint: _flint, sync, raisedBy, devices, ...extra } = record;
  void _flint;
  const devicesOut = new Map<string, SpaceDeviceEntry & Record<string, unknown>>();
  if (isRecord(devices))
    for (const [device, value] of Object.entries(devices)) {
      if (!isRecord(value) || text(device) !== device || device === '') continue;
      const seen = typeof value['seen'] === 'string' && !Number.isNaN(Date.parse(value['seen']));
      devicesOut.set(device, {
        ...value,
        app: text(value['app']) || 'Flint',
        version: text(value['version']),
        sync:
          typeof value['sync'] === 'number' && Number.isInteger(value['sync']) && value['sync'] > 0
            ? value['sync']
            : 1,
        seen: seen ? String(value['seen']) : new Date(0).toISOString(),
      });
    }
  return {
    sync: typeof sync === 'number' && Number.isInteger(sync) && sync > 0 ? sync : 1,
    raisedBy:
      isRecord(raisedBy) && typeof raisedBy['device'] === 'string'
        ? {
            device: text(raisedBy['device']),
            app: text(raisedBy['app']),
            version: text(raisedBy['version']),
          }
        : null,
    devices: devicesOut,
    extra,
  };
}

export function writeSpaceCompat(compat: SpaceCompat): string {
  const devices: Record<string, unknown> = {};
  for (const device of [...compat.devices.keys()].sort())
    devices[device] = compat.devices.get(device);
  return `${JSON.stringify(
    { ...compat.extra, flint: 1, sync: compat.sync, raisedBy: compat.raisedBy, devices },
    null,
    2,
  )}\n`;
}

/**
 * Who wrote a copy: the device that entered itself last (each round enters itself, then writes),
 * other than `mine`, with its member; null when the copy names none.
 */
export function lastWriter(
  source: string | undefined,
  mine: string,
): { readonly device: string; readonly person: string | null } | null {
  let best: { device: string; person: string | null; seen: number } | null = null;
  for (const [device, entry] of readSpaceCompat(source).devices) {
    if (device.toUpperCase() === mine.toUpperCase()) continue;
    const seen = Date.parse(entry.seen);
    if (best && seen <= best.seen) continue;
    const person = text(entry['person'], 320);
    best = { device, person: person === '' ? null : person, seen };
  }
  return best && { device: best.device, person: best.person };
}

/** Throws when the space is at a higher sync version than this Flint handles. */
export function checkSpaceVersion(source: string | undefined): void {
  const compat = readSpaceCompat(source);
  if (compat.sync > SPACE_SYNC_VERSION) throw new SpaceVersionError(compat);
}

/** Two copies as one: per device the later `seen`; the higher sync version and who raised it. */
export function mergeSpaceCompat(a: SpaceCompat, b: SpaceCompat): SpaceCompat {
  const devices = new Map(a.devices);
  for (const [device, entry] of b.devices) {
    const known = devices.get(device);
    if (!known || Date.parse(entry.seen) > Date.parse(known.seen)) devices.set(device, entry);
  }
  const higher = b.sync > a.sync ? b : a;
  return {
    sync: higher.sync,
    raisedBy: higher.raisedBy ?? (a.sync === b.sync ? (a.raisedBy ?? b.raisedBy) : null),
    devices,
    extra: { ...b.extra, ...a.extra },
  };
}

/** The file with this device's entry, as of `now`. */
/** How often an unchanged device's `seen` is refreshed (it only says the device still syncs). */
const SEEN_REFRESH_MS = 24 * 60 * 60_000;

export function withSpaceDevice(
  source: string | undefined,
  device: SpaceDevice,
  now: Date,
): string {
  const compat = readSpaceCompat(source);
  const devices = new Map(compat.devices);
  const known = devices.get(device.device);
  // Unchanged and seen within a day: the file stays as it is, so a round with nothing new uploads
  // nothing (a fresh `seen` each round made every member upload every round: the preview).
  const person = device.person !== undefined ? text(device.person, 320) : undefined;
  if (
    source !== undefined &&
    known &&
    known.app === (text(device.app) || 'Flint') &&
    known.version === text(device.version) &&
    known.sync === SPACE_SYNC_VERSION &&
    (person === undefined || known['person'] === person) &&
    now.getTime() - Date.parse(known.seen) < SEEN_REFRESH_MS &&
    now.getTime() >= Date.parse(known.seen)
  )
    return source;
  devices.set(device.device, {
    ...known,
    app: text(device.app) || 'Flint',
    version: text(device.version),
    sync: SPACE_SYNC_VERSION,
    seen: now.toISOString(),
    ...(device.person !== undefined && { person: text(device.person, 320) }),
  });
  return writeSpaceCompat({ ...compat, devices });
}
