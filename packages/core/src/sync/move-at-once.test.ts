/**
 * SYNC-01 (D-197): moves, follows and syncs that land in the middle of each other, two moves at once
 * too, cut off anywhere: no word is lost and every PC ends at one place, with the same lists. (A task
 * may be there twice when it couldn't be told which copy was newer.) `ONLY=<run>` replays one.
 */
import { expect, it } from 'vitest';
import { CutPc, type Stop } from '../../test/cut-off-pcs.js';
import { numbers } from '../../test/several-lists.js';
import { FakeDrive } from './fake-drive.js';

type Where = 'google' | 'microsoft';
const RUNS = Number(process.env['FLINT_FUZZ_RUNS'] ?? 300);
const SEED = Number(process.env['FLINT_FUZZ_SEED'] ?? 1);
const NOTE = '---\nflint: 1\nid: n1\nmode: note\n---\none\n\ntwo\n\nthree\n';
const LIST = `---\nflint: 1\nid: k1\nmode: tasks\n---\n- [ ] Milk [id:: t1aaaa]\n- [ ] Eggs [id:: t2aaaa]\n- [ ] Bread [id:: t3aaaa]\n`;

const MODES = [
  'one place in use',
  'both places in use',
  'clocks hours apart',
  'both, and clocks hours apart',
];
it.each(MODES)(
  'moves, follows and syncs in the middle of each other: %s',
  async (mode) => {
    const [bothInUse, clocks] = [mode.startsWith('both'), mode.includes('clocks')];
    const bad: string[] = [];
    let mid = 0;
    const only = process.env['ONLY'];
    for (let run = 0; run < Math.ceil(RUNS / MODES.length); run++) {
      if (only !== undefined && run !== Number(only)) continue;
      const next = numbers(SEED * 7_919 + run);
      const below = (count: number): number => Math.floor(next() * count);
      const both = { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
      const at: Where = below(2) === 0 ? 'google' : 'microsoft';
      const pcs = ['A', 'B', 'C'].slice(0, 2 + below(2)).map((name) => {
        const pc = new CutPc(name, both[at]);
        pc.places = both;
        pc.state.provider = at;
        pc.saved = JSON.stringify(pc.state);
        return pc;
      });
      if (clocks) for (const pc of pcs) pc.skew = (below(7) - 3) * 3_600_000;
      if (bothInUse) {
        // One that uses the other place, with a list of its own.
        const there: Where = at === 'google' ? 'microsoft' : 'google';
        const pc = new CutPc('T', both[there]);
        pc.places = both;
        pc.state.provider = there;
        pc.saved = JSON.stringify(pc.state);
        pc.lists.set('n9', { name: 'Tablet', text: NOTE.replace('id: n1', 'id: n9') });
        pcs.push(pc);
      }
      pcs[0]?.lists.set('n1', { name: 'Trip', text: NOTE });
      pcs[0]?.lists.set('k1', { name: 'Groceries', text: LIST });
      for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
      const log: string[] = [];
      const typed: { id: string; word: string }[] = [];
      const active = new Set<CutPc>();
      /** Tasks added on their own line, and those taken out again after every PC had them. */
      const added: string[] = [];
      const removed: string[] = [];
      const remove = (pc: CutPc): boolean => {
        const all = added.filter(
          (each) =>
            !removed.includes(each) && pcs.every((other) => other.text('k1').includes(each)),
        );
        const which = all[below(all.length)];
        if (which === undefined) return false;
        pc.edit('k1', (text) =>
          text
            .split('\n')
            .filter((line) => !line.includes(which))
            .join('\n'),
        );
        removed.push(which);
        log.push(`${pc.device} removes ${which}`);
        return true;
      };
      const add = (pc: CutPc): void => {
        if (!pc.lists.has('k1')) return;
        const which = `add${added.length}z`;
        added.push(which);
        pc.edit(
          'k1',
          (text) =>
            `${text.trimEnd()}\n- [ ] ${which} [id:: a${String(added.length).padStart(4, '0')}]\n`,
        );
        log.push(`${pc.device} adds ${which}`);
      };
      const other = (pc: CutPc): Where => (pc.state.provider === 'google' ? 'microsoft' : 'google');
      const stop = (): Stop | null =>
        below(4) === 0
          ? { how: below(2) === 0 ? 'offline' : 'closed', at: 1 + below(60), after: below(2) === 0 }
          : null;
      const type = (pc: CutPc): void => {
        const word = `w${typed.length}x`;
        const id = below(2) === 0 ? 'n1' : 'k1';
        if (!pc.lists.has(id)) return;
        const place = id === 'n1' ? ['one', 'two', 'three'] : ['Milk', 'Eggs', 'Bread'];
        const where = place[below(3)] ?? '';
        pc.edit(id, (text) => text.replace(where, `${where} ${word}`));
        if (pc.text(id).includes(word)) typed.push({ id, word });
        log.push(`${pc.device} types ${word}`);
      };
      const act = async (pc: CutPc): Promise<void> => {
        if (active.has(pc)) return;
        active.add(pc);
        const what = below(10);
        const cut = stop();
        const kind = what < 6 ? 'sync' : what < 8 ? 'move' : 'follow';
        log.push(
          `${pc.device} ${kind} from ${pc.state.provider}${cut ? ` ${JSON.stringify(cut)}` : ''} {`,
        );
        const peers = pcs.filter((each) => each !== pc && !active.has(each));
        const peer = peers[below(peers.length)];
        if (peer && below(2) === 0) {
          const when = 1 + below(40);
          let steps = 0;
          pc.before = async (step) => {
            if (++steps !== when) return;
            pc.before = null;
            mid++;
            log.push(`  (at ${step})`);
            if (below(2) === 0) type(peer);
            await act(peer);
          };
        }
        let closed = false;
        try {
          if (kind === 'sync') await pc.sync(cut);
          else if (kind === 'move') await pc.move(other(pc), cut);
          else await pc.follow(other(pc), cut);
        } catch (error) {
          log.push(`  ${pc.device}: ${String(error)}`);
          closed = true;
        }
        pc.before = null;
        if (closed) pc.restart();
        log.push(`} ${pc.device} at ${pc.state.provider}`);
        active.delete(pc);
      };
      for (let step = 0; step < 24; step++) {
        for (const drive of [both.google, both.microsoft]) drive.clock += 200_000;
        const pc = pcs[below(pcs.length)] as CutPc;
        const kind = below(9);
        if (kind === 0) type(pc);
        else if (kind === 1) add(pc);
        else if (kind === 2) {
          if (!remove(pc)) add(pc);
        } else await act(pc);
      }
      for (let round = 0; round < 8; round++)
        for (const pc of pcs) {
          for (const drive of [both.google, both.microsoft]) drive.clock += 200_000;
          const tried = async (what: () => Promise<unknown>): Promise<void> => {
            await what().catch(() => pc.restart());
          };
          if (pc.state.moving) await tried(() => pc.move(pc.state.moving?.to.provider ?? 'google'));
          if ((await pc.sync()) === 'moved') await tried(() => pc.follow(other(pc)));
        }
      if (bothInUse)
        // All of them to one place in the end.
        for (let round = 0; round < 6; round++)
          for (const pc of pcs) {
            for (const drive of [both.google, both.microsoft]) drive.clock += 200_000;
            const tried = async (what: () => Promise<unknown>): Promise<void> => {
              await what().catch(() => pc.restart());
            };
            const { moving } = pc.state;
            if (moving) await tried(() => pc.move(moving.to.provider));
            if ((await pc.sync()) === 'moved') await tried(() => pc.follow(other(pc)));
            else if (pc.state.provider === 'google') await tried(() => pc.move('microsoft'));
          }
      for (let round = 0; round < 6; round++) for (const pc of pcs) await pc.sync();
      const why: string[] = [];
      for (const pc of pcs) {
        const says = await pc.sync();
        if (says !== 'synced') why.push(`${pc.device} says ${says}`);
        if (pc.state.notices.length > 0)
          why.push(`${pc.device} stopped ${pc.state.notices.join('+')}`);
      }
      if (new Set(pcs.map((pc) => pc.state.provider)).size !== 1) why.push('two places');
      for (const { id, word } of typed)
        for (const pc of pcs)
          if (!pc.text(id).includes(word)) why.push(`${word} lost on ${pc.device}`);
      for (const each of added)
        for (const pc of pcs) {
          // (A deleted one may come back: rarely, and in syncs without any move just as often.)
          if (!removed.includes(each) && !pc.text('k1').includes(each))
            why.push(`${each} lost on ${pc.device}`);
        }
      const ids = pcs[0]?.text('k1').match(/^- \[/gm)?.length;
      if (ids === undefined || ids < 3) why.push(`${ids} tasks`);
      if (why.length === 0 && new Set(pcs.map((pc) => pc.text('n1') + pc.text('k1'))).size !== 1)
        why.push('differ');
      if (only !== undefined)
        for (const pc of pcs)
          log.push(
            `${pc.device} says ${await pc.sync()} moving ${JSON.stringify(pc.state.moving ?? null)} follow: ${await pc
              .follow(other(pc))
              .then(
                () => 'ok',
                (e: Error) => {
                  pc.restart();
                  return e.message;
                },
              )}`,
          );
      if (only !== undefined)
        log.push(
          `google ${both.google.contents('meta').get('compat.json')}`,
          `onedrive ${both.microsoft.contents('meta').get('compat.json')} ${both.microsoft.names().join()}`,
          ...pcs.map((pc) => `${pc.device} ${pc.text('n1')}${pc.text('k1')}`),
          JSON.stringify(typed),
        );
      if (why.length > 0) bad.push(`run ${run}: ${why.join(', ')}\n${log.join('\n')}`);
    }
    const summary = bad.map((each) => each.split('\n')[0]);
    const shortest = [...bad].sort((x, y) => x.length - y.length).slice(0, 4);
    expect(summary.length, shortest.join('\n\n')).toBe(0);
    if (only === undefined) expect(mid).toBeGreaterThan(0);
  },
  300_000,
);
