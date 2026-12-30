/**
 * SPACE-09 (D-190 Q10, Q22, docs/04 §9): one round of your own fields on a space's tasks (your
 * pins, reminders and mutes) with your other devices, through `<Space name>.flintmine` in your own
 * account, never shared. Run after the space's text round (`spaceRound`), on the same files:
 * 1. Your fields now, from the space's files, recorded against the file last applied here
 *    (`recordMine`: a field that differs is this device's change, now).
 * 2. Written safely (`writeSafely`, Q9), merged with the provider's copy per task and field, the
 *    later change winning (`mergeMine`; every time in the provider's copy bounded by its upload
 *    time, D-161 Q4's clock rule), and pruned of tasks gone for 90 days.
 * 3. The result back on the space's files by task ID (`applyPersonal`), only where it differs, and
 *    never over a list changed here meanwhile (`changedSince`): that list's tasks wait a round.
 * A copy written by a newer Flint, one of another space, or one that can't be read is never
 * overwritten: the round stops before anything is written.
 */
import {
  allTasks,
  isProvisionalKey,
  parseDocument,
  serializeDocument,
} from '../format/document.js';
import {
  mergeMine,
  mineFields,
  pruneMine,
  readMineFile,
  recordMine,
  sameMine,
  writeMineFile,
  type MineAbout,
  type MineFile,
} from './mine-file.js';
import { mergeMoved, type MovedTo } from './moved-copies.js';
import { applyPersonal, splitPersonal, type PersonalFields } from './personal.js';
import type { LocalSpace } from './space-sync.js';
import type { SpaceStore } from './store.js';
import { decodeUtf8, encodeUtf8 } from '../sync/utf8.js';
import { writeSafely, type WriteJournal } from './write-safely.js';

/** The `.flintmine` last applied to this device's files (local only, app data). */
export interface MineState {
  readMine(): Promise<string | null>;
  writeMine(text: string): Promise<void>;
}

export interface MineRoundOptions {
  readonly store: SpaceStore;
  /** Your `.flintmine` for this space, in the account the space syncs with. */
  readonly fileId: string;
  /** The space's ID (`space.json`'s): a copy naming another is refused. */
  readonly space: string;
  readonly local: LocalSpace;
  readonly state: MineState;
  readonly now: () => Date;
  /** Q9's journal: a write whose gap check didn't run, finished by the next run. */
  readonly journal?: WriteJournal;
  /** D-190 Q23: the space this file is for (its name and files), so your other devices find it. */
  readonly about?: MineAbout;
  /**
   * D-224 Q5: lists taken out of the space on this device since the last round, and where they went.
   * Sent once: an older Flint on another device leaves them out when it writes, and putting them back
   * each time would keep the two writing without end.
   */
  readonly moved?: ReadonlyMap<string, MovedTo>;
}

export interface MineRoundReport {
  /** Another of your devices took a list out: its copy here may go now. */
  readonly moved: boolean;
  readonly uploaded: boolean;
  /** Lists whose fields changed from your other devices. */
  readonly written: readonly string[];
  /** Lists changed here during the round: their tasks wait for the next one. */
  readonly skipped: readonly string[];
}

export class MineRoundError extends Error {
  readonly problem: 'newer' | 'other-space' | 'unreadable';

  constructor(problem: MineRoundError['problem'], message: string) {
    super(message);
    this.name = 'MineRoundError';
    this.problem = problem;
  }
}

/** An empty `.flintmine` for a space: what a new file starts as. */
export function emptyMine(space: string): string {
  return writeMineFile({ space, tasks: new Map() });
}

function readOrThrow(bytes: Uint8Array, space: string, notAfter: Date): MineFile {
  const read = readMineFile(decodeUtf8(bytes), space, notAfter);
  if (read.kind === 'ok') return read.file;
  throw new MineRoundError(read.kind, `the space's .flintmine: ${read.kind}`);
}

export async function mineRound(options: MineRoundOptions): Promise<MineRoundReport> {
  const { store, fileId, space, local, state } = options;
  const now = options.now();
  const lists = await local.lists();

  // 1. Your fields now, and the space's tasks.
  const mine = new Map<string, PersonalFields>();
  const present = new Set<string>();
  const tasksOf = new Map<string, string[]>();
  for (const [name, text] of lists) {
    const document = parseDocument(text);
    const keys: string[] = [];
    for (const { task } of allTasks(document)) {
      if (isProvisionalKey(task.key)) continue;
      present.add(task.key);
      keys.push(task.key);
    }
    tasksOf.set(name, keys);
    for (const [id, fields] of splitPersonal(document).mine) mine.set(id, fields);
  }
  const before = await state.readMine();
  const read = before === null ? null : readMineFile(before, space, now);
  const previous: MineFile = read?.kind === 'ok' ? read.file : { space, tasks: new Map() };
  const recordedTasks = recordMine(previous, mine, present, now);
  const { moved: knownBefore = new Map<string, MovedTo>(), ...rest } = recordedTasks;
  const sending = options.moved ?? new Map<string, MovedTo>();
  const recorded: MineFile = {
    ...rest,
    ...(options.about && { about: options.about }),
    ...(sending.size > 0 && { moved: sending }),
  };

  // 2. Up, merged with the provider's copy (its times bounded by its upload).
  const written = await writeSafely(
    store,
    fileId,
    null,
    encodeUtf8(writeMineFile(recorded)),
    (_base, ours, theirs, uploaded) =>
      encodeUtf8(
        writeMineFile(
          pruneMine(
            mergeMine(
              readOrThrow(ours, space, now),
              readOrThrow(theirs, space, new Date(uploaded)),
            ),
            now,
          ),
        ),
      ),
    {
      baseless: true,
      unreadable: (error) => error instanceof MineRoundError && error.problem !== 'newer',
      ...(options.journal && { journal: options.journal }),
    },
  );
  // Bounded by its upload too (the clock rule, also for this device's own copy): a clock running
  // ahead never keeps winning with its own old change.
  const result = readOrThrow(written.content, space, new Date(written.ref.modifiedTime));
  const fields = mineFields(result);

  // 3. Back on the files where they differ, never over a list changed meanwhile.
  const report = { written: [] as string[], skipped: [] as string[] };
  const waiting = new Set<string>();
  for (const [name, text] of lists) {
    const keys = tasksOf.get(name) ?? [];
    const document = parseDocument(text);
    const split = splitPersonal(document);
    if (keys.every((id) => sameMine(split.mine.get(id), fields.get(id)))) continue;
    // A list changed meanwhile, or one with tasks Flint hasn't saved yet (no ID: putting the fields
    // back would strip theirs, the review of S2's app side): it waits.
    if (
      split.unkeyed > 0 ||
      (await local.changedSince(name, text)) ||
      !(await local.write(name, serializeDocument(applyPersonal(split.shared, fields))))
    ) {
      for (const id of keys) waiting.add(id);
      report.skipped.push(name);
      continue;
    }
    report.written.push(name);
  }

  // What is applied now; a waiting list's tasks as recorded here, so their fields count as
  // this device's own state next round, not as a change.
  const applied = new Map(result.tasks);
  for (const id of waiting) {
    const entry = recorded.tasks.get(id);
    if (entry) applied.set(id, entry);
    else applied.delete(id);
  }
  // (Kept here also when an older Flint has left them out since.)
  const moved = mergeMoved(knownBefore, result.moved ?? new Map());
  const mineNow = pruneMine({ space, tasks: applied, moved }, now);
  await state.writeMine(writeMineFile(mineNow));
  const news = [...(result.moved ?? [])].some(
    ([id, { at }]) => !sending.has(id) && knownBefore.get(id)?.at !== at,
  );
  return { uploaded: written.wrote, moved: news, ...report };
}
