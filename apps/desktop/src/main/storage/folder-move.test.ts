import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  open,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFolder } from './folder-change.js';
import {
  copyForMove,
  finishMove,
  KEPT_COPY,
  MOVE_FOLDER,
  moveMessage,
  type MoveOutcome,
} from './folder-move.js';

/** DATA-07, D-209: a move of the Flint folder, stopped at every step it takes on disk. */
let base = '';
let from = '';
let to = '';
let record = '';
/** The setting: which folder Flint uses. */
let used = '';

const LIST = (id: string, text: string): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n- [ ] ${text} [id:: ${id}t]\n`;

async function fill(): Promise<void> {
  await mkdir(join(from, '.flint', 'tmp'), { recursive: true });
  await mkdir(join(from, 'attachments'), { recursive: true });
  await mkdir(join(from, 'Spaces', 'Home'), { recursive: true });
  await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'One'));
  await writeFile(join(from, 'Work.md'), LIST('work', 'Two'));
  await writeFile(join(from, 'attachments', 'shot.png'), Buffer.from([1, 2, 3, 4]));
  await writeFile(join(from, '.flint', 'meta.json'), '{}');
  await writeFile(join(from, '.flint', 'tmp', 'half.tmp'), 'scratch');
  await writeFile(join(from, 'Spaces', 'Home', 'Plan.md'), LIST('plan', 'Three'));
}

/** Everything in a folder, by path; Flint's scratch left out. */
async function all(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      const path = join(at, entry.name);
      const name = relative(folder, path).replace(/\\/g, '/');
      if (name === '.flint/tmp') continue;
      if (entry.isDirectory()) await walk(path);
      else files[name] = await readFile(path, 'latin1');
    }
  };
  await walk(folder);
  return files;
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'flint-move-'));
  from = join(base, 'Flint');
  to = join(base, 'New', 'Flint');
  record = join(base, 'app', 'folder-move.json');
  used = from;
  await fill();
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
});

const commit = (folder: string): Promise<void> => {
  used = folder;
  return Promise.resolve();
};
const finish = (step?: (what: string) => Promise<void>): Promise<MoveOutcome | null> =>
  finishMove(used, commit, { record, ...(step && { step, sideBySide: 1 }) });

/** Stops for good before the `at`th step, as a power cut does: nothing after it runs. */
function cutAt(at: number): { step: (what: string) => Promise<void>; cut: Promise<string> } {
  let count = 0;
  let tell: (what: string) => void = () => undefined;
  const cut = new Promise<string>((resolve) => (tell = resolve));
  return {
    cut,
    step: (what) => {
      if (count++ !== at) return Promise.resolve();
      tell(what);
      return new Promise(() => undefined);
    },
  };
}

/** What Flint and other programs do to the old folder between the copy and the next start. */
async function goOn(): Promise<void> {
  await writeFile(join(from, 'Work.md'), LIST('work', 'Two, typed as it moved'));
  await writeFile(join(from, 'New note.md'), LIST('note', 'Captured'));
  await writeFile(join(from, '.flint', 'today.json'), '{"order":[]}');
  await rm(join(from, 'attachments', 'shot.png'));
  await writeFile(join(from, 'attachments', 'later.png'), Buffer.from([9, 9]));
}

/** The new folder is used and whole, or not used and never taken for a Flint folder. */
async function sound(why: string): Promise<void> {
  const old = await all(from);
  if (used === to) {
    expect(await all(to), why).toEqual(old);
    return;
  }
  const check = await checkFolder(to, from, {});
  expect([check.state, why]).not.toEqual(['flint', why]);
  // Moving there again is possible, and whole.
  const again = await copyForMove(from, to, { record });
  expect(again.ok, `${why}: ${JSON.stringify(again)}`).toBe(true);
  expect(await finish(), why).toEqual({ moved: true, from, to });
  expect(await all(to), why).toEqual(old);
}

describe('moving the Flint folder (DATA-07, D-209)', { timeout: 60_000 }, () => {
  it('everything goes, what was saved meanwhile too; the old folder stays; nothing is left over', async () => {
    const copied = await copyForMove(from, to, { record });
    expect(copied).toEqual({ ok: true, files: 5 });
    // Until the next start: no Flint folder there, and the old one in use.
    expect((await checkFolder(to, from, {})).state).toBe('empty');
    await goOn();
    const old = await all(from);
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(used).toBe(to);
    expect(await all(to)).toEqual(old);
    expect(await all(from)).toEqual(old);
    expect(Object.keys(old).sort()).toEqual([
      '.flint/meta.json',
      '.flint/today.json',
      'Inbox.md',
      'New note.md',
      'Spaces/Home/Plan.md',
      'Work.md',
      'attachments/later.png',
    ]);
    expect(await readdir(to)).not.toContain(MOVE_FOLDER);
    // Nothing more to do at the start after.
    expect(await finish()).toBeNull();
  });

  it('cut off at every step of the copy: the next start takes it back or finishes it', async () => {
    let steps = 0;
    await copyForMove(from, to, { record, sideBySide: 1, step: () => void steps++ });
    expect(steps).toBeGreaterThan(8);
    for (let at = 0; at < steps; at++) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      const { step, cut } = cutAt(at);
      void copyForMove(from, to, { record, sideBySide: 1, step });
      const what = await cut;
      await goOn();
      const old = await all(from);
      const outcome = await finish();
      // Cut off before the copy was recorded: never moved half.
      if (outcome) expect(outcome.moved, what).toBe(false);
      expect(await all(from), what).toEqual(old);
      await sound(`copy, before "${what}"`);
    }
  });

  it('cut off at every step of the next start, and at the start after that', async () => {
    const whole = async (): Promise<number> => {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await goOn();
      return 0;
    };
    let steps = await whole();
    await finish(() => {
      steps++;
      return Promise.resolve();
    });
    expect(steps).toBeGreaterThan(12);
    for (let at = 0; at < steps; at++) {
      for (const twice of [false, true]) {
        await whole();
        const first = cutAt(at);
        void finish(first.step);
        const what = await first.cut;
        // Still only one of the two in use, and it is whole.
        if (used === to) expect(await all(from), what).toEqual(without(await all(to)));
        if (twice) {
          const second = cutAt(Math.floor(at / 2));
          await Promise.race([second.cut, finish(second.step)]);
        }
        const old = await all(from);
        const outcome = await finish();
        // (Null: the cut start had already done all but forget it.)
        if (outcome) expect(outcome, what).toEqual({ moved: true, from, to });
        expect(used, what).toBe(to);
        expect(await all(to), what).toEqual(old);
        expect(await readdir(to), what).not.toContain(MOVE_FOLDER);
      }
    }
  });

  it('a file of the new folder’s own is never touched, also when it comes in the meantime', async () => {
    await mkdir(to, { recursive: true });
    await writeFile(join(to, 'mine.txt'), 'mine');
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await writeFile(join(to, 'Work.md'), 'also mine');
    expect(await finish()).toEqual({ moved: false, to, problem: '“Work.md” is already there' });
    expect(used).toBe(from);
    expect(await all(to)).toEqual({ 'mine.txt': 'mine', 'Work.md': 'also mine' });
  });

  it('a file held by another program: waited for at the next start, or the move is off and says which', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await writeFile(join(from, 'Work.md'), LIST('work', 'Changed'));
    // Windows: a name in the copy's place that can't be replaced.
    const held = join(to, MOVE_FOLDER, 'copy', 'Work.md');
    await rm(held);
    await mkdir(join(held, 'in the way'), { recursive: true });
    const outcome = await finish();
    expect(outcome).toMatchObject({ moved: false });
    expect((outcome as { problem: string }).problem).toContain('“Work.md”');
    expect(used).toBe(from);
    expect(await readdir(join(base, 'New')).catch(() => [])).toEqual([]);
  });

  it('the setting can’t be written: the new folder is emptied again, the old one stays', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    const outcome = await finishMove(used, () => Promise.reject(new Error('refused')), { record });
    expect(outcome).toMatchObject({ moved: false });
    expect(await readdir(join(base, 'New')).catch(() => [])).toEqual([]);
    expect(await finish()).toBeNull();
  });

  it('the new drive is gone, or the old folder: nothing is lost or taken away', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await rename(join(base, 'New'), join(base, 'Unplugged'));
    expect(await finish()).toEqual({ moved: false, to, problem: 'the new folder isn’t there' });
    expect(await finish()).toBeNull();
    // Back again: known as unfinished, not as a Flint folder; a new move takes its place.
    await rename(join(base, 'Unplugged'), join(base, 'New'));
    await sound('the drive is back');

    used = from;
    await rm(to, { recursive: true });
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await rename(from, join(base, 'Away'));
    expect(await finish()).toEqual({ moved: false, to, problem: 'the old folder can’t be read' });
    // The copy stays: it may be all there is.
    expect(await readdir(join(to, MOVE_FOLDER, 'copy'))).toContain('Work.md');
  });

  it('half placed, and the record of it lost: the folder is known as unfinished', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    const names: string[] = [];
    const seen = new Promise<void>((resolve) => {
      void finish((what) => {
        if (what.startsWith('place ')) names.push(what);
        if (names.length < 3) return Promise.resolve();
        resolve();
        return new Promise(() => undefined);
      });
    });
    await seen;
    await rm(record);
    const check = await checkFolder(to, from, {});
    expect(check.state).not.toBe('flint');
    expect(check.refused).toMatch(/unfinished|cut off/);
  });

  it('write-protected and empty files go along; a name like Flint’s own that isn’t is left alone', async () => {
    await writeFile(join(from, 'Empty.md'), '');
    await writeFile(join(from, 'Fixed.md'), 'fixed');
    await chmod(join(from, 'Fixed.md'), 0o444);
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
    await chmod(join(from, 'Fixed.md'), 0o666);
    await chmod(join(to, 'Fixed.md'), 0o666);
    const other = join(base, 'Other');
    await mkdir(join(other, MOVE_FOLDER), { recursive: true });
    await writeFile(join(other, MOVE_FOLDER, 'notes.txt'), 'not Flint’s');
    expect(await copyForMove(from, other, { record })).toEqual({
      ok: false,
      problem: `“${MOVE_FOLDER}” is already there`,
    });
    expect(await readFile(join(other, MOVE_FOLDER, 'notes.txt'), 'utf8')).toBe('not Flint’s');
  });
});

/** Stops the next start for good just before the step named `what`. */
async function stopBefore(what: string): Promise<void> {
  await new Promise<void>((resolve) => {
    void finish((step) => {
      if (step !== what) return Promise.resolve();
      resolve();
      return new Promise(() => undefined);
    });
  });
}

describe('what the review found (D-209)', { timeout: 60_000 }, () => {
  const copyOf = (...names: string[]): string => join(to, MOVE_FOLDER, 'copy', ...names);

  it('1: a power cut keeps the setting but not the last names put in place: they are, at the next start', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await stopBefore('use the new folder');
    // The setting reached the disk, two of the renames didn't.
    used = to;
    await mkdir(copyOf(), { recursive: true });
    await rename(join(to, 'Work.md'), copyOf('Work.md'));
    await rename(join(to, 'attachments'), copyOf('attachments'));
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
    expect(await readdir(to)).not.toContain(MOVE_FOLDER);
  });

  it('1: the setting changed by hand after the copy: the move is finished, never the copy deleted', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await goOn();
    used = to;
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });

  it('2: cut off with the names in place, then something put or changed there: left alone, and said', async () => {
    for (const change of ['added', 'edited'] as const) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await stopBefore('use the new folder');
      if (change === 'added') await writeFile(join(to, 'attachments', 'mine.png'), 'mine');
      else await writeFile(join(to, 'Work.md'), 'edited there');
      const now = await all(to);
      expect(await finish(), change).toEqual({
        moved: false,
        to,
        problem: 'something was changed in the new folder meanwhile',
      });
      expect(used, change).toBe(from);
      expect(await all(to), change).toEqual(now);
      // Not a Flint folder to open: the setting was never written.
      expect((await checkFolder(to, from, {})).refused, change).toMatch(/cut off/);
      expect(await finish(), change).toBeNull();
    }
  });

  it('3: remains of an earlier move in the folder in use neither stop a move nor stay', async () => {
    await mkdir(join(from, MOVE_FOLDER));
    await writeFile(join(from, MOVE_FOLDER, 'flint-move.json'), '{}');
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await readdir(to)).not.toContain(MOVE_FOLDER);
    // An ordinary start takes them away; one with files in it is no remains.
    used = from;
    expect(await finish()).toBeNull();
    expect(await readdir(from)).not.toContain(MOVE_FOLDER);
    await mkdir(join(from, MOVE_FOLDER, 'copy'), { recursive: true });
    await writeFile(join(from, MOVE_FOLDER, 'flint-move.json'), '{}');
    await writeFile(join(from, MOVE_FOLDER, 'copy', 'Work.md'), 'only here');
    expect(await finish()).toBeNull();
    expect(await readFile(join(from, MOVE_FOLDER, 'copy', 'Work.md'), 'utf8')).toBe('only here');
  });

  it('4: the old drive away at one start: the move goes on at the next; another folder of that name is not it', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await rename(from, join(base, 'Away'));
    expect(await finish()).toMatchObject({ moved: false, problem: 'the old folder can’t be read' });
    await rename(join(base, 'Away'), from);
    await goOn();
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });

  it('A: the old folder emptied, or made anew under its name: the copy is never thrown away', async () => {
    for (const how of ['emptied', 'made anew', 'made anew while away', 'cut off while placing']) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      const whole = await all(from);
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      if (how === 'cut off while placing') await stopBefore('use the new folder');
      if (how === 'made anew while away') {
        await rename(from, join(base, 'Away'));
        expect(await finish(), how).toMatchObject({ moved: false });
      } else await rm(from, { recursive: true });
      // At once: Windows gives a folder made again soon its old creation time.
      await mkdir(join(from, '.flint'), { recursive: true });
      if (how !== 'emptied') {
        await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'New'));
        await writeFile(join(from, '.flint', 'meta.json'), '{"new":1}');
      }
      const kept = join(to, KEPT_COPY);
      expect(await finish(), how).toEqual({
        moved: false,
        to,
        problem: `the old folder isn’t the same any more. A copy of it as it was is in ${kept}`,
      });
      expect(used, how).toBe(from);
      expect(await all(kept), how).toEqual(whole);
      expect(await readdir(to), how).toEqual([KEPT_COPY]);
      expect(await finish(), how).toBeNull();
      // Nor by another move to the same place.
      expect((await copyForMove(from, to, { record })).ok, how).toBe(true);
      expect(await finish(), how).toMatchObject({ moved: true });
      expect(await all(kept), how).toEqual(whole);
    }
  });

  it('A: a small folder in which everything changed meanwhile is still the same one', async () => {
    for (const name of ['Work.md', 'attachments', 'Spaces', '.flint'])
      await rm(join(from, name), { recursive: true });
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'One, and typed on'));
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });

  it('A: the old drive goes away while the next start is at work: nothing is thrown away', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await writeFile(join(from, 'New.md'), LIST('new', 'Meanwhile'));
    const gone = await finish(async (step) => {
      if (step === 'catch up New.md') await rename(from, join(base, 'Away'));
    });
    expect(gone).toMatchObject({ moved: false });
    expect(Object.keys(await all(copyOf()))).toContain('Work.md');
    await rename(join(base, 'Away'), from);
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });

  it('third look 1: the old folder lost, then moved to the same place (or another) again: the copy is kept', async () => {
    for (const again of ['the same', 'another']) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      const whole = await all(from);
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await rm(from, { recursive: true });
      expect(await finish()).toMatchObject({ moved: false });
      await mkdir(from);
      await writeFile(join(from, 'Inbox.md'), '---\nflint: 1\nid: inbox\nmode: tasks\n---\n');
      const target = again === 'the same' ? to : join(base, 'Other');
      expect((await copyForMove(from, target, { record })).ok).toBe(true);
      expect(await finish()).toMatchObject({ moved: true });
      expect(await all(join(to, KEPT_COPY)), again).toEqual(whole);
    }
  });

  it('fourth look 1: an earlier copy that can’t be put aside is left alone, whatever fails', async () => {
    for (const how of ['held', 'the folder in use can’t be read', 'the record can’t be written']) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      const whole = await all(from);
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await rm(from, { recursive: true });
      expect(await finish(), how).toMatchObject({ moved: false });
      if (how !== 'the folder in use can’t be read') {
        await mkdir(from);
        await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'New'));
      }
      const held = how === 'held' ? await open(copyOf('attachments', 'shot.png')) : null;
      try {
        const again = await copyForMove(from, to, {
          record,
          step: (step) =>
            how === 'the record can’t be written' && step === 'keep the copy'
              ? Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' }))
              : Promise.resolve(),
        });
        expect(again.ok, how).toBe(false);
      } finally {
        await held?.close();
      }
      const left = { ...(await all(copyOf())), ...(await all(join(to, KEPT_COPY))) };
      expect(left, how).toEqual(whole);
    }
  });

  it('fourth look 2: moved elsewhere while an earlier move is half in place: no half folder passes for a whole one', async () => {
    for (const how of ['untouched', 'something added there']) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await stopBefore('place Work.md');
      if (how !== 'untouched') await writeFile(join(to, 'Mine.md'), 'mine');
      if (how !== 'untouched') await writeFile(join(to, 'Inbox.md'), 'mine, too');
      const third = join(base, 'Third');
      expect((await copyForMove(from, third, { record })).ok, how).toBe(true);
      if (how === 'untouched') expect(await readdir(to).catch(() => []), how).toEqual([]);
      else {
        expect((await checkFolder(to, from, {})).refused, how).toMatch(/cut off/);
        expect(await readFile(join(to, 'Inbox.md'), 'utf8')).toBe('mine, too');
      }
      expect(await finish(), how).toEqual({ moved: true, from, to: third });
      expect(await all(third), how).toEqual(await all(from));
    }
  });

  it('third look 3: a small folder made anew with files of the same names is another one', async () => {
    await rm(join(from, 'attachments'), { recursive: true });
    await rm(join(from, 'Spaces'), { recursive: true });
    for (const name of ['a.json', 'b.json']) await writeFile(join(from, '.flint', name), '{}');
    const whole = await all(from);
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await rm(join(from, 'Work.md'));
    await writeFile(join(from, 'Inbox.md'), '---\nflint: 1\nid: inbox\nmode: tasks\n---\n');
    expect(await finish()).toMatchObject({ moved: false });
    expect(await all(join(to, KEPT_COPY))).toEqual(whole);
  });

  it('third look 3: a new folder with an empty Inbox, and its first task: the same one', async () => {
    for (const name of ['Work.md', 'attachments', 'Spaces'])
      await rm(join(from, name), { recursive: true });
    await writeFile(join(from, 'Inbox.md'), '---\nflint: 1\nid: inbox\nmode: tasks\n---\n');
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'First'));
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });

  it('third look 4: cut off as the copy is kept: said at the next start, and the old folder stays in use', async () => {
    for (const stop of ['keep the copy', 'the copy is kept']) {
      await rm(base, { recursive: true, force: true, maxRetries: 5 });
      used = from;
      await fill();
      const whole = await all(from);
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await rm(from, { recursive: true });
      await mkdir(from);
      await writeFile(join(from, 'Inbox.md'), LIST('inbox', 'New'));
      await stopBefore(stop);
      const kept = join(to, KEPT_COPY);
      expect(await finish(), stop).toEqual({
        moved: false,
        to,
        problem: `the old folder isn’t the same any more. A copy of it as it was is in ${kept}`,
      });
      expect(await all(kept), stop).toEqual(whole);
      expect(used, stop).toBe(from);
      expect(await finish(), stop).toBeNull();
    }
  });

  it('third look: a copy cut off in the middle is said to be unfinished', async () => {
    await new Promise<void>((resolve) => {
      void copyForMove(from, to, {
        record,
        sideBySide: 1,
        step: (step) => {
          if (step !== 'copy Work.md') return Promise.resolve();
          resolve();
          return new Promise(() => undefined);
        },
      });
    });
    await rm(from, { recursive: true });
    await mkdir(from);
    expect(await finish()).toEqual({
      moved: false,
      to,
      problem: `the old folder isn’t the same any more. An unfinished copy of it is in ${join(to, KEPT_COPY)}`,
    });
  });

  it('C: after a power cut a file held there: the old folder is used, and the move goes on later', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await stopBefore('use the new folder');
    used = to;
    await mkdir(copyOf(), { recursive: true });
    await rename(join(to, 'attachments'), copyOf('attachments'));
    const held = await open(copyOf('attachments', 'shot.png'));
    try {
      expect(await finish()).toMatchObject({ moved: false });
      expect(used).toBe(from);
    } finally {
      await held.close();
    }
    await writeFile(join(from, 'Work.md'), LIST('work', 'Typed in the old one'));
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(used).toBe(to);
    expect(await all(to)).toEqual(await all(from));
  });

  it('C: a name taken in the new folder by then: said, and the file is kept', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await stopBefore('use the new folder');
    used = to;
    await mkdir(copyOf(), { recursive: true });
    await rename(join(to, 'Work.md'), copyOf('Work.md'));
    await writeFile(join(to, 'Work.md'), 'another');
    expect(await finish()).toEqual({ moved: true, from, to, left: ['Work.md'] });
    expect(await readFile(join(to, 'Work.md'), 'utf8')).toBe('another');
    expect(await readFile(copyOf('Work.md'), 'utf8')).toBe(LIST('work', 'Two'));
    // The folder is a whole one, and later starts and moves leave the kept file alone.
    expect((await checkFolder(to, from, {})).refused ?? null).toBeNull();
    expect(await finish()).toBeNull();
    expect(await finish()).toBeNull();
    expect(await readFile(copyOf('Work.md'), 'utf8')).toBe(LIST('work', 'Two'));
    const third = join(base, 'Third');
    expect((await copyForMove(to, third, { record })).ok).toBe(true);
    expect(await finish()).toMatchObject({ moved: true });
    expect(await readFile(copyOf('Work.md'), 'utf8')).toBe(LIST('work', 'Two'));
    // Emptied by the user but for that, and moved to once more.
    for (const name of await readdir(to))
      if (name !== MOVE_FOLDER) await rm(join(to, name), { recursive: true });
    expect((await copyForMove(third, to, { record })).ok).toBe(true);
    expect(await finish()).toMatchObject({ moved: true });
    expect(await readFile(join(to, KEPT_COPY, 'Work.md'), 'utf8')).toBe(LIST('work', 'Two'));
  });

  it('C: held after a power cut with the old folder gone: never said to be taken, placed at a later start', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    const whole = await all(from);
    await stopBefore('use the new folder');
    used = to;
    await mkdir(copyOf(), { recursive: true });
    await rename(join(to, 'attachments'), copyOf('attachments'));
    await rm(from, { recursive: true });
    const held = await open(copyOf('attachments', 'shot.png'));
    try {
      expect(await finish()).toEqual({ moved: true, from, to });
      expect(await readdir(copyOf())).toEqual(['attachments']);
    } finally {
      await held.close();
    }
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(whole);
  });

  it('the setting changed by hand to a third folder while names are in place: no half folder stays', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await stopBefore('place Work.md');
    used = join(base, 'Third');
    expect(await finish()).toMatchObject({ moved: false });
    expect(await readdir(to).catch(() => [])).toEqual([]);
    expect(Object.keys(await all(from))).toContain('Work.md');
  });

  it('5: links are said, not followed', async () => {
    await mkdir(join(base, 'Elsewhere'));
    await writeFile(join(base, 'Elsewhere', 'far.txt'), 'far');
    await symlink(join(base, 'Elsewhere'), join(from, 'Projects'), 'junction');
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    expect(await finish()).toEqual({
      moved: true,
      from,
      to,
      links: [{ path: 'Projects', file: false }],
    });
    expect(await readdir(to)).not.toContain('Projects');
  });

  it('a folder and a file renamed only in case meanwhile', async () => {
    expect((await copyForMove(from, to, { record })).ok).toBe(true);
    await rename(join(from, 'attachments'), join(from, 'Attachments'));
    await rename(join(from, 'Work.md'), join(from, 'WORK.md'));
    expect(await finish()).toEqual({ moved: true, from, to });
    expect(await all(to)).toEqual(await all(from));
  });
});

it('what is said after a move (D-209; the wording is Davit’s)', () => {
  const links = (...paths: string[]): string | null =>
    moveMessage(
      {
        moved: true,
        from: 'C:/A',
        to: 'D:/B',
        links: paths.map((path) => ({ path, file: path.endsWith('.md') })),
      },
      'D:/B',
    );
  const start = 'The Flint folder was moved, but not';
  expect(moveMessage({ moved: true, from: 'C:/A', to: 'D:/B' }, 'D:/B')).toBeNull();
  expect(links('Projects')).toBe(
    `${start} a folder it only links to: Projects. It’s still where it was.`,
  );
  expect(links('Projects', 'Photos')).toBe(
    `${start} the folders it only links to: Projects, Photos. They’re still where they were.`,
  );
  expect(links('Plan.md')).toBe(
    `${start} a file it only links to: Plan.md. It’s still where it was.`,
  );
  expect(links('Projects', 'Plan.md')).toBe(
    `${start} the files and folders it only links to: Projects, Plan.md. They’re still where they were.`,
  );
  const left = (...names: string[]): string | null =>
    moveMessage({ moved: true, from: 'C:/A', to: 'D:/B', left: names }, 'D:/B');
  const kept = join('D:/B', MOVE_FOLDER, 'copy');
  expect(left('Work.md')).toBe(
    `The Flint folder was moved, but the new one already had another Work.md. Yours is kept in ${kept}.`,
  );
  expect(left('Work.md', 'Plan.md')).toBe(
    `The Flint folder was moved, but the new one already had others named Work.md, Plan.md. Yours are kept in ${kept}.`,
  );
  expect(
    moveMessage({ moved: false, to: 'D:/B', problem: 'Flint was closed during the copy' }, 'C:/A'),
  ).toBe('The Flint folder wasn’t moved: Flint was closed during the copy. Flint still uses C:/A');
});

/** Without what is left of the move itself. */
function without(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).filter(([name]) => !name.startsWith(`${MOVE_FOLDER}/`)),
  );
}
