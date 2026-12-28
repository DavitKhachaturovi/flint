import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The read of the copy that fails, counted from 1: a drive that fails for a moment (D-209). */
const drive = vi.hoisted(() => ({ failAt: 0, reads: 0 }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const failing =
    <T extends (...args: never[]) => Promise<unknown>>(call: T) =>
    (...args: Parameters<T>): Promise<unknown> => {
      if (drive.failAt > 0 && String(args[0]).includes('.flint-move')) {
        drive.reads++;
        if (drive.reads === drive.failAt)
          return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
      }
      return call(...args);
    };
  return {
    ...real,
    lstat: failing(real.lstat as never),
    stat: failing(real.stat as never),
    readdir: failing(real.readdir as never),
    readFile: failing(real.readFile as never),
  };
});
const { copyForMove, finishMove } = await import('./folder-move.js');

let base = '';
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'flint-move-errors-'));
});
afterEach(async () => {
  drive.failAt = 0;
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
});

/** Every file's text under a folder. */
async function texts(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) found.push(await readFile(join(entry.parentPath, entry.name), 'utf8'));
  return found;
}

for (const then of ['the next start', 'moved there again'] as const)
  it(`any one read of the copy fails, the old folder made anew, ${then}: the copy is never lost (D-209)`, async () => {
    let failed = 0;
    for (let at = 1; ; at++) {
      const root = join(base, String(at));
      const [from, to, record] = [join(root, 'Flint'), join(root, 'New'), join(root, 'move.json')];
      await mkdir(from, { recursive: true });
      const notes = ['Work', 'Trip', 'Plan'].map(
        (name) => `---\nid: ${name}1\n---\n${name} text\n`,
      );
      for (const [index, text] of notes.entries()) await writeFile(join(from, `${index}.md`), text);
      expect((await copyForMove(from, to, { record })).ok).toBe(true);
      await rm(from, { recursive: true });
      await mkdir(from);
      await writeFile(join(from, 'Inbox.md'), '---\nid: inbox\n---\n');
      drive.reads = 0;
      drive.failAt = at;
      const run =
        then === 'the next start'
          ? finishMove(from, () => Promise.resolve(), { record })
          : copyForMove(from, to, { record });
      await run.catch(() => undefined);
      const reached = drive.reads >= at;
      drive.failAt = 0;
      const left = await texts(root);
      for (const text of notes) expect(left, `${relative(base, root)}`).toContain(text);
      if (!reached) break;
      failed++;
    }
    expect(failed).toBeGreaterThan(5);
  });
