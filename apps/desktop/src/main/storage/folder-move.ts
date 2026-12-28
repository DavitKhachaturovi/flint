import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  statfs,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { renameRetrying, writeFileAtomic } from './atomic.js';

/**
 * DATA-07, D-209: moving the Flint folder, so that nothing stays behind and a move that is cut off
 * (a quit, a crash, a power cut) never passes for a whole one.
 *
 * 1. While Flint runs, the folder is copied into `.flint-move` inside the new one (`copyForMove`):
 *    nothing there looks like a Flint folder, and what is being copied may still change.
 * 2. Flint restarts. Before it opens anything, so nothing of Flint can write (`finishMove`): the
 *    copy is brought up to what the old folder has now, put in its place, and only then does the
 *    setting name the new folder.
 *
 * `folder-move.json` in app data says how far it is. Cut off anywhere, the next start finishes it or
 * takes it back. The old folder is only ever read.
 */

/** The copy until it is whole, inside the new folder (the same drive, so it is put in place at once). */
export const MOVE_FOLDER = '.flint-move';
/** A copy that may be all that is left of the old folder, under a name of its own. */
export const KEPT_COPY = 'Copy of the Flint folder';
const MARKER = 'flint-move.json';
const INSIDE = 'copy';

interface Seen {
  readonly size: number;
  readonly mtimeMs: number;
}

interface MoveRecord {
  readonly from: string;
  readonly to: string;
  readonly phase: 'copying' | 'copied' | 'placing';
  /** When the copying began: a file changed since is looked at again, whatever its time says. */
  readonly began: number;
  /** What was copied and checked: the old folder's files as they were then. */
  readonly files: Readonly<Record<string, Seen>>;
  /** Windows' number for the old folder: one made anew under its name has another. */
  readonly id: string;
  /** Links in it (to folders and files elsewhere): not copied, and said. */
  readonly links: readonly string[];
  /** Folders made for it (`to` and those above it), to go again if it is taken back. */
  readonly made: readonly string[];
  /** `placing`: the names put into the new folder, one after another. */
  readonly names?: readonly string[];
}

/** Files looked at side by side: a folder of thousands of small ones takes seconds, not minutes. */
const SIDE_BY_SIDE = 8;

export interface MoveOptions {
  /** (Tests go one by one, to stop at each.) */
  readonly sideBySide?: number;
  /** `folder-move.json` in app data. */
  readonly record: string;
  /** Called before each change on disk; a test stops there for good, as a power cut would. */
  readonly step?: (what: string) => Promise<void> | void;
}

export type MoveOutcome =
  | {
      readonly moved: true;
      readonly from: string;
      readonly to: string;
      /** Links that stayed behind, if any. */
      readonly links?: readonly string[];
      /** Names that wait in the copy still: something else has their place. */
      readonly left?: readonly string[];
    }
  | { readonly moved: false; readonly to: string; readonly problem: string };

/** A reason said to the user. */
class MoveProblem extends Error {}

const codeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';

const there = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

function said(error: unknown, file?: string): string {
  if (error instanceof MoveProblem) return error.message;
  const code = codeOf(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'there isn’t enough room there';
  if (/^(EPERM|EBUSY|EACCES)$/.test(code))
    return file ? `“${file}” is in use by another program` : 'another program is using it';
  return file ? `“${file}” couldn’t be copied (${code || String(error)})` : code || String(error);
}

/**
 * Every file under `folder` with its size and time; Flint's scratch (`.flint/tmp`) and what a move
 * left are not. Links are only noted, in `links`.
 */
async function filesIn(
  folder: string,
  links: string[] = [],
  inside = '',
): Promise<Map<string, Seen>> {
  const files = new Map<string, Seen>();
  for (const entry of await readdir(join(folder, inside), { withFileTypes: true })) {
    const path = inside === '' ? entry.name : join(inside, entry.name);
    if (entry.isDirectory()) {
      if (path.toLowerCase() === join('.flint', 'tmp') || path === MOVE_FOLDER) continue;
      for (const [file, seen] of await filesIn(folder, links, path)) files.set(file, seen);
    } else if (entry.isSymbolicLink()) links.push(path);
    else if (entry.isFile()) {
      // Gone since it was listed: gone.
      const { size, mtimeMs } = await stat(join(folder, path)).catch((error: unknown) => {
        if (codeOf(error) === 'ENOENT') return { size: -1, mtimeMs: 0 };
        throw error;
      });
      if (size >= 0) files.set(path, { size, mtimeMs });
    }
  }
  return files;
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** `work` on each item, several at once; the first failure stops the rest and is thrown at the end. */
async function each<T>(
  items: Iterable<T>,
  options: MoveOptions,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  let failure: { readonly error: unknown } | null = null;
  const worker = async (): Promise<void> => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await work(item);
      } catch (error) {
        failure ??= { error };
        queue.length = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: options.sideBySide ?? SIDE_BY_SIDE }, worker));
  if (failure) throw (failure as { readonly error: unknown }).error;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `run`, tried again for about two seconds while another program holds a file. */
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (const wait of [50, 100, 200, 400, 1200, 0]) {
    try {
      return await run();
    } catch (error) {
      if (wait === 0 || !/^(EPERM|EBUSY|EACCES)$/.test(codeOf(error))) throw error;
      await sleep(wait);
    }
  }
  throw new Error('unreachable');
}

/** Written so that a power cut doesn't leave it empty: the setting relies on it afterwards. */
async function flushed(path: string): Promise<void> {
  const flush = async (): Promise<void> => {
    const handle = await open(path, 'r+');
    try {
      await handle.sync().catch(() => undefined);
    } finally {
      await handle.close();
    }
  };
  const { mode } = await stat(path);
  if ((mode & 0o200) !== 0) return flush();
  // A write-protected file's copy is write-protected, too: not for this moment.
  await chmod(path, 0o666);
  try {
    await flush();
  } finally {
    await chmod(path, mode);
  }
}

/** Copies one file over what the copy has of it and checks it; what the file was, or null: it changed. */
async function copyOne(source: string, target: string): Promise<Seen | null> {
  const before = await stat(source);
  await mkdir(dirname(target), { recursive: true });
  await rm(target, { force: true });
  await copyFile(source, target, constants.COPYFILE_EXCL);
  await flushed(target);
  const [from, to] = [await digest(source), await digest(target)];
  const after = await stat(source);
  const still = before.size === after.size && before.mtimeMs === after.mtimeMs;
  if (from !== to) {
    if (still) throw new MoveProblem(`the copy of “${basename(source)}” didn’t match`);
    return null;
  }
  return still ? { size: after.size, mtimeMs: after.mtimeMs } : null;
}

async function readRecord(path: string): Promise<MoveRecord | null> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<MoveRecord> | null;
    return typeof value?.from === 'string' &&
      typeof value.to === 'string' &&
      (value.phase === 'copying' || value.phase === 'copied' || value.phase === 'placing') &&
      typeof value.files === 'object'
      ? {
          ...(value as MoveRecord),
          began: value.began ?? 0,
          id: value.id ?? '',
          links: value.links ?? [],
          made: value.made ?? [],
        }
      : null;
  } catch {
    return null;
  }
}

function writeRecord(path: string, record: MoveRecord): Promise<void> {
  return writeFileAtomic(path, JSON.stringify(record), {
    tempDirectory: join(dirname(path), 'tmp'),
  });
}

/** Whether `.flint-move` in a folder is one of Flint's (it has its marker), or absent (null). */
export async function moveFolderIn(folder: string): Promise<'flint' | 'other' | null> {
  const stage = join(folder, MOVE_FOLDER);
  if (!(await there(stage))) return null;
  if (await there(join(stage, MARKER))) return 'flint';
  // Cut off before it was marked, or as the last of it went.
  const inside = await readdir(stage).catch(() => ['?']);
  return inside.every((name) => name.startsWith(MARKER)) ? 'flint' : 'other';
}

/** Takes the copy away again: only Flint's own folder in there, and folders made for it if empty. */
async function takeBack(
  record: Pick<MoveRecord, 'to' | 'made'>,
  options: MoveOptions,
): Promise<void> {
  const stage = join(record.to, MOVE_FOLDER);
  await options.step?.('take the copy away');
  if ((await moveFolderIn(record.to)) === 'flint') {
    // The marker last: cut off here, what is left is still known for Flint's.
    await rm(join(stage, INSIDE), { recursive: true, force: true, maxRetries: 5 }).catch(
      () => undefined,
    );
    if (!(await there(join(stage, INSIDE))))
      await rm(stage, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
  for (const folder of [...record.made].reverse()) await rmdir(folder).catch(() => undefined);
  await options.step?.('forget the move');
  await rm(options.record, { force: true });
}

/** The folders above and with `to` that aren't there yet, outermost first. */
async function missingFolders(to: string): Promise<string[]> {
  const missing: string[] = [];
  for (let at = resolve(to); !(await there(at)); at = dirname(at)) {
    missing.unshift(at);
    if (dirname(at) === at) break;
  }
  return missing;
}

/**
 * Step 1, while Flint runs: the whole folder into `.flint-move` in the new one. A file that changes
 * meanwhile, or is held, is left for step 2. Fails with nothing left in the new folder.
 */
export async function copyForMove(
  from: string,
  to: string,
  options: MoveOptions,
): Promise<
  { readonly ok: true; readonly files: number } | { readonly ok: false; readonly problem: string }
> {
  const { step } = options;
  let record: MoveRecord = {
    from,
    to,
    phase: 'copying',
    began: Date.now(),
    id: '',
    links: [],
    files: {},
    made: [],
  };
  try {
    const links: string[] = [];
    const files = await filesIn(from, links);
    record = { ...record, id: await idOf(from), links, made: await missingFolders(to) };
    // One left by a move that was cut off is taken away first; another's is not touched.
    const old = await moveFolderIn(to);
    if (old === 'other') return { ok: false, problem: `“${MOVE_FOLDER}” is already there` };
    if (old === 'flint') await takeBack({ to, made: [] }, options);
    await step?.('record the move');
    await writeRecord(options.record, record);
    const stage = join(to, MOVE_FOLDER);
    await step?.('make the folder');
    await mkdir(stage, { recursive: true });
    await step?.('mark the folder');
    await writeFileAtomic(join(stage, MARKER), JSON.stringify({ from }), { tempDirectory: stage });
    const size = [...files.values()].reduce((sum, each) => sum + each.size, 0);
    const room = await statfs(to).catch(() => null);
    if (room && room.bavail * room.bsize < size * 1.02)
      throw new MoveProblem('there isn’t enough room there');
    const copied: Record<string, Seen> = {};
    await each(files.keys(), options, async (file) => {
      await step?.(`copy ${file}`);
      const seen = await copyOne(join(from, file), join(stage, INSIDE, file)).catch(
        (error: unknown) => {
          // Gone meanwhile, or held for now: step 2 looks at it again.
          if (/^(ENOENT|EPERM|EBUSY|EACCES)$/.test(codeOf(error))) return null;
          throw new MoveProblem(said(error, file));
        },
      );
      if (seen) copied[file] = seen;
    });
    await step?.('record the copy');
    await writeRecord(options.record, { ...record, phase: 'copied', files: copied });
    return { ok: true, files: files.size };
  } catch (error) {
    const problem = said(error);
    await takeBack(record, options).catch(() => undefined);
    return { ok: false, problem };
  }
}

const idOf = async (folder: string): Promise<string> =>
  String((await stat(folder, { bigint: true })).ino);

/**
 * Whether the old folder is still the one that was copied. Emptied, or made anew under its name (by
 * Flint itself, when a drive was away), it must not be caught up with: the copy may be all there is.
 */
async function stillTheSame(record: MoveRecord): Promise<boolean> {
  const copy = join(record.to, MOVE_FOLDER, INSIDE);
  if (!(await there(copy))) return true;
  const known = await filesIn(copy);
  if (known.size === 0) return true;
  const now = new Map(
    [...(await filesIn(record.from))].map(([file, seen]) => [file.toLowerCase(), seen]),
  );
  let missing = 0;
  let unchanged = 0;
  for (const [file, seen] of known) {
    const today = now.get(file.toLowerCase());
    if (!today) missing++;
    // (Some drives keep times to 2 s only.)
    else if (today.size === seen.size && Math.abs(today.mtimeMs - seen.mtimeMs) <= 2000)
      unchanged++;
  }
  if (missing * 2 > known.size) return false;
  // A small folder may have changed in every file: then Windows' number tells.
  return unchanged > 0 || (await idOf(record.from)) === record.id;
}

/** The copy as the old folder is now; how many files had to be looked at again. */
async function catchUp(record: MoveRecord, options: MoveOptions): Promise<MoveRecord> {
  const copy = join(record.to, MOVE_FOLDER, INSIDE);
  await mkdir(copy, { recursive: true });
  let files: Record<string, Seen> = { ...record.files };
  // Another program may still write: until nothing changed any more.
  for (let round = 0; round < 5; round++) {
    const now = await filesIn(record.from);
    const has = await filesIn(copy);
    const next: Record<string, Seen> = {};
    let changed = false;
    // First what went, also under a name that differs only in case (one file to Windows).
    for (const file of [...has.keys()])
      if (!now.has(file)) {
        changed = true;
        await options.step?.(`drop ${file}`);
        await rm(join(copy, file), { force: true });
        has.delete(file);
        // Its folders, when nothing else is in them.
        for (let at = dirname(file); at !== '.'; at = dirname(at))
          if (
            !(await rmdir(join(copy, at)).then(
              () => true,
              () => false,
            ))
          )
            break;
      }
    const known = files;
    await each(now, options, async ([file, seen]) => {
      const before = known[file];
      if (
        before?.size === seen.size &&
        before.mtimeMs === seen.mtimeMs &&
        has.get(file)?.size === seen.size &&
        // Some drives keep times to 2 s only: one changed about then is compared.
        (seen.mtimeMs < record.began - 3000 ||
          round > 0 ||
          (await digest(join(record.from, file)).catch(() => 'gone')) ===
            (await digest(join(copy, file))))
      ) {
        next[file] = before;
        return;
      }
      changed = true;
      await options.step?.(`catch up ${file}`);
      try {
        const again = await patiently(() => copyOne(join(record.from, file), join(copy, file)));
        if (again) next[file] = again;
      } catch (error) {
        if (codeOf(error) === 'ENOENT' && !(await there(join(record.from, file)))) return;
        throw new MoveProblem(said(error, file));
      }
    });
    files = next;
    if (!changed) return { ...record, files };
  }
  throw new MoveProblem('its files keep changing');
}

/**
 * Whether what was put in place is as it was put there. Someone (the user, a sync program) may have
 * worked in the new folder before Flint started again: then nothing of it is touched.
 */
async function asPlaced(record: MoveRecord): Promise<boolean> {
  const copy = join(record.to, MOVE_FOLDER, INSIDE);
  for (const name of record.names ?? []) {
    if ((await there(join(copy, name))) || !(await there(join(record.to, name)))) continue;
    const placed = (await lstat(join(record.to, name))).isDirectory()
      ? new Map(
          [...(await filesIn(join(record.to, name)))].map(([file, seen]) => [
            join(name, file),
            seen,
          ]),
        )
      : new Map([[name, await stat(join(record.to, name))]]);
    for (const [file, seen] of placed) {
      const known = record.files[file];
      // (Some drives keep times to 2 s only.)
      if (known?.size !== seen.size || Math.abs(known.mtimeMs - seen.mtimeMs) > 2000) return false;
    }
  }
  return true;
}

/** Names already put into the new folder go back into the copy (a move cut off in the middle of it). */
async function putBack(record: MoveRecord, options: MoveOptions): Promise<void> {
  const copy = join(record.to, MOVE_FOLDER, INSIDE);
  for (const name of [...(record.names ?? [])].reverse()) {
    if ((await there(join(copy, name))) || !(await there(join(record.to, name)))) continue;
    await options.step?.(`put back ${name}`);
    await mkdir(copy, { recursive: true });
    await renameRetrying(join(record.to, name), join(copy, name));
  }
}

/** The copy becomes an ordinary folder, which no move ever touches again; where it is. */
async function keepCopy(record: MoveRecord, options: MoveOptions): Promise<string | null> {
  let kept: string | null = null;
  if ((await waiting(record.to)).length > 0) {
    kept = join(record.to, KEPT_COPY);
    for (let n = 2; await there(kept); n++) kept = join(record.to, `${KEPT_COPY} ${n}`);
    await options.step?.('keep the copy');
    await renameRetrying(join(record.to, MOVE_FOLDER, INSIDE), kept);
  }
  await tidy(record.to);
  await rm(options.record, { force: true });
  return kept;
}

/** What is in the copy still, or nothing. */
const waiting = (folder: string): Promise<string[]> =>
  readdir(join(folder, MOVE_FOLDER, INSIDE)).catch(() => []);

/** The empty remains of a move go; never a copy with something in it. */
async function tidy(folder: string): Promise<void> {
  if ((await moveFolderIn(folder)) !== 'flint' || (await waiting(folder)).length > 0) return;
  await rm(join(folder, MOVE_FOLDER), { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Step 2, at a start, before anything of Flint is open: null when no move waits. `current`: the
 * folder Flint uses now; `commit` makes it the new one (the setting, written whole or not at all).
 */
export async function finishMove(
  current: string,
  commit: (to: string) => Promise<void>,
  options: MoveOptions,
): Promise<MoveOutcome | null> {
  const { step } = options;
  const read = await readRecord(options.record);
  if (!read) {
    if (await there(options.record)) await rm(options.record, { force: true });
    await tidy(current);
    return null;
  }
  let record: MoveRecord = read;
  const { from, to } = record;
  const same = (a: string, b: string): boolean =>
    resolve(a).toLowerCase() === resolve(b).toLowerCase();
  const done = (): MoveOutcome => ({
    moved: true,
    from,
    to,
    ...(record.links.length > 0 && { links: record.links }),
  });
  const not = (problem: string): MoveOutcome => ({ moved: false, to, problem });
  const changed = 'something was changed in the new folder meanwhile';
  const away = 'the old folder can’t be read';
  const readable = (): Promise<boolean> =>
    readdir(from).then(
      () => true,
      () => false,
    );
  // Cut off after the setting. A power cut may have kept the setting and not the last of the
  // names put in place: they still wait in the copy.
  if (same(current, to) && record.phase === 'placing') {
    try {
      for (const name of await waiting(to)) {
        if (await there(join(to, name))) continue;
        await step?.(`place ${name}`);
        await renameRetrying(join(to, MOVE_FOLDER, INSIDE, name), join(to, name));
      }
    } catch (error) {
      // Not whole: the old folder is used again, and the move goes on at the next start.
      if ((await readable()) && (await asPlaced(record)) && (await stillTheSame(record))) {
        await step?.('use the old folder');
        await commit(from);
        return not(said(error));
      }
    }
    const left = await waiting(to);
    await step?.('forget the move');
    await tidy(to);
    await rm(options.record, { force: true });
    return { ...done(), ...(left.length > 0 && { left }) };
  }
  const elsewhere = !same(current, from) && !same(current, to);
  // Without the old folder there is nothing to compare with. The copy is left alone, and the move
  // goes on once it is there again (a drive that isn't connected).
  if (!elsewhere && !(await readable())) return not(away);
  if ((await moveFolderIn(to)) !== 'flint') {
    await takeBack(record, options);
    return not('the new folder isn’t there');
  }
  /** Until the old folder is known to be whole, nothing of the copy is taken away. */
  let whole = false;
  try {
    if (record.phase === 'placing') {
      if (!(await asPlaced(record))) {
        // Its marker stays: the folder is known as unfinished.
        await rm(options.record, { force: true });
        return not(changed);
      }
      await putBack(record, options);
      record = { ...record, phase: 'copied' };
    }
    if (!(await readable()) || !(await stillTheSame(record))) {
      const kept = await keepCopy(record, options);
      return not(
        `the old folder isn’t the same any more${kept ? `. A copy of it as it was is in ${kept}` : ''}`,
      );
    }
    whole = true;
    if (elsewhere || record.phase === 'copying') {
      await takeBack(record, options);
      return not(
        elsewhere ? 'Flint uses another folder by now' : 'Flint was closed during the copy',
      );
    }
    record = await catchUp(record, options);
    const copy = join(to, MOVE_FOLDER, INSIDE);
    const names = await readdir(copy);
    const taken = new Set((await readdir(to)).map((name) => name.toLowerCase()));
    const clash = names.find((name) => taken.has(name.toLowerCase()));
    if (clash !== undefined) throw new MoveProblem(`“${clash}” is already there`);
    await step?.('record the placing');
    record = { ...record, phase: 'placing', names };
    await writeRecord(options.record, record);
    for (const name of names) {
      await step?.(`place ${name}`);
      await renameRetrying(join(copy, name), join(to, name), undefined);
    }
    // Written through to the new drive, and with it the names put in place, before the setting says
    // so on another one.
    await writeFileAtomic(join(to, MOVE_FOLDER, MARKER), JSON.stringify({ from, placed: true }), {
      tempDirectory: join(to, MOVE_FOLDER),
    });
    await step?.('use the new folder');
    await commit(to);
  } catch (error) {
    const problem = said(error);
    await putBack(record, options).catch(() => undefined);
    // The old folder went away meanwhile, or wasn't looked at yet: the next start goes on.
    if (!whole || !(await readable())) return not(whole ? away : problem);
    // A name that couldn't go back: the marker stays, so the folder is still known as unfinished.
    const left = await Promise.all((record.names ?? []).map((name) => there(join(to, name))));
    if (left.some(Boolean)) await rm(options.record, { force: true });
    else await takeBack(record, options).catch(() => undefined);
    return not(problem);
  }
  await step?.('forget the move');
  await tidy(to);
  await rm(options.record, { force: true }).catch(() => undefined);
  return done();
}
