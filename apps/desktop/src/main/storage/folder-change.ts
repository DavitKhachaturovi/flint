import { readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { discoverLists, isInsideOneDrive } from './flint-folder.js';
import { MOVE_FOLDER, moveFolderIn } from './folder-move.js';

/**
 * Changing the Flint folder (DATA-07, D-104): what a chosen folder holds, so Settings can offer
 * the right choices. Moving the Flint folder there is folder-move.ts.
 */

/** D-104: what a chosen folder holds. */
export type FolderState = 'empty' | 'flint' | 'other';

export interface FolderCheck {
  readonly path: string;
  readonly state: FolderState;
  /** Markdown lists and notes at its top level. */
  readonly lists: number;
  /** D-24: inside OneDrive (warned, allowed). */
  readonly insideOneDrive: boolean;
  /** Why it can't be used, if it can't (the Flint folder itself, inside it). */
  readonly refused: string | null;
  /** D-104: its `Flint` subfolder, offered for a folder that holds other things. */
  readonly subfolder: {
    readonly path: string;
    readonly state: FolderState | 'missing';
    readonly refused: string | null;
  };
}

/** Windows' own files, which don't make a folder non-empty. */
const IGNORED = new Set(['desktop.ini', 'thumbs.db']);

/** `inner` is `outer` or inside it (Windows paths: case-insensitive). */
export function isWithin(inner: string, outer: string): boolean {
  const path = relative(resolve(outer).toLowerCase(), resolve(inner).toLowerCase());
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

interface Holds {
  readonly state: FolderState | 'missing';
  readonly lists: number;
  /** D-209: a move there was cut off as it was put in place: some of the lists may be missing. */
  readonly unfinished?: true;
}

async function stateOf(path: string): Promise<Holds> {
  const move = await moveFolderIn(path).catch(() => null);
  let names: string[];
  try {
    // A copy that isn't whole yet is in a folder of its own: what is beside it counts.
    names = (await readdir(path)).filter(
      (name) =>
        !IGNORED.has(name.toLowerCase()) &&
        !((move === 'flint' || move === 'kept') && name === MOVE_FOLDER),
    );
  } catch {
    return { state: 'missing', lists: 0 };
  }
  if (names.length === 0) return { state: 'empty', lists: 0 };
  const lists = await discoverLists(path).catch(() => []);
  const flint =
    names.some((name) => name.toLowerCase() === '.flint') || lists.some((list) => list.id !== null);
  if (flint && move === 'flint') return { state: 'other', lists: lists.length, unfinished: true };
  return { state: flint ? 'flint' : 'other', lists: lists.length };
}

/** Why `target` can't be the new Flint folder, given the current one (null when it can). */
function refusal(target: string, current: string, holds: Holds): string | null {
  if (holds.unfinished)
    return 'A move of a Flint folder to this one was cut off, so lists may be missing in it.';
  if (isWithin(target, current) && isWithin(current, target))
    return 'That is already your Flint folder.';
  if (isWithin(target, current)) return 'That folder is inside your Flint folder.';
  if (isWithin(current, target)) return 'Your Flint folder is inside that folder.';
  return null;
}

export async function checkFolder(
  path: string,
  current: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<FolderCheck> {
  const own = await stateOf(path);
  const sub = join(path, 'Flint');
  const subState = await stateOf(sub);
  return {
    path,
    state: own.state === 'missing' ? 'empty' : own.state,
    lists: own.lists,
    insideOneDrive: isInsideOneDrive(path, env),
    refused: refusal(path, current, own),
    subfolder: { path: sub, state: subState.state, refused: refusal(sub, current, subState) },
  };
}

/** D-104: "Use this folder directly" with Move: a name already there stops it (no overwriting). */
export async function clashes(source: string, target: string): Promise<string | null> {
  const there = new Set(
    (await readdir(target).catch(() => [] as string[])).map((name) => name.toLowerCase()),
  );
  for (const name of await readdir(source)) if (there.has(name.toLowerCase())) return name;
  return null;
}
