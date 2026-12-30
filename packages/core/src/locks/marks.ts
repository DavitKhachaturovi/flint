/**
 * NOTE-11 (D-216): which notes are locked, as `.flint/locks.json` keeps it (docs/04 §2):
 * `{ "flint": 1, "locked": { id: time }, "open": { id: time } }`, with when each was last locked or
 * unlocked for good, so sync can take the later change (04 §7). The notes' own files say nothing of
 * it. While the file can't be read, every note counts as locked, and it is never written over.
 */
export interface LockChange {
  readonly locked: boolean;
  /** ISO time. */
  readonly at: string;
}

export class LockMarks {
  private locked = new Map<string, string>();
  private open = new Map<string, string>();
  private extra: Record<string, unknown> = {};
  /** The file is there and can't be read, or hasn't been yet. */
  broken = true;

  /** What the file says: `null` when there is none, `undefined` when it can't be read. */
  take(text: string | null | undefined): void {
    let content: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = text == null ? {} : JSON.parse(text);
      if (text !== undefined && isObject(parsed)) content = parsed;
    } catch {
      // Damaged: below.
    }
    this.broken = content === null;
    const { flint: _version, locked, open, ...extra } = content ?? {};
    void _version;
    this.extra = extra;
    this.locked = times(locked);
    this.open = times(open);
  }

  /** The file's text. */
  text(): string {
    const sorted = (map: ReadonlyMap<string, string>): Record<string, string> =>
      Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return `${JSON.stringify({ ...this.extra, flint: 1, locked: sorted(this.locked), open: sorted(this.open) }, null, 2)}\n`;
  }

  isLocked(id: string): boolean {
    return this.broken || this.locked.has(id);
  }

  /** The locked notes' IDs (none while the file can't be read: `broken` says that). */
  ids(): string[] {
    return [...this.locked.keys()];
  }

  /** The user locks a note, or takes its lock off. False: nothing changed. */
  set(id: string, lock: boolean, now: Date): boolean {
    if (this.broken || lock === this.locked.has(id)) return false;
    // Later than what it replaces, whatever this device's clock says.
    const last = Date.parse(this.locked.get(id) ?? this.open.get(id) ?? '');
    const at = Number.isNaN(last) ? now.getTime() : Math.max(now.getTime(), last + 1);
    this.put(id, lock, new Date(at).toISOString());
    return true;
  }

  /** Another device's change, taken when it is the later one. False: nothing changed. */
  adopt(id: string, change: LockChange): boolean {
    const { locked, at } = change as { locked: unknown; at: unknown };
    const when = typeof at === 'string' ? Date.parse(at) : Number.NaN;
    if (this.broken || typeof locked !== 'boolean' || Number.isNaN(when) || when > LAST)
      return false;
    // Kept as it is, also from a clock that is ahead: were it changed here, the other device's would
    // read as later for ever. A change made here is always later than what it replaces (`set`).
    const time = new Date(when).toISOString();
    const mine = this.locked.get(id) ?? this.open.get(id);
    if (mine !== undefined && mine >= time) return false;
    this.put(id, locked, time);
    return true;
  }

  /** Every note ever locked here and its last change, for sync. */
  changes(): Record<string, LockChange> {
    const out: Record<string, LockChange> = {};
    for (const [id, at] of this.open) out[id] = { locked: false, at };
    for (const [id, at] of this.locked) out[id] = { locked: true, at };
    return out;
  }

  private put(id: string, lock: boolean, at: string): void {
    (lock ? this.open : this.locked).delete(id);
    (lock ? this.locked : this.open).set(id, at);
  }
}

/** Times after this aren't written with four digits, and wouldn't compare as text. */
const LAST = Date.parse('9000-01-01T00:00:00Z');

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function times(value: unknown): Map<string, string> {
  if (!isObject(value)) return new Map();
  return new Map(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !Number.isNaN(Date.parse(entry[1])),
    ),
  );
}
