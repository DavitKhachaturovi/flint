/**
 * SYNC-01 (D-197): what the review of moving your own lists found, each as a user would expect it: a
 * PC that was behind or late, places in use, two PCs at once, a move left half-way, clocks, folders.
 */
import { describe, expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { FakeDrive } from './fake-drive.js';
import type { RemoteFile } from './drive.js';
import { MoveError } from './move.js';

type Where = 'google' | 'microsoft';
const note = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${lines.join('\n')}\n`;
const task = (id: string, text: string): string => `- [ ] ${text} [id:: ${id}]`;
const list = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${lines.join('\n')}\n`;
const NOTE = note('n1', 'one', '', 'two', '', 'three');
const LIST = list('k1', task('t1', 'Milk'), task('t2', 'Eggs'));

function places() {
  return { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
}
function pcOf(name: string, both: ReturnType<typeof places>, at: Where = 'google'): CutPc {
  const pc = new CutPc(name, both[at]);
  pc.places = both;
  pc.state.provider = at;
  pc.saved = JSON.stringify(pc.state);
  return pc;
}
async function start(names: readonly string[], at: Where = 'google') {
  const both = places();
  const pcs = names.map((name) => pcOf(name, both, at));
  const [first] = pcs as [CutPc];
  first.lists.set('n1', { name: 'Trip', text: NOTE });
  first.lists.set('k1', { name: 'Groceries', text: LIST });
  for (let round = 0; round < 2; round++) for (const pc of pcs) await pc.sync();
  return { both, pcs };
}
async function settle(pcs: readonly CutPc[]): Promise<void> {
  for (let round = 0; round < 5; round++) for (const pc of pcs) await pc.sync();
}
/** Keeps only the newest `count` versions of each file, as the real places do. */
function prune(drive: FakeDrive, count: number): void {
  const real = drive.versions.bind(drive);
  drive.versions = (file: RemoteFile) => real(file).slice(-count);
}
const compat = (drive: FakeDrive) =>
  JSON.parse(drive.contents('meta').get('compat.json') ?? '{}') as Record<string, unknown>;

describe('a PC that was behind follows', () => {
  for (const from of ['microsoft', 'google'] as const)
    it(`${from}: its version is no longer listed there: others' edits stay`, async () => {
      const { both, pcs } = await start(['A', 'B'], from);
      const [a, b] = pcs as [CutPc, CutPc];
      prune(both[from], from === 'microsoft' ? 25 : 100);
      a.edit('k1', (text) => `${text}${task('t9', 'Bread')}\n`);
      for (let at = 0; at < (from === 'microsoft' ? 26 : 101); at++) {
        a.edit('n1', (text) => text.replace('two', `two\nline ${at}`));
        a.edit('k1', (text) => text.replace(/Eggs( \d+)?/, `Eggs ${at}`));
        await a.sync();
      }
      const wanted = [a.text('n1'), a.text('k1')];
      const to = from === 'google' ? 'microsoft' : 'google';
      await a.move(to);
      expect(await b.sync()).toBe('moved');
      await b.follow(to);
      await settle(pcs);
      expect([a.text('n1'), a.text('k1')]).toEqual(wanted);
    });

  it('the old copies were deleted by hand after the switch', async () => {
    const { both, pcs } = await start(['A', 'B'], 'microsoft');
    const [a, b] = pcs as [CutPc, CutPc];
    a.edit('n1', (text) => text.replace('two', 'two\nimportant from A'));
    await a.sync();
    await a.move('google');
    both.microsoft.trashInDrive('Trip');
    await b.follow('google');
    await settle(pcs);
    expect(a.text('n1')).toContain('important from A');
  });
});

describe('a late write at a place, the PC stays paused, the lists come back', () => {
  for (const edited of ['note', 'list'] as const)
    it(`${edited}`, async () => {
      const { pcs } = await start(['A', 'B']);
      const [a, b] = pcs as [CutPc, CutPc];
      const id = edited === 'note' ? 'n1' : 'k1';
      if (edited === 'note') b.edit('n1', (text) => text.replace('three', 'three\nlate from B'));
      else b.edit('k1', (text) => `${text}${task('t7', 'late from B')}\n`);
      b.before = async (step) => {
        if (step !== `drive update ${id}`) return;
        b.before = null;
        await a.move('microsoft');
      };
      await b.sync();
      expect(await b.sync()).toBe('moved');
      await a.sync();
      await a.move('google');
      await settle(pcs);
      expect(b.text(id)).toContain('late from B');
      expect(a.text(id)).toContain('late from B');
    });

  it('a list made late reaches the others', async () => {
    const { pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    b.lists.set('n3', { name: 'New', text: note('n3', 'new') });
    b.before = async (step) => {
      if (step !== 'drive create') return;
      b.before = null;
      await a.move('microsoft');
    };
    await b.sync();
    await a.sync();
    await a.move('google');
    await settle(pcs);
    expect(b.state.notices).toEqual([]);
    expect(a.text('n3')).toContain('new');
  });
});

describe('a place in use', () => {
  it('another PC whose first sync there was cut off keeps what only it has', async () => {
    const { both, pcs } = await start(['A']);
    const [a] = pcs as [CutPc];
    const other = pcOf('TABLET', both, 'microsoft');
    other.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
    other.lists.set('n1', { name: 'Trip', text: NOTE.replace('two', 'two\nonly on the tablet') });
    // Offline before its first sync got to compat.json, which is written last.
    const real = both.microsoft.create.bind(both.microsoft);
    both.microsoft.create = (...args) => {
      if (args[1] === 'meta') both.microsoft.offline = true;
      return real(...args);
    };
    expect(await other.sync()).toBe('offline');
    both.microsoft.create = real;
    both.microsoft.offline = false;
    expect([...both.microsoft.contents().keys()].sort()).toEqual(['Tablet', 'Trip']);
    expect(both.microsoft.contents('meta').size).toBe(0);
    await a.move('microsoft');
    await settle([a, other]);
    expect(other.text('n1')).toContain('only on the tablet');
    expect([...a.lists.keys()].sort()).toEqual(['k1', 'n1', 'n9']);
  });

  it('the mover is gone for good after the mark: another PC can finish or go along', async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    const other = pcOf('TABLET', both, 'microsoft');
    other.lists.set('n9', { name: 'Tablet', text: note('n9', 'tablet') });
    await other.sync();
    await a
      .move('microsoft', { how: 'closed', at: 'drive update compat.json', after: true })
      .catch(() => undefined);
    expect(compat(both.google)).toHaveProperty('moved');
    for (const drive of [both.google, both.microsoft]) drive.clock += 48 * 60 * 60_000;
    const follow = await b.follow('microsoft').then(
      () => 'ok',
      (error: Error) => error.message,
    );
    b.restart();
    const move = await b.move('microsoft').then(
      () => 'ok',
      (error: Error) => error.message,
    );
    expect([follow, move]).toContain('ok');
  });
});

describe('takeover, races, clocks', () => {
  for (const to of ['microsoft', 'google'] as const)
    it(`to ${to}: the copying takes more than an hour, another PC takes over, both finish`, async () => {
      const from = to === 'google' ? 'microsoft' : 'google';
      const { both, pcs } = await start(['A', 'B', 'C'], from);
      const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
      const errors: string[] = [];
      let once = false;
      const tick = (ms: number): void => {
        for (const drive of [both.google, both.microsoft]) drive.clock += ms;
      };
      a.before = async (step) => {
        if (once || step !== 'drive create' || both[to].contents().size === 0) return;
        once = true;
        tick(61 * 60_000);
        await b.move(to).catch((error: Error) => errors.push(`B ${error.message}`));
        b.edit('k1', () => list('k1', task('t2', 'Eggs twelve')));
        b.edit('n1', (text) => text.replace('one', 'one from B'));
        await b.sync();
        tick(5_000);
      };
      await a.move(to).catch((error: Error) => errors.push(`A ${error.message}`));
      a.before = null;
      a.restart();
      expect(once).toBe(true);
      for (let round = 0; round < 4; round++)
        for (const pc of pcs) {
          if (pc.state.moving) await pc.move(to).catch(() => pc.restart());
          if ((await pc.sync()) === 'moved') await pc.follow(to).catch(() => pc.restart());
        }
      await settle(pcs);
      expect(pcs.map((pc) => pc.state.provider)).toEqual([to, to, to]);
      expect(b.text('k1')).toBe(list('k1', task('t2', 'Eggs twelve')));
      expect(c.text('n1')).toBe(NOTE.replace('one', 'one from B'));
    });

  for (const to of ['microsoft', 'google'] as const)
    it(`to ${to}: two PCs switch at the same moment, any interleaving`, async () => {
      const from = to === 'google' ? 'microsoft' : 'google';
      const bad: string[] = [];
      for (let at = 1; at < 90; at++) {
        const s = await start(['A', 'B', 'C'], from);
        const [x, y, z] = s.pcs as [CutPc, CutPc, CutPc];
        z.edit('k1', (text) => text.replace('Milk', 'Milk from C'));
        let steps = 0;
        let other: Promise<unknown> | null = null;
        const errors: string[] = [];
        const wait = async (): Promise<void> => {
          for (let tick = 0; tick < 6; tick++) await Promise.resolve();
        };
        x.before = async () => {
          if (++steps === at) other = y.move(to).catch((e: Error) => errors.push(`B ${e.message}`));
          await wait();
        };
        y.before = wait;
        await x.move(to).catch((e: Error) => errors.push(`A ${e.message}`));
        await (other as Promise<unknown> | null);
        x.before = y.before = null;
        for (const pc of [x, y]) pc.restart();
        const pcs = [x, y, z];
        for (let round = 0; round < 6; round++)
          for (const pc of pcs) {
            for (const drive of [s.both.google, s.both.microsoft]) drive.clock += 200_000;
            if (pc.state.moving) await pc.move(to).catch(() => pc.restart());
            if ((await pc.sync()) === 'moved') await pc.follow(to).catch(() => pc.restart());
          }
        await settle(pcs);
        const wanted = LIST.replace('Milk', 'Milk from C');
        const where = pcs.map((pc) => pc.state.provider).join('/');
        if (
          new Set(pcs.map((pc) => pc.state.provider)).size > 1 ||
          pcs.some((pc) => pc.text('k1') !== wanted)
        )
          bad.push(
            `${at}: ${where} [${errors.join(', ')}] ${s.both[to].names().join('|')} C: ${z.text('k1').split('---')[2]}`,
          );
      }
      expect(bad.length).toBe(0);
    });

  for (const cut of [false, true])
    it(`another PC moves them all while this one is about to${cut ? ', then goes offline' : ''}`, async () => {
      const bad: string[] = [];
      for (let at = 1; at < 40; at++) {
        const s = await start(['A', 'B', 'C']);
        const [a, b, c] = s.pcs as [CutPc, CutPc, CutPc];
        c.edit('k1', (text) => text.replace('Milk', 'Milk from C'));
        let steps = 0;
        let during = '';
        a.before = async (step) => {
          if (++steps !== at) return;
          a.before = null;
          during = step;
          await b.move('microsoft').catch((error: Error) => (during += ` (B ${error.message})`));
          if (b.state.provider !== 'microsoft') return;
          b.edit('n1', (text) => text.replace('one', 'one from B'));
          await b.sync();
        };
        const mine = await a
          .move('microsoft', cut ? { how: 'offline', at: at + 1, after: true } : null)
          .then(
            () => 'ok',
            (error: Error) => error.message,
          );
        a.before = null;
        const typed = b.text('n1').includes('from B');
        a.restart();
        for (let round = 0; round < 6; round++)
          for (const pc of s.pcs) {
            if (pc.state.moving) await pc.move('microsoft').catch(() => pc.restart());
            if ((await pc.sync()) === 'moved')
              await pc.follow('microsoft').catch(() => pc.restart());
          }
        await settle(s.pcs);
        const why = s.pcs.flatMap((pc) => [
          ...(pc.state.provider === 'microsoft' ? [] : [`${pc.device} still at google`]),
          ...(pc.text('k1') === LIST.replace('Milk', 'Milk from C')
            ? []
            : [`${pc.device}: ${pc.text('k1').split('---')[2]?.trim()}`]),
          ...(!typed || pc.text('n1').includes('from B') ? [] : [`B's edit lost on ${pc.device}`]),
          ...(pc.state.notices.length === 0
            ? []
            : [`${pc.device} stopped ${pc.state.notices.join()}`]),
        ]);
        if (why.length > 0) bad.push(`step ${at} (${during}) A: ${mine}: ${why.join('; ')}`);
      }
      expect(bad.length).toBe(0);
    });

  it('the clock was set back between the mark and the end', async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    a.before = (step) => {
      if (step === 'drive update compat.json' && both.microsoft.contents().size === 2)
        for (const drive of [both.google, both.microsoft]) drive.clock -= 10_000;
      return Promise.resolve();
    };
    await a.move('microsoft');
    a.before = null;
    await b.sync();
    await b.follow('microsoft');
    expect(b.state.provider).toBe('microsoft');
  });

  it('a move left after its mark, finished by another PC, the lists back since', async () => {
    const { both, pcs } = await start(['A', 'B']);
    const [a, b] = pcs as [CutPc, CutPc];
    let marked = false;
    a.before = (step) => {
      marked ||= compat(both.google)['moved'] !== undefined;
      return marked && step.startsWith('drive')
        ? Promise.reject(new Error('closed'))
        : Promise.resolve();
    };
    await a.move('microsoft').catch(() => undefined);
    a.before = null;
    a.saved = JSON.stringify(a.state);
    a.restart();
    for (const drive of [both.google, both.microsoft]) drive.clock += 2 * 60 * 60_000;
    await b.move('microsoft');
    await b.sync();
    await b.move('google');
    b.edit('n1', (text) => text.replace('one', 'one later'));
    await b.sync();
    // A starts again: its move goes on by itself (`resumeMove`).
    await a.move('microsoft').catch(() => a.restart());
    expect(a.state.provider).toBe('google');
  });
});

describe('folders', () => {
  it('the new folder was deleted after a move that failed: switching works again', async () => {
    const { both, pcs } = await start(['A'], 'microsoft');
    const [a] = pcs as [CutPc];
    both.google.quota = 200;
    await a.move('google').catch(() => undefined);
    const folder = a.state.moving?.folderId ?? '';
    both.google.trashFolder(folder);
    both.google.quota = Number.POSITIVE_INFINITY;
    await a.cancel('google');
    await a.move('google');
    expect(a.state.provider).toBe('google');
    expect(both.google.contents().size).toBe(2);
  });

  it('the new folder was renamed in Google Drive before the other PC followed', async () => {
    const { both, pcs } = await start(['A', 'B'], 'microsoft');
    const [a, b] = pcs as [CutPc, CutPc];
    await a.move('google');
    both.google.renameFolder(a.state.folderId ?? '', 'Notes');
    await b.sync();
    await b.follow('google');
    expect(b.state.folderPath).toContain('Notes');
    expect(b.state.folderId).toBe(a.state.folderId);
  });
});

describe('stopped while following', () => {
  it('a list deleted there and edited here, cut off at any step: once, whole', async () => {
    const bad: string[] = [];
    for (const after of [false, true])
      for (let at = 1; at <= 40; at++) {
        const { pcs } = await start(['A', 'B']);
        const [a, b] = pcs as [CutPc, CutPc];
        const more = list('k1', task('t1', 'Milk'), task('t2', 'Eggs'), task('t3', 'Tea'));
        a.edit('k1', () => more);
        await a.sync();
        a.leave('k1', 'deleted');
        b.edit('k1', (text) => text.replace('Eggs', 'Eggs ten'));
        await a.move('microsoft');
        await b.sync();
        await b.follow('microsoft', { how: 'closed', at, after }).catch(() => undefined);
        b.restart();
        for (let round = 0; round < 3 && b.state.provider === 'google'; round++)
          await b.follow('microsoft').catch(() => b.restart());
        await settle(pcs);
        const wanted = more.replace('Eggs', 'Eggs ten');
        if (a.text('k1') !== wanted) bad.push(`${after} ${at}: ${a.text('k1').split('---')[2]}`);
      }
    expect(bad).toEqual([]);
  });
});

describe('what a late or replaced write leaves', () => {
  it("the PC that takes a move over had replaced another PC's edit", async () => {
    const { both, pcs } = await start(['A', 'B', 'C']);
    const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
    // C's write lands under B's; B is closed before it looks.
    c.edit('n1', (text) => text.replace('three', 'three\nfrom C'));
    b.edit('n1', (text) => text.replace('one', 'from B\none'));
    both.google.gap = async (_file, device) => {
      if (device !== 'B') return;
      both.google.gap = null;
      await c.sync();
    };
    await b.sync({ how: 'closed', at: 'drive update n1', after: true });
    both.google.gap = null;
    // A begins to move, marks the old place, and is gone.
    let marked = false;
    a.before = (step) => {
      marked ||= compat(both.google)['moved'] !== undefined;
      return marked && step.startsWith('drive')
        ? Promise.reject(new Error('closed'))
        : Promise.resolve();
    };
    await a.move('microsoft').catch(() => undefined);
    a.before = null;
    for (const drive of [both.google, both.microsoft]) drive.clock += 2 * 60 * 60_000;
    await b.move('microsoft');
    expect(await c.sync()).toBe('moved');
    await c.follow('microsoft');
    await settle([b, c]);
    expect(c.text('n1')).toContain('from B');
    expect(c.text('n1')).toContain('from C');
  });

  for (const behind of [0, 1])
    it(`follows while Drive's version list lags by ${behind}: what its write replaced stays`, async () => {
      const { both, pcs } = await start(['A', 'B', 'C']);
      const [a, b, c] = pcs as [CutPc, CutPc, CutPc];
      c.edit('n1', (text) => text.replace('three', 'three\nfrom C'));
      b.edit('n1', (text) => text.replace('one', 'from B\none'));
      both.google.gap = async (_file, device) => {
        if (device !== 'B') return;
        both.google.gap = null;
        await c.sync();
      };
      await b.sync({ how: 'closed', at: 'drive update n1', after: true });
      both.google.gap = null;
      await a.move('microsoft');
      both.google.behind = behind;
      expect(await b.sync()).toBe('moved');
      // It waits until it can be told what its write replaced.
      if (behind > 0) await expect(b.follow('microsoft')).rejects.toBeInstanceOf(MoveError);
      both.google.behind = 0;
      if (b.state.provider === 'google') await b.follow('microsoft');
      expect(await c.sync()).toBe('moved');
      await c.follow('microsoft');
      await settle(pcs);
      expect(c.text('n1')).toContain('from B');
      expect(c.text('n1')).toContain('from C');
    });
});
