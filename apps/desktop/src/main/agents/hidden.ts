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
  private extra: Record<string, unknown> = {};
  private readonly listeners = new Set<() => void>();
  /** Not read yet, or there but unreadable: agents are refused until it reads (L4). */
  broken = true;
  /** It was read, and can't be. */
  damaged = false;
  private reading: Promise<void> | null = null;
  /** What is here isn't in the file yet. */
  private unsaved = false;
  private readonly late = new LateWrite(() => this.write());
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
    const { hidden, shown, withGroup, flint: _version, ...extra } = content ?? {};
    void _version;
    this.extra = extra;
    this.hidden = times(hidden);
    this.shown = times(shown);
    const lists: unknown[] = Array.isArray(withGroup) ? withGroup : [];
    this.withGroup = new Set(lists.filter((id): id is string => typeof id === 'string'));
    this.broken = broken;
    this.damaged = broken;
    if (was !== broken) for (const listener of this.listeners) listener();
  }

  /** Before a mark changes: the file is read (again, if it couldn't be). False: it still can't be. */
  private async ready(): Promise<boolean> {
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
    if (!hide) this.withGroup.delete(id);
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
    const next = new Set([...this.withGroup].filter((id) => !looked.includes(id)));
    for (const id of hidden) next.add(id);
    if (next.size === this.withGroup.size && [...next].every((id) => this.withGroup.has(id)))
      return;
    this.withGroup = next;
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
    await mkdir(dirname(this.path), { recursive: true });
    const sorted = (map: Map<string, string>): Record<string, string> =>
      Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
    await writeFileAtomic(
      this.path,
      `${JSON.stringify({ ...this.extra, flint: 1, hidden: sorted(hidden), shown: sorted(shown), ...(withGroup.length > 0 && { withGroup }) }, null, 2)}\n`,
      { tempDirectory: tempDirectoryFor(this.path) },
    );
    // (Changed while it was written: that is on its way.)
    if (
      same(hidden, this.hidden) &&
      same(shown, this.shown) &&
      withGroup.join() === [...this.withGroup].sort().join()
    )
      this.unsaved = false;
  }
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
