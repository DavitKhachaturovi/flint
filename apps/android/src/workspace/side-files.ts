import type { ItemTimes } from '@flint/core/spaces';
import { isSafeLabel } from '@flint/core/spaces';
import { formatLocalDateTime, fromDate } from '@flint/core/time';
import { readText, type FlintFiles } from './files';

/**
 * The bookkeeping beside the lists (docs/04 §3): `.flint/meta.json`, `.flint/today.json` and
 * `.flint/sidebar.json`, in the desktop's formats. Harmless to lose, so a broken file starts empty;
 * whatever this version doesn't know is kept as it was.
 */
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export async function readJson(files: FlintFiles, path: string): Promise<Json> {
  try {
    const parsed: unknown = JSON.parse((await readText(files, path)) ?? '{}');
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export const minuteStamp = (now: Date): string => formatLocalDateTime(fromDate(now)).slice(0, 16);
export const dayStamp = (now: Date): string => minuteStamp(now).slice(0, 10);

/** A stamp's moment, by this phone's clock. */
const at = (stamp: unknown): number | null => {
  const [, year, month, day, hour, minute] =
    typeof stamp === 'string' ? (/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(stamp) ?? []) : [];
  return year === undefined
    ? null
    : new Date(+year, Number(month) - 1, Number(day), Number(hour), Number(minute)).getTime();
};

/** An agent's name from another device: a short plain text, or nothing. */
const agentName = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = [...value]
    .filter((char) => char >= ' ' && char !== '\u007f')
    .join('')
    .trim();
  return text === '' ? undefined : text.slice(0, 32);
};

/** A member's address from the space's file: a short plain text, or nothing. */
const person = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= 254 && isSafeLabel(value) && value !== ''
    ? value
    : undefined;

/** A bookkeeping file: read once, written when something in it changed. */
abstract class SideFile {
  protected data: Json = {};
  private changed = false;
  protected abstract readonly path: string;

  async load(files: FlintFiles): Promise<void> {
    this.data = await readJson(files, this.path);
  }

  protected set(key: string, value: unknown): void {
    this.data = { ...this.data, flint: 1, [key]: value };
    this.changed = true;
  }

  /** Never fails a change that is already in its list: this file is harmless to lose. */
  async save(files: FlintFiles): Promise<void> {
    if (!this.changed) return;
    this.changed = false;
    await files.write(this.path, `${JSON.stringify(this.data, null, 2)}\n`).catch(() => {
      this.changed = true;
    });
  }
}

/** When each task was first seen, last changed and captured. */
export class MetaFile extends SideFile {
  protected readonly path = '.flint/meta.json';

  private get tasks(): Json {
    return isObject(this.data['tasks']) ? this.data['tasks'] : {};
  }

  private entry(id: string): Json | undefined {
    const entry = this.tasks[id];
    return Object.hasOwn(this.tasks, id) && isObject(entry) ? entry : undefined;
  }

  captured(id: string): string | null {
    const at = this.entry(id)?.['captured'];
    return typeof at === 'string' && STAMP.test(at) ? at : null;
  }

  /** When it was first seen: `2026-03-10T11:20`, or null. */
  created(id: string): string | null {
    const at = this.entry(id)?.['created'];
    return typeof at === 'string' && STAMP.test(at) ? at : null;
  }

  seen(ids: readonly string[], now: Date): void {
    const at = minuteStamp(now);
    const added = ids.filter((id) => !id.startsWith('~') && !this.entry(id));
    if (added.length === 0) return;
    this.set('tasks', {
      ...this.tasks,
      ...Object.fromEntries(added.map((id) => [id, { created: at, lastTouched: at }])),
    });
  }

  /** What sync carries of a task (docs/04 §7), its times by the minute as the desktop's. */
  times(id: string): ItemTimes | null {
    const entry = this.entry(id);
    if (!entry) return null;
    const [c, t] = [at(entry['created']), at(entry['lastTouched'])];
    const { createdBy, touchedBy, createdPerson, touchedPerson } = entry;
    return {
      ...(c !== null && { c }),
      ...(t !== null && { t }),
      ...(typeof createdBy === 'string' && { cb: createdBy }),
      ...(typeof touchedBy === 'string' && { tb: touchedBy }),
      ...(typeof createdPerson === 'string' && { cp: createdPerson }),
      ...(typeof touchedPerson === 'string' && { tp: touchedPerson }),
    };
  }

  /** Another device's: the earlier `created` and the later `lastTouched` win (D-161 Q3). */
  adopt(id: string, { c, t, cb, tb, cp, tp }: ItemTimes): void {
    if (id.startsWith('~')) return;
    const known = this.entry(id);
    const stamp = (ms: number | undefined): string[] =>
      ms === undefined ? [] : [minuteStamp(new Date(ms))];
    const mine = (key: string): string[] => {
      const value = known?.[key];
      return typeof value === 'string' && STAMP.test(value) ? [value] : [];
    };
    const [created] = [...mine('created'), ...stamp(c)].sort();
    if (created === undefined) return;
    const lastTouched = [...mine('lastTouched'), ...stamp(t)].sort().at(-1) ?? created;
    // AGENT-01: who made it stays; who changed it last is as the other device says (nobody: the user).
    // SPACE-02: the people are as the space has them.
    const {
      createdBy = agentName(cb),
      touchedBy: _before,
      createdPerson: _made,
      touchedPerson: _changed,
      ...rest
    } = known ?? {};
    void [_before, _made, _changed];
    const [createdPerson, touchedPerson] = [person(cp), person(tp)];
    const touchedBy = agentName(tb);
    const next: Json = {
      ...rest,
      created,
      lastTouched,
      ...(createdBy !== undefined && { createdBy }),
      ...(touchedBy !== undefined && { touchedBy }),
      ...(createdPerson !== undefined && { createdPerson }),
      ...(touchedPerson !== undefined && { touchedPerson }),
    };
    const same = (key: string): boolean => known?.[key] === next[key];
    const keys = ['created', 'lastTouched', 'createdBy', 'touchedBy'];
    if (known && [...keys, 'createdPerson', 'touchedPerson'].every(same)) return;
    this.set('tasks', { ...this.tasks, [id]: next });
  }

  /** Changed by the user: whoever else changed it last (an agent, a person) no longer did. */
  touch(ids: readonly string[], now: Date, captured = false): void {
    const at = minuteStamp(now);
    const next: Json = { ...this.tasks };
    for (const id of ids) {
      if (id.startsWith('~')) continue;
      const known: Json = { created: at, ...this.entry(id) };
      delete known['touchedBy'];
      delete known['touchedPerson'];
      next[id] = { ...known, lastTouched: at, ...(captured && { captured: at }) };
    }
    this.set('tasks', next);
  }
}

/** Today's order, the day each task was pinned, the day the rollover question was answered. */
export class TodayFile extends SideFile {
  protected readonly path = '.flint/today.json';

  get order(): string[] {
    return strings(this.data['order']);
  }

  setOrder(ids: readonly string[]): void {
    if (ids.join('\n') !== this.order.join('\n')) this.set('order', [...ids]);
  }

  private get days(): Json {
    return isObject(this.data['pinnedOn']) ? this.data['pinnedOn'] : {};
  }

  /** Pinned here: at the top of Today. */
  pinnedNow(id: string, now: Date): void {
    this.set('order', [id, ...this.order.filter((other) => other !== id)]);
    this.keep([id], now);
  }

  pinnedDay(id: string, now: Date): string {
    const day = this.days[id];
    if (typeof day === 'string' && DAY.test(day)) return day;
    this.keep([id], now);
    return dayStamp(now);
  }

  keep(ids: readonly string[], now: Date): void {
    if (ids.length === 0) return;
    this.set('pinnedOn', {
      ...this.days,
      ...Object.fromEntries(ids.map((id) => [id, dayStamp(now)])),
    });
  }

  get answered(): string | null {
    const day = this.data['answered'];
    return typeof day === 'string' && DAY.test(day) ? day : null;
  }

  answer(now: Date): void {
    this.set('answered', dayStamp(now));
  }
}

export type SidebarItem =
  | { readonly kind: 'list'; readonly id: string }
  | {
      readonly kind: 'group';
      readonly id: string;
      readonly name: string;
      readonly lists: readonly string[];
    };

/** Where a list goes: into a group, or among the groups and loose lists; before position `index`. */
export interface Destination {
  readonly group: string | null;
  readonly index: number;
}

/** A list or a group taken out of wherever it is and put at a place (LIST-05, LIST-06). */
export function placeItem(
  items: readonly SidebarItem[],
  id: string,
  to: Destination,
): SidebarItem[] {
  const put = <T>(all: readonly T[], item: T): T[] => {
    const at = Math.max(0, Math.min(all.length, to.index));
    return [...all.slice(0, at), item, ...all.slice(at)];
  };
  const own = items.find((item) => item.id === id);
  const rest = items
    .filter((item) => item.id !== id)
    .map((item) =>
      item.kind === 'group' ? { ...item, lists: item.lists.filter((list) => list !== id) } : item,
    );
  if (own?.kind === 'group' || to.group === null) return put(rest, own ?? { kind: 'list', id });
  return rest.map((item) =>
    item.kind === 'group' && item.id === to.group ? { ...item, lists: put(item.lists, id) } : item,
  );
}

/** Groups and the manual order (LIST-05, LIST-06), in the desktop's format. */
export class SidebarFile extends SideFile {
  protected readonly path = '.flint/sidebar.json';

  /** The manual order as it is shown now; written with the next save. */
  setItems(items: readonly SidebarItem[]): void {
    this.set(
      'items',
      items.map((item) =>
        item.kind === 'group'
          ? { group: item.id, name: item.name, lists: [...item.lists] }
          : { list: item.id },
      ),
    );
  }

  /** The lists in their places; one the file doesn't mention goes last, a list that is gone nowhere. */
  arrange(ids: readonly string[]): SidebarItem[] {
    const left = new Set(ids);
    const take = (id: string): boolean => left.delete(id);
    const items: SidebarItem[] = [];
    for (const item of Array.isArray(this.data['items']) ? (this.data['items'] as unknown[]) : []) {
      if (!isObject(item)) continue;
      const { group, name, list } = item;
      if (typeof group === 'string' && typeof name === 'string')
        items.push({ kind: 'group', id: group, name, lists: strings(item['lists']).filter(take) });
      else if (typeof list === 'string' && take(list)) items.push({ kind: 'list', id: list });
    }
    return [...items, ...[...left].map((id): SidebarItem => ({ kind: 'list', id }))];
  }
}
