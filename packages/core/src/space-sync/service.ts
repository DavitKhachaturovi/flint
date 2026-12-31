/**
 * SPACE-02, SPACE-09 (D-190, docs/04 §9, docs/05 §5): spaces' sync in the running app. Each space
 * with a link (`state.json`) syncs on its own: 5 s after a change, every 3 minutes, on waking and
 * when the network is back (personal sync's times, D-161; Proposed for spaces), one round at a time
 * per space and one more queued behind it. A round is the space's text (`spaceRound`), then your own
 * fields across your devices (`mineRound`), then its attachments (`filesRound`, when the space
 * has its `.flintfiles`). A problem never changes local data: it becomes the
 * space's status in plain words, retried when it may pass (offline, a file busy), or waiting for
 * you (signed out, the provider full, a file that couldn't be read safely).
 */
import {
  FilesArchiveError,
  MineRoundError,
  SpaceArchiveError,
  SpaceRoundError,
  SpaceStoreError,
  SpaceVersionError,
  ZipError,
  emptyMine,
  withMembers,
  filesRound,
  mineRound,
  spaceRound,
  type FilesState,
  type LocalFiles,
  type LocalSpace,
  type MineState,
  type MovedTo,
  type SpaceBase,
  type SpaceDevice,
  type SpaceMetaName,
  type SpaceStore,
  type UnreadableFiles,
  type WriteJournal,
  type ZipCodec,
} from '../spaces/index.js';
import type { ListsMergeContext } from '../sync/index.js';
import { PROVIDER_NAMES, accountKey, readAccountKey } from './accounts.js';
import { SpaceFolderError } from './folder-error.js';
import { sharedName, type SpaceLink } from './link.js';

/** What every platform Flint runs on has beside the language (core has no DOM and no Node types). */
declare const setTimeout: (run: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;
declare const setInterval: (run: () => void, ms: number) => unknown;
declare const clearInterval: (handle: unknown) => void;

/** Lists that waited for a round: this much later (personal sync's time). */
const AFTER_CHANGE_MS = 5_000;
const EVERY_MS = 3 * 60_000;

export type SpacePhase = 'syncing' | 'synced' | 'offline' | 'attention';

export interface SpaceStatus {
  readonly space: string;
  readonly phase: SpacePhase;
  /** What needs doing or what went wrong, in plain words (S3's card shows it). */
  readonly problem: string | null;
  readonly lastSync: number | null;
  /** D-199: a drive is full: the one the space's files are in, or your own (your pins, reminders). */
  readonly full?: 'space' | 'yours';
}

/** What a space's sync keeps on this PC (app data, `SpaceData`). */
export interface SpaceSyncData extends SpaceBase, MineState, FilesState {
  readMeta(name: SpaceMetaName): Promise<string | null>;
  writeMeta(name: SpaceMetaName, text: string): Promise<void>;
  /** The link as it is now: the space may have been renamed since the round began. */
  readLink?(): Promise<SpaceLink | null>;
  writeLink(link: SpaceLink): Promise<void>;
  /** D-224 Q5: lists taken out of the space on this device, and where they went: still to be sent. */
  readMovedHere?(): Promise<ReadonlyMap<string, MovedTo>>;
  /** They are at the provider now. */
  movedSent?(sent: ReadonlyMap<string, MovedTo>): Promise<void>;
  readonly mineJournal: WriteJournal;
}

/** Timers, replaceable in tests (they fire what was scheduled when the test says). */
export interface SpaceTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** On Node a timer keeps the program running, unless it is told not to. */
function waitsForNobody(handle: unknown): unknown {
  (handle as { unref?: () => void } | null)?.unref?.();
  return handle;
}

const realTimers: SpaceTimers = {
  setTimeout: (run, ms) => waitsForNobody(setTimeout(run, ms)),
  clearTimeout: (handle) => clearTimeout(handle),
  setInterval: (run, ms) => waitsForNobody(setInterval(run, ms)),
  clearInterval: (handle) => clearInterval(handle),
};

export interface SpaceSyncOptions {
  /** The spaces with a link on this PC. */
  readonly links: () => Promise<readonly SpaceLink[]>;
  /** The provider for a link's account; null when that account isn't signed in. */
  readonly storeFor: (link: SpaceLink) => SpaceStore | null;
  readonly local: (space: string) => LocalSpace;
  /** The space's `attachments/` folder. */
  readonly attachments: (space: string) => LocalFiles;
  /** SHA-256 as hex (the platform's). */
  readonly hash: (data: Uint8Array) => string;
  readonly data: (space: string) => SpaceSyncData;
  /** The space's name now (for your `.flintmine`'s name), null when it's gone from this PC. */
  readonly name: (space: string) => string | null;
  readonly codec: ZipCodec;
  readonly context: (space: string) => ListsMergeContext;
  /**
   * Whether a space's pictures and files may go now (D-224 Q3: a phone on mobile data waits for
   * Wi-Fi). What is held back goes with the first round that may. Always, unless said.
   */
  readonly attachmentsNow?: () => boolean;
  /** How much of a space's pictures file has come, 0 to 1; null: it isn't being loaded. */
  readonly onFiles?: (space: string, share: number | null) => void;
  /** Whether anything may sync now; a round asked for meanwhile is not run. Always, unless said. */
  readonly mayRun?: () => boolean;
  /** What this device is called in a sentence: `this PC` unless said. */
  readonly here?: string;
  /** This PC and this Flint, entered in each space's `compat.json` (SYNC-02). */
  readonly device: SpaceDevice;
  readonly now?: () => number;
  readonly timers?: SpaceTimers;
  readonly log: (message: string) => void;
  readonly onStatus: (statuses: readonly SpaceStatus[]) => void;
  /** SPACE-08: the space's files are gone for this account (ended, or this member removed). */
  readonly onGone?: (space: string) => Promise<void>;
}

interface Runner {
  link: SpaceLink;
  status: SpaceStatus;
  running: Promise<void> | null;
  queued: boolean;
  retry: unknown;
  retryDelay: number;
  /** Rounds in a row stopped by a file here that couldn't be read (shown after a few). */
  stalled: number;
  /** When the provider's member list was last asked (`people.json`, at most hourly). */
  peopleAt: number;
  /** SPACE-07: no round before this time (a list just moved in, while its Undo lasts). */
  heldUntil: number;
  holdTimer: unknown;
  /** When your pins and the attachments last synced (a quick round sends only the text). */
  fullAt: number;
  /** The `.flintfiles` that couldn't be read: not loaded again until it is another. */
  readonly unreadable: UnreadableFiles;
  /** The attachments were held back in the last full round. */
  filesHeld: boolean;
  /** They go with the next round, whatever `attachmentsNow` says (Get now). */
  filesOnce: boolean;
  /** Your `.flintmine` or the attachments changed at the provider: the next round does them. */
  fullNext: boolean;
  /** Your fields and the attachments linked here when they last synced (the round's `beside`). */
  beside: string | null;
}

const FIRST_RETRY_MS = 2_000;
/** A change here goes up this soon (the spaces preview: 5 s, restarted while typing, was slow). */
const QUICK_AFTER_CHANGE_MS = 1_000;
/**
 * A quick round sends only the lists' text; your pins (`.flintmine`) and the attachments go at
 * most this often, and at once when the provider says they changed.
 */
const FULL_EVERY_MS = 30_000;
/** How often each space's members are asked of the provider (their names for `people.json`). */
const PEOPLE_EVERY_MS = 60 * 60_000;
/** Rounds in a row a file here may stop before the space says so. */
const STALLED_ROUNDS = 3;

/** What a problem means for the space: its status, and whether to try again by itself. */
function verdict(
  error: unknown,
  name: string,
  /** Where the space lives (`Google Drive`, `OneDrive`). */
  drive: string,
  here: string,
): { phase: SpacePhase; problem: string | null; retry: boolean; again?: boolean } {
  if (error instanceof SpaceVersionError)
    // Nothing read into or written from this space until Flint is updated; the regular rounds
    // keep checking.
    return { phase: 'attention', problem: 'Update Flint to keep syncing', retry: false };
  if (error instanceof SpaceStoreError) {
    switch (error.problem) {
      case 'offline':
        return { phase: 'offline', problem: null, retry: true };
      case 'auth':
        return { phase: 'attention', problem: 'Sign in again', retry: false };
      case 'quota':
        return { phase: 'attention', problem: `${drive} is full`, retry: false };
      case 'gone':
        return {
          phase: 'attention',
          problem: `${name}'s file is gone from ${drive}, or no longer shared with you`,
          retry: false,
        };
      case 'changed':
        // Someone writing all the time: soon again.
        return { phase: 'syncing', problem: null, retry: true };
      default:
        return { phase: 'attention', problem: 'Sync failed', retry: true };
    }
  }
  if (
    error instanceof SpaceArchiveError ||
    error instanceof ZipError ||
    error instanceof FilesArchiveError
  )
    return {
      phase: 'attention',
      problem: `${name}'s file couldn't be read safely`,
      retry: false,
    };
  if (error instanceof SpaceRoundError)
    return error.problem === 'duplicate-id'
      ? {
          phase: 'attention',
          problem: `Two files in ${name} are the same list (a copy made outside Flint)`,
          retry: false,
        }
      : {
          phase: 'attention',
          problem: `A list in ${name} has tasks Flint hasn't saved yet`,
          retry: true,
        };
  if (error instanceof MineRoundError)
    return error.problem === 'newer'
      ? { phase: 'attention', problem: 'Update Flint to keep syncing', retry: false }
      : {
          phase: 'attention',
          problem: `Your pins and reminders for ${name} couldn't be read`,
          retry: false,
        };
  if (error instanceof SpaceFolderError)
    return error.problem === 'gone'
      ? { phase: 'attention', problem: `${name} isn't on ${here}`, retry: false }
      : // A file busy or changed here meanwhile: the next round, as soon as it settles.
        { phase: 'syncing', problem: null, retry: false, again: true };
  return { phase: 'attention', problem: 'Sync failed', retry: true };
}

const keyOf = (link: SpaceLink): string => accountKey(link.provider, link.account);

export class SpaceSyncService {
  private readonly options: SpaceSyncOptions;
  private readonly timers: SpaceTimers;
  private readonly runners = new Map<string, Runner>();
  private changeTimer: unknown = null;
  private everyTimer: unknown = null;
  private stopped = false;

  constructor(options: SpaceSyncOptions) {
    this.options = options;
    this.timers = options.timers ?? realTimers;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Reads the links and syncs every linked space now, then on the timer. */
  async start(): Promise<void> {
    await this.reload();
    this.timers.clearInterval(this.everyTimer);
    this.everyTimer = this.timers.setInterval(() => void this.requestAll(), EVERY_MS);
    void this.requestAll();
  }

  /**
   * A space stops syncing here at once (Leave, the S3 review): no round starts for it again until
   * it is linked and reloaded; resolves once a round already running has finished.
   */
  async forget(space: string): Promise<void> {
    this.drop(space);
    await this.ending.get(space);
  }

  /** Rounds still running of spaces that no longer sync here: nothing may change under them. */
  private readonly ending = new Map<string, Promise<void>>();

  private drop(space: string): void {
    const runner = this.runners.get(space);
    if (!runner) return;
    this.timers.clearTimeout(runner.retry);
    this.timers.clearTimeout(runner.holdTimer);
    this.runners.delete(space);
    runner.queued = false;
    if (!runner.running) return;
    const ended = Promise.all([runner.running.catch(() => undefined), this.ending.get(space)]).then(
      () => {
        if (this.ending.get(space) === ended) this.ending.delete(space);
      },
    );
    this.ending.set(space, ended);
  }

  /** The links read again (a space linked, unlinked, or its `.flintmine` found). */
  async reload(): Promise<void> {
    const links = await this.options.links();
    for (const space of [...this.runners.keys()])
      if (!links.some((link) => link.space === space)) this.drop(space);
    for (const link of links) {
      const known = this.runners.get(link.space);
      if (known) known.link = link;
      else
        this.runners.set(link.space, {
          link,
          status: { space: link.space, phase: 'synced', problem: null, lastSync: null },
          running: null,
          queued: false,
          retry: null,
          retryDelay: FIRST_RETRY_MS,
          stalled: 0,
          peopleAt: 0,
          heldUntil: 0,
          holdTimer: null,
          fullAt: 0,
          unreadable: { revision: null, error: null },
          filesHeld: false,
          filesOnce: false,
          fullNext: true,
          beside: null,
        });
    }
    this.emit();
  }

  statuses(): SpaceStatus[] {
    return [...this.runners.values()].map((runner) => runner.status);
  }

  private emit(): void {
    this.options.onStatus(this.statuses());
  }

  /** The Flint folder changed: every linked space syncs 5 s after the last change. */
  changed(): void {
    if (this.stopped || this.runners.size === 0 || this.changeTimer !== null) return;
    // Soon after the first change, not restarted by the next ones: typing goes up as it goes.
    this.changeTimer = this.timers.setTimeout(() => {
      this.changeTimer = null;
      void this.requestAll();
    }, QUICK_AFTER_CHANGE_MS);
  }

  /**
   * Drive's change feed: these files changed in this account. The spaces whose files they are
   * sync now (their pins and attachments too when those changed).
   */
  remoteChanged(account: string, fileIds: ReadonlySet<string>): void {
    for (const [space, runner] of this.runners) {
      if (keyOf(runner.link) !== account) continue;
      const { fileId, mineId, filesId } = runner.link;
      const other =
        (mineId !== undefined && fileIds.has(mineId)) ||
        (filesId !== undefined && fileIds.has(filesId));
      if (other) runner.fullNext = true;
      if (other || fileIds.has(fileId)) void this.request(space);
    }
  }

  /** The spaces' files in this account (the change feed's other changes are personal sync's). */
  spaceFileIds(account: string): Set<string> {
    const out = new Set<string>();
    for (const runner of this.runners.values()) {
      if (keyOf(runner.link) !== account) continue;
      const { fileId, mineId, filesId } = runner.link;
      for (const id of [fileId, mineId, filesId]) if (id !== undefined) out.add(id);
    }
    return out;
  }

  /** The feed lost track of this account for a while: its spaces sync whole. */
  accountGap(account: string): void {
    for (const [space, runner] of this.runners)
      if (keyOf(runner.link) === account) {
        runner.fullNext = true;
        void this.request(space);
      }
  }

  /** Your own part of a space changed here (a list went elsewhere): the next round sends it. */
  sendOwn(space: string): void {
    const runner = this.runners.get(space);
    if (runner) runner.fullNext = true;
  }

  /** Get now (D-224 Q3): a space's pictures and files with a round of their own, on any network. */
  /** Whether they were had. */
  async getFiles(space: string): Promise<boolean> {
    const runner = this.runners.get(space);
    if (!runner) return false;
    // (One under way has decided already, and one queued behind it starts by itself.)
    for (let more = 0; runner.running && more < 5; more++) await runner.running;
    runner.filesOnce = runner.filesHeld = true;
    await this.request(space);
    // (No round began: it isn't kept for a later one, which may be on mobile data.)
    runner.filesOnce = false;
    return !runner.filesHeld;
  }

  /** How much Get now would load: all of a space's pictures are one file. Null: not known. */
  async filesSize(space: string): Promise<number | null> {
    const runner = this.runners.get(space);
    const store = runner && this.options.storeFor(runner.link);
    if (!store || runner.link.filesId === undefined) return null;
    return (await store.info(runner.link.filesId)).size;
  }

  /** Woken from sleep, or back online: now. */
  wake(): void {
    void this.requestAll();
  }

  requestAll(): Promise<void> {
    return Promise.all([...this.runners.keys()].map((space) => this.request(space))).then(
      () => undefined,
    );
  }

  /**
   * SPACE-07 (D-189 Q7): a list just moved into this space: nothing goes up until its toast (and
   * so its Undo) is gone; a round asked for meanwhile runs then.
   */
  hold(space: string, ms: number): void {
    const runner = this.runners.get(space);
    if (!runner) return;
    runner.heldUntil = Math.max(runner.heldUntil, this.now() + ms);
  }

  /** A round for one space; one runs at a time, and one more queues behind it. */
  request(space: string): Promise<void> {
    const runner = this.runners.get(space);
    if (!runner || this.stopped || this.options.mayRun?.() === false) return Promise.resolve();
    const wait = runner.heldUntil - this.now();
    if (wait > 0) {
      this.timers.clearTimeout(runner.holdTimer);
      runner.holdTimer = this.timers.setTimeout(() => void this.request(space), wait);
      return Promise.resolve();
    }
    if (runner.running) {
      runner.queued = true;
      return runner.running;
    }
    // (Never beside one from before it was dropped and linked again.)
    const before = this.ending.get(space);
    const round = before ? before.then(() => this.runOnce(runner)) : this.runOnce(runner);
    runner.running = round.finally(() => {
      runner.running = null;
      if (runner.queued) {
        runner.queued = false;
        void this.request(space);
      }
    });
    return runner.running;
  }

  /** A round now, also for what waits for its Undo; whether everything here is up afterwards. */
  async upToDate(space: string): Promise<boolean> {
    const runner = this.runners.get(space);
    if (!runner) return false;
    runner.heldUntil = 0;
    this.timers.clearTimeout(runner.holdTimer);
    // One under way may have read the lists before the last change; and one that was asked for
    // meanwhile starts as soon as this one ends (a few at most: changes may go on arriving).
    if (runner.running) await runner.running;
    await this.request(space);
    for (let more = 0; runner.running && more < 5; more++) await runner.running;
    return runner.status.phase === 'synced';
  }

  /** Resolves once no round runs or waits behind one, for any space. */
  async idle(): Promise<void> {
    for (;;) {
      const running = [...this.runners.values()].flatMap((runner) =>
        runner.running ? [runner.running] : [],
      );
      if (running.length === 0) return;
      await Promise.allSettled(running);
    }
  }

  /** Stops the timers and waits for running rounds (a quit). */
  async stop(): Promise<void> {
    this.stopped = true;
    this.timers.clearTimeout(this.changeTimer);
    this.timers.clearInterval(this.everyTimer);
    for (const runner of this.runners.values()) {
      this.timers.clearTimeout(runner.retry);
      this.timers.clearTimeout(runner.holdTimer);
    }
    await this.idle();
  }

  private set(
    runner: Runner,
    phase: SpacePhase,
    problem: string | null,
    full?: SpaceStatus['full'],
  ): void {
    const { space, lastSync } = runner.status;
    runner.status = { space, phase, problem, lastSync, ...(full && { full }) };
    this.emit();
  }

  private async runOnce(runner: Runner): Promise<void> {
    const { space } = runner.link;
    const name = this.options.name(space) ?? space;
    // Get now is for this round, however it ends.
    const once = runner.filesOnce;
    runner.filesOnce = false;
    this.timers.clearTimeout(runner.retry);
    const store = this.options.storeFor(runner.link);
    if (!store) {
      this.set(runner, 'attention', 'Sign in again');
      return;
    }
    this.set(runner, 'syncing', runner.status.problem, runner.status.full);
    /** Your own drive, where your `.flintmine` is, has no room: the space itself goes on (D-199). */
    let yours: unknown = null;
    const local = this.options.local(space);
    const data = this.options.data(space);
    try {
      await this.askPeople(runner, store, data);
      const text = await spaceRound({
        store,
        fileId: runner.link.fileId,
        local,
        base: data,
        codec: this.options.codec,
        context: this.options.context(space),
        device: this.options.device,
        now: () => new Date(this.now()),
        member: runner.link.account,
      });
      // Your pins or the attachments linked changed here: they go now too (not at their turn).
      const hold = this.options.attachmentsNow?.() === false && !once;
      const full =
        runner.fullNext ||
        (runner.filesHeld && !hold) ||
        text.beside !== runner.beside ||
        this.now() - runner.fullAt >= FULL_EVERY_MS;
      if (!full) {
        this.finished(runner, text, null, null);
        return;
      }
      runner.fullNext = false;
      const syncMine = async (): ReturnType<typeof mineRound> => {
        runner.link = (await data.readLink?.()) ?? runner.link;
        const mineFile = await store.mine(space, `${name}.flintmine`, runner.link.mineId);
        if (mineFile.id !== runner.link.mineId) {
          // Another file than the last one applied (the first round, or two made at once): your
          // fields here are recorded afresh, so none is lost to the other file's history.
          await data.writeMine(emptyMine(space));
          runner.link = { ...runner.link, mineId: mineFile.id };
          await data.writeLink(runner.link);
        }
        const moved = await data.readMovedHere?.();
        const report = await mineRound({
          store,
          fileId: mineFile.id,
          space,
          local,
          state: data,
          now: () => new Date(this.now()),
          journal: data.mineJournal,
          ...(moved && { moved }),
          // D-190 Q23: your other devices find the space through this file.
          about: {
            name: sharedName(runner.link) ?? name,
            fileId: runner.link.fileId,
            ...(runner.link.filesId !== undefined && { filesId: runner.link.filesId }),
          },
        });
        if (moved && moved.size > 0) await data.movedSent?.(moved);
        return report;
      };
      const mine = await syncMine().catch((error: unknown) => {
        if (!(error instanceof SpaceStoreError) || error.problem !== 'quota') throw error;
        yours = error;
        return null;
      });
      const files =
        runner.link.filesId && !hold
          ? await filesRound({
              store,
              fileId: runner.link.filesId,
              local,
              files: this.options.attachments(space),
              state: data,
              codec: this.options.codec,
              hash: this.options.hash,
              member: runner.link.account,
              unreadable: runner.unreadable,
              ...(this.options.onFiles && {
                onShare: (share) => this.options.onFiles?.(space, share),
              }),
            }).finally(() => this.options.onFiles?.(space, null))
          : null;
      if (yours !== null) return await this.failed(runner, store, yours, name, 'yours');
      runner.fullAt = this.now();
      runner.beside = text.beside;
      runner.filesHeld = runner.link.filesId !== undefined && hold;
      this.finished(runner, text, mine, files);
    } catch (error) {
      await this.failed(runner, store, error, name);
    }
  }

  /** A round done: its status, what it did in the log, and the next one soon if lists waited. */
  private finished(
    runner: Runner,
    text: Awaited<ReturnType<typeof spaceRound>>,
    mine: Awaited<ReturnType<typeof mineRound>> | null,
    files: Awaited<ReturnType<typeof filesRound>> | null,
  ): void {
    const { space } = runner.link;
    if (files && files.leftOut.length > 0)
      this.options.log(
        `space ${space}: ${files.leftOut.length} attachments wait for room (100 MB)`,
      );
    runner.retryDelay = FIRST_RETRY_MS;
    runner.stalled = 0;
    runner.status = { space, phase: 'synced', problem: null, lastSync: this.now() };
    this.emit();
    const changed =
      text.written.length + text.created.length + text.renamed.length + text.trashed.length;
    const moved = (files?.uploaded.length ?? 0) + (files?.downloaded.length ?? 0);
    const fields = mine?.written.length ?? 0;
    if (text.uploaded || changed > 0 || fields > 0 || moved > 0)
      this.options.log(
        `space ${space}: ${changed} lists changed here, ${fields} with your fields, ${moved} attachments moved${text.uploaded ? ', uploaded' : ''}`,
      );
    // Lists changed here during the round: their turn comes in a moment.
    if (text.skipped.length > 0 || (mine?.skipped.length ?? 0) > 0 || mine?.moved)
      this.soon(runner);
    // A list that came here may be one that left another space: the copy there goes next.
    if (text.created.length > 0)
      for (const other of this.runners.values()) if (other !== runner) this.soon(other);
  }

  /** A round stopped: its status, and whether and when to try again. */
  private async failed(
    runner: Runner,
    store: SpaceStore,
    error: unknown,
    name: string,
    drive: SpaceStatus['full'] = 'space',
  ): Promise<void> {
    const { space } = runner.link;
    // Recorded before the round ends, so the space reads as ended at once; only when the space's
    // own file is gone (an attachments file's 404 is no end: the S3 review).
    if (
      error instanceof SpaceStoreError &&
      error.problem === 'gone' &&
      (await store.info(runner.link.fileId).then(
        () => false,
        (again: unknown) => again instanceof SpaceStoreError && again.problem === 'gone',
      ))
    )
      await this.options.onGone?.(space);
    const result = verdict(
      error,
      name,
      PROVIDER_NAMES[readAccountKey(keyOf(runner.link)).provider].drive,
      this.options.here ?? 'this PC',
    );
    // A file here that stays unreadable: said after a few rounds, still retried.
    runner.stalled = result.again ? runner.stalled + 1 : 0;
    if (
      result.again &&
      runner.stalled >= STALLED_ROUNDS &&
      error instanceof SpaceFolderError &&
      error.problem !== 'waiting'
    )
      this.set(runner, 'attention', `${name}: ${error.message}`);
    else
      this.set(
        runner,
        result.phase,
        result.problem,
        error instanceof SpaceStoreError && error.problem === 'quota' ? drive : undefined,
      );
    if (result.phase === 'attention' || !(error instanceof SpaceStoreError))
      this.options.log(`space ${space}: ${String(error)}`);
    if (result.retry) this.retry(runner);
    else if (result.again) this.soon(runner);
  }

  /** The members changed (an invite): their names are asked again at the next round. */
  askPeopleSoon(space: string): void {
    const runner = this.runners.get(space);
    if (runner) runner.peopleAt = 0;
  }

  /** The members' names as the provider reports them, into `people.json` (at most hourly). */
  private async askPeople(runner: Runner, store: SpaceStore, data: SpaceSyncData): Promise<void> {
    const now = this.now();
    if (now - runner.peopleAt < PEOPLE_EVERY_MS) return;
    // Marked before asking: an invite meanwhile (`askPeopleSoon`) resets it, and that stands.
    runner.peopleAt = now;
    try {
      const members = await store.members(runner.link.fileId);
      const before = (await data.readMeta('people.json')) ?? undefined;
      await data.writeMeta('people.json', withMembers(before, members, new Date(now)));
    } catch (error) {
      // Names are a nicety: a provider that won't say leaves the last ones (the round goes on).
      if (!(error instanceof SpaceStoreError)) throw error;
    }
  }

  private soon(runner: Runner): void {
    this.timers.clearTimeout(runner.retry);
    runner.retry = this.timers.setTimeout(
      () => void this.request(runner.link.space),
      AFTER_CHANGE_MS,
    );
  }

  private retry(runner: Runner): void {
    this.timers.clearTimeout(runner.retry);
    runner.retry = this.timers.setTimeout(
      () => void this.request(runner.link.space),
      runner.retryDelay,
    );
    runner.retryDelay = Math.min(runner.retryDelay * 2, EVERY_MS);
  }
}
