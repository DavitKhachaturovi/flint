import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeSpaceStore } from './fake-store.js';
import { MineRoundError, emptyMine, mineRound } from './mine-round.js';
import type { SpaceMetaName } from './space-archive.js';
import type { LocalSpace } from './space-sync.js';
import { encodeUtf8, decodeUtf8 } from '../sync/utf8.js';

/**
 * SPACE-09 (D-190 Q10, Q22): your pins, reminders and mutes on a space's tasks travel between your
 * own devices through your `.flintmine`, never through the space's file.
 */
const list = (body: string): string => `---\nflint: 1\nid: gro1\nmode: tasks\n---\n${body}`;
const SPACE = 's-home1';
const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 200);

/** A device's copy of the space in memory; `editing` changes a list during the round. */
class Memory implements LocalSpace {
  readonly files = new Map<string, string>();
  editing: ((name: string) => void) | null = null;
  lists(): Promise<ReadonlyMap<string, string>> {
    return Promise.resolve(new Map(this.files));
  }
  meta(): Promise<ReadonlyMap<SpaceMetaName, string>> {
    return Promise.resolve(new Map());
  }
  changedSince(name: string, text: string): Promise<boolean> {
    const edit = this.editing;
    this.editing = null;
    edit?.(name);
    return Promise.resolve(this.files.get(name) !== text);
  }
  /** A list whose next write meets a change made meanwhile (refused once). */
  refuse: string | null = null;
  write(name: string, text: string): Promise<boolean> {
    if (this.refuse === name) {
      this.refuse = null;
      return Promise.resolve(false);
    }
    this.files.set(name, text);
    return Promise.resolve(true);
  }
  create(): Promise<void> {
    return Promise.reject(new Error('the mine round never creates a list'));
  }
  rename(): Promise<void> {
    return Promise.reject(new Error('the mine round never renames'));
  }
  trash(): Promise<void> {
    return Promise.reject(new Error('the mine round never deletes'));
  }
  trashTask(): Promise<void> {
    return Promise.reject(new Error('the mine round never deletes'));
  }
  writeMeta(): Promise<void> {
    return Promise.reject(new Error('the mine round never writes bookkeeping'));
  }
}

async function devices(body = '- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n') {
  const cloud = new FakeSpaceStore();
  const store = cloud.as('alex@example.com');
  const { id } = await store.create(
    'Home.flintmine',
    'application/vnd.flintnotes.mine',
    encodeUtf8(emptyMine(SPACE)),
  );
  const device = (offset = 0) => {
    const local = new Memory();
    local.files.set('Groceries', list(body));
    const state = { text: null as string | null };
    const round = () =>
      mineRound({
        store,
        fileId: id,
        space: SPACE,
        local,
        state: {
          readMine: () => Promise.resolve(state.text),
          writeMine: (text) => {
            state.text = text;
            return Promise.resolve();
          },
        },
        // The device's clock, near the provider's (each write moves that on a second).
        now: () => new Date(cloud.clock + 500 + offset),
      });
    const line = (task: string) =>
      (local.files.get('Groceries') ?? '').split('\n').find((each) => each.includes(task)) ?? '';
    return { local, round, line, state };
  };
  return { cloud, id, device };
}

describe('your fields across your devices (SPACE-09)', () => {
  it('a pin set on the PC arrives on the laptop; the shared text is untouched', async () => {
    const { device } = await devices();
    const pc = device();
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    const report = await laptop.round();
    expect(report.written).toEqual(['Groceries']);
    expect(laptop.line('Eggs')).toBe('- [ ] Eggs [pinned:: true] [id:: eg01]');
    expect(laptop.line('Milk')).toBe('- [ ] Milk [id:: mi01]');
  });

  it('changes to different fields on two devices both survive; an unpin travels too', async () => {
    const { device } = await devices();
    const pc = device();
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    laptop.local.files.set(
      'Groceries',
      list('- [ ] Eggs [reminder:: 2026-03-11T09:00] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    await laptop.round();
    await pc.round();
    for (const each of [pc, laptop]) {
      expect(each.line('Eggs')).toContain('[pinned:: true]');
      expect(each.line('Eggs')).toContain('[reminder:: 2026-03-11T09:00]');
    }
    laptop.local.files.set(
      'Groceries',
      list('- [ ] Eggs [reminder:: 2026-03-11T09:00] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await laptop.round();
    await pc.round();
    expect(pc.line('Eggs')).toBe('- [ ] Eggs [reminder:: 2026-03-11T09:00] [id:: eg01]');
  });

  it('a list edited here during the round is never written over; it gets them next round', async () => {
    const { device } = await devices();
    const pc = device();
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    const typed = list(
      '- [ ] Eggs [id:: eg01]\n- [ ] Milk [muted:: true] [id:: mi01]\n- [ ] Tea\n',
    );
    laptop.local.editing = (name) => laptop.local.files.set(name, typed);
    const first = await laptop.round();
    expect(first.skipped).toEqual(['Groceries']);
    expect(laptop.local.files.get('Groceries')).toBe(typed);
    await laptop.round();
    expect(laptop.line('Eggs')).toContain('[pinned:: true]');
    // The laptop's own change in that list went up as its own, never undone.
    expect(laptop.line('Milk')).toContain('[muted:: true]');
    await pc.round();
    expect(pc.line('Milk')).toContain('[muted:: true]');
    expect(pc.line('Eggs')).toContain('[pinned:: true]');
  });

  it('the review’s 3: a list with a task Flint hasn’t saved (no ID) is never rewritten', async () => {
    const { device } = await devices();
    const pc = device();
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    // Another editor added a task with its own reminder and no ID yet.
    const typed = list(
      '- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n- [ ] Call [reminder:: 2026-03-11T09:00]\n',
    );
    laptop.local.files.set('Groceries', typed);
    const report = await laptop.round();
    expect(report.skipped).toEqual(['Groceries']);
    expect(laptop.local.files.get('Groceries')).toBe(typed);
  });

  it('the review’s 9: a write that meets a change waits; another device’s clear is never undone', async () => {
    const { device } = await devices();
    const pc = device();
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    laptop.local.refuse = 'Groceries';
    expect((await laptop.round()).skipped).toEqual(['Groceries']);
    await laptop.round();
    expect(laptop.line('Eggs')).toContain('[pinned:: true]');
    // The PC clears it; the laptop's next rounds take the clear, never put the pin back.
    pc.local.files.set('Groceries', list('- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n'));
    await pc.round();
    await laptop.round();
    await pc.round();
    expect(laptop.line('Eggs')).toBe('- [ ] Eggs [id:: eg01]');
    expect(pc.line('Eggs')).toBe('- [ ] Eggs [id:: eg01]');
  });

  it('a copy written by a newer Flint is never overwritten', async () => {
    const { cloud, id, device } = await devices();
    const pc = device();
    const newer = '{"flint":2,"space":"s-home1","tasks":{}}\n';
    cloud.writeNow(id, encodeUtf8(newer));
    pc.local.files.set('Groceries', list('- [ ] Eggs [pinned:: true] [id:: eg01]\n'));
    await expect(pc.round()).rejects.toBeInstanceOf(MineRoundError);
    expect(decodeUtf8(cloud.content(id) ?? new Uint8Array())).toBe(newer);
  });

  it('a device whose clock runs a day ahead doesn’t keep winning with its old change', async () => {
    const { device } = await devices();
    const pc = device(24 * 3600_000);
    const laptop = device();
    await pc.round();
    await laptop.round();
    pc.local.files.set(
      'Groceries',
      list('- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await pc.round();
    await laptop.round();
    expect(laptop.line('Eggs')).toContain('[pinned:: true]');
    // Unpinned later on the laptop: it wins, on both, however far the PC's clock is ahead.
    laptop.local.files.set('Groceries', list('- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n'));
    await laptop.round();
    await pc.round();
    await laptop.round();
    expect(pc.line('Eggs')).toBe('- [ ] Eggs [id:: eg01]');
    expect(laptop.line('Eggs')).toBe('- [ ] Eggs [id:: eg01]');
  });

  it('fuzzed: devices agree on every task’s fields after rounds, each the last change made', async () => {
    const step = fc.record({
      who: fc.integer({ min: 0, max: 2 }),
      task: fc.constantFrom('eg01', 'mi01'),
      pinned: fc.boolean(),
      muted: fc.boolean(),
      round: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
        const { device } = await devices();
        // One device's clock runs ahead (bounded by the upload); one behind would lose changes made
        // within its lag, as last-change-wins does (docs/04 §9).
        const all = [device(), device(), device(30_000)];
        for (const each of all) await each.round();
        /**
         * What each task's field should end as: the last change made, by anyone. Setting a field
         * to what the device shows already is no change (the device can't tell it from nothing).
         */
        const last = new Map<string, boolean>();
        for (const s of steps) {
          const who = all[s.who];
          if (!who) continue;
          // A device changes what it shows now (its own view after its last round).
          const line = who.line(s.task === 'eg01' ? 'Eggs' : 'Milk');
          const title = s.task === 'eg01' ? 'Eggs' : 'Milk';
          const fields = `${s.pinned ? ' [pinned:: true]' : ''}${s.muted ? ' [muted:: true]' : ''}`;
          const text = who.local.files.get('Groceries') ?? '';
          who.local.files.set(
            'Groceries',
            text.replace(line, `- [ ] ${title}${fields} [id:: ${s.task}]`),
          );
          if (line.includes('[pinned:: true]') !== s.pinned) last.set(`${s.task} pinned`, s.pinned);
          if (line.includes('[muted:: true]') !== s.muted) last.set(`${s.task} muted`, s.muted);
          // Rounds in between, or not: then a change waits on that device.
          await who.round();
          if (s.round) for (const each of all) await each.round();
        }
        for (let pass = 0; pass < 2; pass++) for (const each of all) await each.round();
        for (const [key, want] of last) {
          const [task, field] = key.split(' ');
          const title = task === 'eg01' ? 'Eggs' : 'Milk';
          for (const each of all) expect(each.line(title).includes(`[${field}:: true]`)).toBe(want);
        }
      }),
      { numRuns: Math.max(20, Math.floor(RUNS / 10)) },
    );
  }, 120_000);
});
