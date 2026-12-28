import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './storage/atomic.js';
import { LateWrite } from './storage/late-write.js';

/**
 * Per-task bookkeeping in `.flint/meta.json` (docs/04 §3): when Flint first saw each task
 * (`created`) and when it last changed one (`lastTouched`: an edit, a move, a priority, a
 * completion), and, for a task from the capture popup, when it was captured (`captured`, D-85: the
 * panel's Recently captured). A note's entry (keyed by its list ID) gives it a created date.
 * User data, travelling with the Flint folder; keyed by task ID. Tolerant: a missing or
 * broken file starts empty, unknown keys are kept. The context panel's footer shows them (NAV-07).
 * Times are local `YYYY-MM-DDTHH:MM`.
 */

export interface TaskMeta {
  readonly created: string;
  readonly lastTouched: string;
  readonly captured?: string;
  /** AGENT-01 (D-185 Q4): the AI agent that created it, and the one that changed it last. */
  readonly createdBy?: string;
  readonly touchedBy?: string;
  /** SPACE-02, D-190 Q12: in a shared space, the member who created it and who changed it last. */
  readonly createdPerson?: string;
  readonly touchedPerson?: string;
}

/** An agent's name as stored: a short label (the client says what it is). */
const AGENT_NAME = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  // Synced from other devices too (D-185 security review): no control characters.
  const text = [...value]
    .filter((char) => char >= ' ' && char !== '\u007f')
    .join('')
    .trim();
  return text === '' ? undefined : text.slice(0, 32);
};

/** A member as stored (their address): plain text, no control characters. */
const PERSON = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = [...value]
    .filter((char) => char >= ' ' && char !== '\u007f')
    .join('')
    .trim();
  return text === '' ? undefined : text.slice(0, 320);
};

const two = (value: number): string => String(value).padStart(2, '0');
export const localStamp = (now: Date): string =>
  `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}T${two(now.getHours())}:${two(now.getMinutes())}`;

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export class TaskMetaFile {
  private tasks = new Map<string, TaskMeta>();
  private extra: Record<string, unknown> = {};
  private timer: NodeJS.Timeout | undefined;
  readonly path: string;

  constructor(folder: string) {
    this.path = join(folder, '.flint', 'meta.json');
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as unknown;
      const { tasks, ...extra } =
        typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
      this.extra = extra;
      if (typeof tasks === 'object' && tasks !== null)
        for (const [id, value] of Object.entries(tasks as Record<string, unknown>)) {
          const {
            created,
            lastTouched,
            captured,
            createdBy,
            touchedBy,
            createdPerson,
            touchedPerson,
          } = (value ?? {}) as Record<string, unknown>;
          const madeBy = AGENT_NAME(createdBy);
          const changedBy = AGENT_NAME(touchedBy);
          const madeByPerson = PERSON(createdPerson);
          const changedByPerson = PERSON(touchedPerson);
          if (typeof created === 'string' && STAMP.test(created))
            this.tasks.set(id, {
              created,
              lastTouched:
                typeof lastTouched === 'string' && STAMP.test(lastTouched) ? lastTouched : created,
              ...(typeof captured === 'string' && STAMP.test(captured) && { captured }),
              ...(madeBy !== undefined && { createdBy: madeBy }),
              ...(changedBy !== undefined && { touchedBy: changedBy }),
              ...(madeByPerson !== undefined && { createdPerson: madeByPerson }),
              ...(changedByPerson !== undefined && { touchedPerson: changedByPerson }),
            });
        }
    } catch {
      this.tasks = new Map();
    }
  }

  get(id: string): TaskMeta | undefined {
    return this.tasks.get(id);
  }

  /** Tasks Flint sees for the first time get their entry (docs/04: created on first sight). */
  seen(ids: Iterable<string>, now: Date, by?: string): void {
    let changed = false;
    const stamp = localStamp(now);
    for (const id of ids) {
      if (id.startsWith('~') || this.tasks.has(id)) continue;
      this.tasks.set(id, {
        created: stamp,
        lastTouched: stamp,
        ...(by !== undefined && { createdBy: by, touchedBy: by }),
      });
      changed = true;
    }
    if (changed) this.schedule();
  }

  /**
   * Tasks Flint just changed: by an AI agent (`by`, AGENT-01), or by the user, which clears
   * `touchedBy` (`createdBy` stays).
   */
  touch(ids: Iterable<string>, now: Date, by?: string): void {
    let changed = false;
    const stamp = localStamp(now);
    for (const id of ids) {
      if (id.startsWith('~')) continue;
      const known = this.tasks.get(id);
      // Changed here: by you (a space's sync names you), so the last person and agent are cleared.
      const {
        touchedBy: _previous,
        touchedPerson: _person,
        ...rest
      } = known ?? { created: stamp, lastTouched: stamp };
      void _previous;
      void _person;
      this.tasks.set(id, {
        ...rest,
        created: known?.created ?? stamp,
        lastTouched: stamp,
        // A task first seen in an agent's change was made by it.
        ...(by !== undefined && known === undefined && { createdBy: by }),
        ...(by !== undefined && { touchedBy: by }),
      });
      changed = true;
    }
    if (changed) this.schedule();
  }

  /**
   * SYNC-01 (D-185 Q4): the agent names sync settled on for a task: who made it (this PC's, when it
   * has one) and who changed it last (none: the user did, on whichever PC changed it later).
   */
  adoptAgents(id: string, createdBy: unknown, touchedBy: unknown): void {
    const known = this.tasks.get(id);
    if (!known) return;
    const madeBy = known.createdBy ?? AGENT_NAME(createdBy);
    const changedBy = AGENT_NAME(touchedBy);
    if (known.createdBy === madeBy && known.touchedBy === changedBy) return;
    const { createdBy: _made, touchedBy: _changed, ...rest } = known;
    void _made;
    void _changed;
    this.tasks.set(id, {
      ...rest,
      ...(madeBy !== undefined && { createdBy: madeBy }),
      ...(changedBy !== undefined && { touchedBy: changedBy }),
    });
    this.schedule();
  }

  /**
   * SPACE-02, D-190 Q12: who created a shared item and who changed it last, as the space's merged
   * `items.json` has them.
   */
  adoptPeople(id: string, createdPerson: unknown, touchedPerson: unknown): void {
    const known = this.tasks.get(id);
    if (!known) return;
    const made = PERSON(createdPerson);
    const changed = PERSON(touchedPerson);
    if (known.createdPerson === made && known.touchedPerson === changed) return;
    const { createdPerson: _made, touchedPerson: _changed, ...rest } = known;
    void _made;
    void _changed;
    this.tasks.set(id, {
      ...rest,
      ...(made !== undefined && { createdPerson: made }),
      ...(changed !== undefined && { touchedPerson: changed }),
    });
    this.schedule();
  }

  /**
   * SYNC-01, D-161 Q3: another PC's times for a task: the earlier `created` and the later
   * `lastTouched` win (they are carried in Drive's bookkeeping, never in the markdown).
   */
  adopt(id: string, created: string | undefined, lastTouched: string | undefined): void {
    if (id.startsWith('~') || (created === undefined && lastTouched === undefined)) return;
    const known = this.tasks.get(id);
    const first = [known?.created, created]
      .filter((value): value is string => value !== undefined)
      .sort()[0];
    const last = [known?.lastTouched, lastTouched]
      .filter((value): value is string => value !== undefined)
      .sort()
      .at(-1);
    if (!first) return;
    if (known && known.created === first && known.lastTouched === (last ?? first)) return;
    this.tasks.set(id, { ...known, created: first, lastTouched: last ?? first });
    this.schedule();
  }

  /** D-85: a task saved from the capture popup. */
  captured(id: string, now: Date): void {
    const stamp = localStamp(now);
    const known = this.tasks.get(id);
    this.tasks.set(id, {
      created: known?.created ?? stamp,
      lastTouched: known?.lastTouched ?? stamp,
      captured: stamp,
    });
    this.schedule();
  }

  /** D-85: the IDs of the tasks captured with the popup, newest first. */
  captures(): string[] {
    return [...this.tasks]
      .filter(([, meta]) => meta.captured !== undefined)
      .sort(
        ([a, x], [b, y]) =>
          (y.captured ?? '').localeCompare(x.captured ?? '') || b.localeCompare(a),
      )
      .map(([id]) => id);
  }

  /** SPACE-02: the IDs with an entry. */
  ids(): string[] {
    return [...this.tasks.keys()];
  }

  size(): number {
    return this.tasks.size;
  }

  /** SPACE-02: an entry as kept, written here (an entry moving in from another space's file). */
  put(id: string, meta: TaskMeta): void {
    this.tasks.set(id, meta);
    this.schedule();
  }

  /** SPACE-02: an entry leaving (moved to another space's file). */
  take(id: string): void {
    if (this.tasks.delete(id)) this.schedule();
  }

  /** Writes soon (several changes in a row are one write). */
  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 400);
  }

  /** D-138: what is waiting to be written, written now; resolves once nothing is in flight. */
  settled(): Promise<void> {
    return this.timer === undefined ? this.writing.then(() => this.late.settled()) : this.flush();
  }

  private readonly late = new LateWrite(() => this.write());

  private writing: Promise<void> = Promise.resolve();

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const write = this.writing.then(() => this.late.now());
    this.writing = write;
    return write;
  }

  private async write(): Promise<void> {
    const tasks = Object.fromEntries([...this.tasks].sort(([a], [b]) => a.localeCompare(b)));
    // Never the folder `.flint` is in: a space's that is gone would be there again, empty.
    const there = await mkdir(dirname(this.path)).then(
      () => true,
      (error: unknown) => (error as { code?: unknown }).code === 'EEXIST',
    );
    if (!there) return;
    await writeFileAtomic(
      this.path,
      `${JSON.stringify({ ...this.extra, flint: 1, tasks }, null, 2)}\n`,
      {
        tempDirectory: join(dirname(this.path), '..', '.flint', 'tmp'),
      },
    );
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A stamp (`2026-11-04T15:30`) as a local date, or null. */
export const parseStamp = (stamp: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(stamp);
  return match
    ? new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
      )
    : null;
};

/** A day as the panel shows it: `29 Oct` (with the year when it isn't this year's). */
export function dayLabel(stamp: string, now: Date): string {
  const date = parseStamp(stamp);
  if (!date) return '';
  const day = `${date.getDate()} ${MONTHS[date.getMonth()] ?? ''}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

/** How long ago: `just now`, `5 min ago`, `2 h ago`, `yesterday`, else the day. */
export function agoLabel(stamp: string, now: Date): string {
  const date = parseStamp(stamp);
  if (!date) return '';
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date >= today) return `${Math.floor(minutes / 60)} h ago`;
  if (date >= new Date(today.getTime() - 86_400_000)) return 'yesterday';
  return dayLabel(stamp, now);
}

/**
 * SPACE-02 (docs/04 §9): the bookkeeping kept per space, each space's in its own
 * `.flint/meta.json` (Personal's in the Flint folder's), behind `TaskMetaFile`'s interface. Task
 * and list IDs are unique across the Flint folder, so an ID names one entry wherever it is kept;
 * `placeOf` says which space an ID belongs to now (`undefined`: Personal; `null`: in no list, kept
 * where it is), and an entry kept in another space's file moves there (`relocate`): written to its
 * new file before it leaves the old one, so a crash in between leaves a copy, never a loss.
 */
export class SpacedMeta {
  private readonly personal: TaskMetaFile;
  private readonly spaces = new Map<string, TaskMetaFile>();
  private readonly placeOf: (id: string) => string | undefined | null;

  constructor(folder: string, placeOf: (id: string) => string | undefined | null) {
    this.personal = new TaskMetaFile(folder);
    this.placeOf = placeOf;
  }

  private all(): TaskMetaFile[] {
    return [this.personal, ...this.spaces.values()];
  }

  /** A space's file, loaded (its folder's `.flint/meta.json`). */
  async addSpace(space: string, folder: string): Promise<void> {
    if (this.spaces.has(space)) return;
    const file = new TaskMetaFile(folder);
    await file.load();
    this.spaces.set(space, file);
  }

  /** A space gone from this PC: what waits is written, then its file is let go. */
  async dropSpace(space: string): Promise<void> {
    const file = this.spaces.get(space);
    this.spaces.delete(space);
    await file?.settled();
  }

  private holder(id: string): TaskMetaFile | undefined {
    if (this.spaces.size === 0)
      return this.personal.get(id) !== undefined ? this.personal : undefined;
    return this.all().find((file) => file.get(id) !== undefined);
  }

  /** The file an ID's entry belongs in now. */
  private home(id: string): TaskMetaFile {
    // No spaces: everything is Personal's (and nothing asks which space an ID is in: that walks
    // every list, too slow for a capture's Enter, 05 §4).
    if (this.spaces.size === 0) return this.personal;
    const place = this.placeOf(id);
    if (place === null) return this.holder(id) ?? this.personal;
    return place === undefined ? this.personal : (this.spaces.get(place) ?? this.personal);
  }

  /** Moves an ID's entry to the file it belongs in now. */
  private relocate(id: string): TaskMetaFile {
    const home = this.home(id);
    const holder = this.holder(id);
    if (holder && holder !== home) {
      const entry = holder.get(id);
      if (entry) home.put(id, entry);
      holder.take(id);
    }
    return home;
  }

  /** Every entry moved to its space's file (after the lists changed: a move between spaces). */
  relocateAll(): void {
    if (this.spaces.size === 0) return;
    for (const file of this.all()) for (const id of file.ids()) this.relocate(id);
  }

  /** Whether any space but Personal is loaded (the relocation pass costs nothing without). */
  hasSpaces(): boolean {
    return this.spaces.size > 0;
  }

  async load(): Promise<void> {
    await Promise.all(this.all().map((file) => file.load()));
  }

  get(id: string): TaskMeta | undefined {
    return this.holder(id)?.get(id);
  }

  seen(ids: Iterable<string>, now: Date, by?: string): void {
    for (const id of ids) if (!this.holder(id)) this.home(id).seen([id], now, by);
  }

  touch(ids: Iterable<string>, now: Date, by?: string): void {
    for (const id of ids) this.relocate(id).touch([id], now, by);
  }

  adoptAgents(id: string, createdBy: unknown, touchedBy: unknown): void {
    this.relocate(id).adoptAgents(id, createdBy, touchedBy);
  }

  adopt(id: string, created: string | undefined, lastTouched: string | undefined): void {
    this.relocate(id).adopt(id, created, lastTouched);
  }

  adoptPeople(id: string, createdPerson: unknown, touchedPerson: unknown): void {
    this.relocate(id).adoptPeople(id, createdPerson, touchedPerson);
  }

  captured(id: string, now: Date): void {
    this.relocate(id).captured(id, now);
  }

  captures(): string[] {
    const all: { id: string; at: string }[] = [];
    for (const file of this.all())
      for (const id of file.captures()) all.push({ id, at: file.get(id)?.captured ?? '' });
    return all
      .sort((x, y) => y.at.localeCompare(x.at) || y.id.localeCompare(x.id))
      .map((each) => each.id);
  }

  /** A space's entries (its `items.json` is made from them). */
  spaceEntries(space: string): ReadonlyMap<string, TaskMeta> {
    const file = this.spaces.get(space);
    return new Map(file ? file.ids().map((id) => [id, file.get(id) as TaskMeta]) : []);
  }

  async settled(): Promise<void> {
    await Promise.allSettled(this.all().map((file) => file.settled()));
  }

  async flush(): Promise<void> {
    await Promise.all(this.all().map((file) => file.flush()));
  }
}
