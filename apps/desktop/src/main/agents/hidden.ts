import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '../storage/atomic.js';
import { LateWrite } from '../storage/late-write.js';
import { tempDirectoryFor } from '../storage/list-file.js';

/**
 * AGENT-06 (D-185 Q15): the lists, notes and groups hidden from AI agents, in `.flint/agents.json`
 * (docs/04 §2): `{ "flint": 1, "hidden": { id: time }, "shown": { id: time } }`. The times are
 * when each was last hidden or shown, so sync can take the later change (04 §7). A missing file
 * hides nothing; a file that can't be read is `broken`, and agents wait until it is fixed (it
 * could be hiding something: D-185 security review L4): it is never written over, and read again
 * whenever it is asked for. A write that failed is tried again (D-204). Unknown keys are kept.
 */
export class HiddenFile {
  private hidden = new Map<string, string>();
  private shown = new Map<string, string>();
  /** Lists hidden by a group that isn't here (yet): of no use to other devices, so not synced. */
  private withGroup = new Set<string>();
  /** Those of them that the user showed on this device all the same. */
  private shownHere = new Set<string>();
  private extra: Record<string, unknown> = {};
  private readonly listeners = new Set<() => void>();
  /** Not read yet, or there but unreadable: agents are refused until it reads (L4). */
  broken = true;
  /** It was read, and can't be. */
  damaged = false;
  private reading: Promise<void> | null = null;
  /** What is here isn't in the file yet. */
  private unsaved = false;
  /** Its last write failed: tried again by itself. */
  unwritten = false;
  private readonly late = new LateWrite(async () => {
    const was = this.unwritten;
    try {
      await this.write();
      this.unwritten = false;
    } catch (error) {
      this.unwritten = true;
      throw error;
    } finally {
      if (was !== this.unwritten) for (const listener of this.listeners) listener();
    }
  });
  readonly path: string;

  constructor(folder: string) {
    this.path = join(folder, '.flint', 'agents.json');
  }

  /** Reads the file; what couldn't be written yet (`LateWrite`) isn't read over. */
  load(): Promise<void> {
    this.reading ??= this.read().finally(() => (this.reading = null));
    return this.reading;
  }

  private async read(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      this.take(null, (error as NodeJS.ErrnoException).code !== 'ENOENT');
      return;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object');
      this.take(parsed as Record<string, unknown>, false);
    } catch {
      this.take(null, true);
    }
  }

  private take(content: Record<string, unknown> | null, broken: boolean): void {
    if (this.unsaved && !this.broken) return;
    const was = this.damaged;
    const { hidden, shown, withGroup, shownHere, flint: _version, ...extra } = content ?? {};
    void _version;
    this.extra = extra;
    this.hidden = times(hidden);
    this.shown = times(shown);
    this.withGroup = idsIn(withGroup);
    this.shownHere = idsIn(shownHere);
    this.broken = broken;
    this.damaged = broken;
    if (was !== broken) for (const listener of this.listeners) listener();
  }

  /** Whether every mark here is in the file: one that isn't would be gone after a restart. */
  get kept(): boolean {
    return !this.unsaved;
  }

  /** Before a mark changes: the file is read (again, if it couldn't be). False: it still can't be. */
  async ready(): Promise<boolean> {
    if (this.reading || this.broken) await this.load();
    return !this.broken;
  }

  isHidden(id: string): boolean {
    return this.hidden.has(id) || this.withGroup.has(id);
  }

  ids(): string[] {
    return [...new Set([...this.hidden.keys(), ...this.withGroup])];
  }

  /** Every item ever hidden or shown here (sync carries each one's latest change). */
  knownIds(): string[] {
    return [...new Set([...this.hidden.keys(), ...this.shown.keys()])];
  }

  /** The user hides or shows an item (never an agent). */
  async set(id: string, hide: boolean, now: Date): Promise<void> {
    if (!(await this.ready())) throw new Error('.flint/agents.json can’t be read');
    if (hide ? this.hidden.has(id) : !this.isHidden(id)) return;
    if (hide) this.shownHere.delete(id);
    else if (this.withGroup.delete(id)) {
      // Its group is hidden elsewhere, and stays so: it is shown on this device alone.
      this.shownHere.add(id);
      if (!this.hidden.has(id)) return this.save();
    }
    const at = now.toISOString();
    if (hide) {
      this.hidden.set(id, at);
      this.shown.delete(id);
    } else {
      this.hidden.delete(id);
      this.shown.set(id, at);
    }
    await this.save();
  }

  /** SYNC-01 (04 §7): another device's flag for an item, taken when it is the later change. */
  async adopt(id: string, hide: unknown, when: unknown, now = Date.now()): Promise<void> {
    // L3: only a real flag with a real time from another device; a time in the future counts as now.
    const parsed = typeof when === 'string' ? Date.parse(when) : Number.NaN;
    if (typeof hide !== 'boolean' || Number.isNaN(parsed)) return;
    // (The mark stays with the other devices, and comes again.)
    if (!(await this.ready())) return;
    const at = new Date(Math.min(parsed, now)).toISOString();
    const mine = this.hidden.get(id) ?? this.shown.get(id);
    if (mine !== undefined && mine >= at) return;
    if (hide === this.hidden.has(id) && mine !== undefined) return;
    if (hide) {
      this.hidden.set(id, at);
      this.shown.delete(id);
    } else {
      this.hidden.delete(id);
      this.shown.set(id, at);
    }
    await this.save();
  }

  /** SYNC-01 (04 §7): of the lists `looked` at, those hidden by a group that isn't here. */
  async hideWithGroup(hidden: readonly string[], looked: readonly string[]): Promise<void> {
    if (!(await this.ready())) return;
    const kept = (ids: ReadonlySet<string>): string[] =>
      [...ids].filter((id) => !looked.includes(id));
    const shown = new Set([
      ...kept(this.shownHere),
      ...hidden.filter((id) => this.shownHere.has(id)),
    ]);
    const next = new Set([...kept(this.withGroup), ...hidden.filter((id) => !shown.has(id))]);
    if (sorted(next) === sorted(this.withGroup) && sorted(shown) === sorted(this.shownHere)) return;
    [this.withGroup, this.shownHere] = [next, shown];
    await this.save();
  }

  /** When an item was last hidden or shown (for sync), or undefined. */
  changedAt(id: string): { readonly hidden: boolean; readonly at: string } | undefined {
    const hiddenAt = this.hidden.get(id);
    if (hiddenAt !== undefined) return { hidden: true, at: hiddenAt };
    const shownAt = this.shown.get(id);
    return shownAt === undefined ? undefined : { hidden: false, at: shownAt };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A quit: what couldn't be written, once more. */
  settled(): Promise<void> {
    return this.late.settled();
  }

  private async save(): Promise<void> {
    this.unsaved = true;
    await this.late.now();
    for (const listener of this.listeners) listener();
  }

  private async write(): Promise<void> {
    if (this.broken) return;
    const [hidden, shown] = [this.hidden, this.shown].map((map) => new Map(map)) as [
      Map<string, string>,
      Map<string, string>,
    ];
    const withGroup = [...this.withGroup].sort();
    const shownHere = [...this.shownHere].sort();
    await mkdir(dirname(this.path), { recursive: true });
    const byId = (map: Map<string, string>): Record<string, string> =>
      Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
    await writeFileAtomic(
      this.path,
      `${JSON.stringify({ ...this.extra, flint: 1, hidden: byId(hidden), shown: byId(shown), ...(withGroup.length > 0 && { withGroup }), ...(shownHere.length > 0 && { shownHere }) }, null, 2)}\n`,
      { tempDirectory: tempDirectoryFor(this.path) },
    );
    // (Changed while it was written: that is on its way.)
    if (
      same(hidden, this.hidden) &&
      same(shown, this.shown) &&
      withGroup.join() === sorted(this.withGroup) &&
      shownHere.join() === sorted(this.shownHere)
    )
      this.unsaved = false;
  }
}

const sorted = (ids: ReadonlySet<string>): string => [...ids].sort().join();

function idsIn(value: unknown): Set<string> {
  const ids: unknown[] = Array.isArray(value) ? value : [];
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

function same(one: ReadonlyMap<string, string>, other: ReadonlyMap<string, string>): boolean {
  return one.size === other.size && [...one].every(([id, at]) => other.get(id) === at);
}

function times(value: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (typeof value !== 'object' || value === null) return map;
  for (const [id, at] of Object.entries(value as Record<string, unknown>))
    if (typeof at === 'string') map.set(id, at);
  return map;
}
