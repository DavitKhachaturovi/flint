import { describe, expect, it } from 'vitest';
import type { SidebarItem } from '../../shared/ipc.js';
import { OVER, sidebarDrop, type Landing, type Spot } from './sidebar-drop.js';

/**
 * LIST-05, D-221: a small sidebar as the drag measures it: rows of 40 px, 3 px between them, 10 px
 * under a group's last list. What is dragged is told by how far it is pulled.
 */
const ROW = 40;
interface Row extends Spot {
  readonly top: number;
}
function layout(items: readonly SidebarItem[], folded: readonly string[] = []): Row[] {
  const rows: Row[] = [];
  let y = 0;
  const add = (row: Spot, gap: number): void => {
    rows.push({ ...row, top: y });
    y += ROW + gap;
  };
  for (const item of items) {
    if (item.kind === 'list') {
      add({ key: item.id, kind: 'list', group: null, open: true }, 3);
      continue;
    }
    const open = !folded.includes(item.id);
    const lists = open ? item.lists : [];
    add({ key: item.id, kind: 'head', group: item.id, open }, lists.length > 0 ? 0 : 10);
    lists.forEach((id, at) =>
      add({ key: id, kind: 'list', group: item.id, open }, at === lists.length - 1 ? 10 : 3),
    );
  }
  return rows;
}
/** `id` pulled by `by` px and let go, by the drag's own rule for the place (`watchDrag`). */
function pull(items: readonly SidebarItem[], id: string, by: number, folded?: string[]): Landing {
  const rows = layout(items, folded);
  const at = rows.findIndex((row) => row.key === id);
  const own = rows[at];
  if (!own) throw new Error('no such list');
  const others = rows.filter((row) => row !== own);
  const edge = by > 0 ? own.top + by + ROW : by < 0 ? own.top + by : own.top + ROW / 2;
  const next = others.findIndex((row) => edge < row.top + ROW / 2);
  const index = next < 0 ? others.length : next;
  const above = others[index - 1];
  return sidebarDrop(items, { id, group: own.group }, others, {
    index,
    home: index === at,
    by,
    edge,
    above: above && { top: above.top, bottom: above.top + ROW },
  });
}
const group = (id: string, ...lists: string[]): SidebarItem => ({
  kind: 'group',
  id,
  name: id,
  lists,
});
const list = (id: string): SidebarItem => ({ kind: 'list', id });
const place = ({ group: into, index }: Landing): string => `${into ?? '-'} ${index}`;

describe('a list at a group’s bottom edge (D-221)', () => {
  const sidebar = [list('first'), group('G', 'a', 'b'), list('under'), list('last')];

  it('right below the group: a small pull up puts it in, as its last', () => {
    expect(place(pull(sidebar, 'under', -4))).toBe('- 2');
    expect(place(pull(sidebar, 'under', -OVER - 1))).toBe('G 2');
    // Further up, past the last one, and out again at the top.
    expect(place(pull(sidebar, 'under', -40))).toBe('G 1');
    expect(place(pull(sidebar, 'under', -80))).toBe('G 0');
    expect(place(pull(sidebar, 'under', -125))).toBe('- 1');
  });

  it('the group’s last list: a small pull down puts it right below, further down after the next', () => {
    expect(place(pull(sidebar, 'b', 4))).toBe('G 1');
    expect(place(pull(sidebar, 'b', OVER + 1))).toBe('- 2');
    expect(place(pull(sidebar, 'b', 40))).toBe('- 3');
    expect(place(pull(sidebar, 'b', 80))).toBe('- 4');
  });

  it('from further away it can stop at either side of the edge', () => {
    const seen = (id: string, from: number, to: number): string[] => {
      const all: string[] = [];
      for (let by = from; by !== to; by += Math.sign(to - from)) {
        const now = place(pull(sidebar, id, by));
        if (all.at(-1) !== now) all.push(now);
      }
      return all;
    };
    expect(seen('last', -1, -160)).toEqual(['- 3', '- 2', 'G 2', 'G 1', 'G 0', '- 1']);
    expect(seen('first', 1, 200)).toEqual(['- 0', 'G 0', 'G 1', 'G 2', '- 1', '- 2', '- 3']);
    expect(seen('a', 1, 160)).toEqual(
      ['G 0', 'G 1', 'G 2', '- 2', '- 3', '- 4'].filter((each) => each !== 'G 2'),
    );
  });

  it('a group that ends the sidebar has a place below it', () => {
    const end = [list('first'), group('G', 'a', 'b')];
    expect(place(pull(end, 'b', OVER + 1))).toBe('- 2');
    expect(place(pull(end, 'a', 42))).toBe('G 1');
    expect(place(pull(end, 'a', 56))).toBe('- 2');
  });

  it('a group’s only list, and an empty group', () => {
    const one = [group('G', 'a'), list('under')];
    expect(place(pull(one, 'a', 4))).toBe('G 0');
    expect(place(pull(one, 'a', OVER + 1))).toBe('- 1');
    const empty = [group('G'), list('under')];
    expect(place(pull(empty, 'under', -4))).toBe('- 1');
    expect(place(pull(empty, 'under', -OVER - 1))).toBe('G 0');
  });

  it('under a folded group nothing changes: only its header takes a list', () => {
    expect(place(pull(sidebar, 'under', -OVER - 1, ['G']))).toBe('- 2');
  });

  it('says how far it lies from its slot in the order', () => {
    expect(pull(sidebar, 'under', -OVER - 1).shift).toBe(-7);
    expect(pull(sidebar, 'b', OVER + 1).shift).toBe(7);
    expect(pull(sidebar, 'under', -40).shift).toBe(0);
  });
});
