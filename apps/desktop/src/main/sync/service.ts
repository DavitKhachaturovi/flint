/**
 * Google Drive sync in the running app (SYNC-01, D-161, docs/05 §5): signs in, runs the engine
 * 5 s after a change, every 3 minutes, on waking and when the network is back, and on Sync now;
 * one run at a time; reports its status to the windows. Local data is never changed by a problem.
 */
import {
  DriveError,
  MoveError,
  MOVED_AFTER_MS,
  SyncEngine,
  cancelMove,
  countConflicts,
  emptyState,
  followMove,
  leftHalfWay,
  movePlace,
  sideOf,
  type Drive,
  type LocalSide,
  type MoveOptions,
  type Moved,
  type SyncApp,
  type SyncDevice,
  type SyncReport,
  type SyncState,
} from '@flint/core/sync';
import type {
  SyncAction,
  SyncConflict,
  SyncDeviceView,
  SyncEverythingPreview,
  SyncMode,
  SyncNewerItem,
  SyncPhase,
  SyncProblem,
  SyncProvider,
  SyncStatusView,
} from '../../shared/sync.js';
import { PROVIDERS } from '../../shared/providers.js';
import { PROVIDER_NAMES, accountKey } from '../spaces/accounts.js';
import { signInProblem } from './oauth.js';
import type { FileContent } from './change-feed.js';
import type { Account, SyncStore } from './store.js';

export const AFTER_CHANGE_MS = 5_000;
export const EVERY_MS = 3 * 60_000;
/** A change here goes up this soon (D-161 with the spaces preview's speed-up, 11 Dec 2026). */
export const QUICK_AFTER_CHANGE_MS = 1_000;

/** One place your own lists can sync with: its sign-in and its files, real or (test runs) fake. */
export interface PlaceConnection {
  /** Whether this build can sync with it at all (Google: a client ID, docs/06 §6). */
  readonly available: boolean;
  /**
   * Opens the sign-in; resolves with the account. `hint`: the address to sign in with again.
   */
  signIn(hint?: string): {
    readonly result: Promise<Account>;
    cancel(): void;
  };
  /** The files of a signed-in account. `signal`: ends its requests (an engine that was replaced). */
  drive(account: Account, signal?: AbortSignal): Drive;
  /** Opens a web page (its folder or trash) in the browser. */
  open(url: string): void;
  folderUrl(id: string, account: Account): string | Promise<string>;
  fileUrl(id: string, account: Account): string | Promise<string>;
  readonly trashUrl: string;
}

/** Google's, which also has the picker that lets `drive.file` open a space's files. */
export interface SyncConnection extends PlaceConnection {
  /**
   * SPACE-06 (D-189 Q6, S3b): the sign-in with Google's picker showing only these files (a space's
   * two); resolves with the account chosen and the files picked (`drive.file` opens only those).
   */
  pickSpace(fileIds: readonly string[]): {
    readonly result: Promise<{ email: string; refreshToken: string; picked: readonly string[] }>;
    cancel(): void;
  };
}

export interface SyncServiceOptions {
  readonly store: SyncStore;
  readonly connection: SyncConnection;
  /** OneDrive, the other place (D-197). */
  readonly microsoft?: PlaceConnection;
  readonly local: LocalSide;
  /** `Flint` (installed) or `Flint (development)` (D-161 Q7). */
  readonly folderName: string;
  /** SYNC-02: this app and its version, for Drive's device list. */
  readonly app: SyncApp;
  /** For tests: how long the first look at the start may take. */
  readonly lookMs?: number;
  /** SYNC-02, Update Flint: checks for an update (APP-06). */
  readonly checkForUpdates?: () => void;
  /** Lists, notes and groups on this PC, for counts and group membership. */
  readonly items: () => Promise<
    readonly {
      readonly id: string;
      readonly name: string;
      readonly mode: 'tasks' | 'note';
      readonly group: string | null;
    }[]
  >;
  readonly groups: () => Promise<
    readonly { readonly id: string; readonly lists: readonly string[] }[]
  >;
  readonly log: (message: string) => void;
  /** Called whenever the status changes (main sends it to the windows). */
  readonly onStatus: (status: SyncStatusView) => void;
  /**
   * This PC's account was connected, signed in again or disconnected: spaces and the change feed
   * use it too, from now on (they only learned of it at the next start).
   */
  readonly onAccount?: () => Promise<void>;
  /** The other connected Google accounts: one can start syncing here, and stopping keeps it. */
  readonly accounts: {
    get(key: string): Promise<Account | null>;
    keep(account: Account): Promise<void>;
    remove(key: string): Promise<void>;
  };
  /** The browser sign-in ended (done or failed): Flint comes back to the front. */
  readonly onSignInEnded?: () => void;
}

const keyOf = (account: Pick<Account, 'email' | 'provider'>): string =>
  accountKey(account.provider, account.email);
const sameAccount = (
  one: Pick<Account, 'email' | 'provider'> | null,
  other: Pick<Account, 'email' | 'provider'>,
): boolean => one !== null && keyOf(one) === keyOf(other);
const providerOf = (account: Pick<Account, 'provider'> | null): SyncProvider =>
  account?.provider ?? 'google';

/** This PC's own files couldn't be written. */
class CantSave extends Error {}

/** How long the first look at the start may take: local files take a few milliseconds. */
const LOOK_MS = 10_000;

/** How often a move that waits for something small is tried before it is given up. */
const MOVE_TRIES = 5;

/** What answers at once and changes nothing, whoever asks. */
const ASKED = new Set<PropertyKey>(['now', 'busy', 'elsewhere', 'holds']);

/** `target`, refusing every call once `inCharge` says no (an engine that was replaced). */
function whileInCharge<T extends object>(
  target: T,
  inCharge: () => boolean,
  /** Its calls under way are here until they end. */
  calls: Set<Promise<unknown>>,
): T {
  return new Proxy(target, {
    get(of, key) {
      const value: unknown = Reflect.get(of, key, of);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        if (!inCharge() && !ASKED.has(key))
          return Promise.reject(new Error('sync: stopped meanwhile'));
        const answer: unknown = Reflect.apply(value, of, args);
        if (answer instanceof Promise) {
          const call: Promise<void> = answer.then(
            () => void calls.delete(call),
            () => void calls.delete(call),
          );
          calls.add(call);
        }
        return answer;
      };
    },
  });
}

export class SyncService {
  private readonly options: SyncServiceOptions;
  private state: SyncState = emptyState();
  private account: Account | null = null;
  private engine: SyncEngine | null = null;
  private phase: SyncPhase = 'disconnected';
  private problem: SyncProblem | null = null;
  private lastReport: SyncReport | null = null;
  private conflicts: SyncConflict[] = [];
  /** SYNC-02: Drive's devices as last read, and the items that wait for a newer Flint. */
  private devices: readonly SyncDevice[] = [];
  private newer: SyncNewerItem[] = [];
  private signing: { cancel(): void } | null = null;
  private signingAt: SyncProvider = 'google';
  private signingWhy: 'start' | 'again' | 'switch' | 'follow' = 'start';
  /** D-197: where another device moved your lists, as last read. */
  private moved: Moved | null = null;
  /** The move under way here, and how far it is. */
  private move: {
    /** Where this PC moves your lists; null while it follows another one's move. */
    readonly to: SyncProvider | null;
    done: number;
    total: number;
    waits: string | null;
    tries: number;
  } | null = null;
  private giveUp = false;
  /** Why the last switch, or going along with one, failed. */
  private switchError: string | null = null;
  private switchOther = false;
  /** Why the last sign-in failed, for Settings → Sync (cleared by the next try). */
  private connectError: string | null = null;
  private running: Promise<void> | null = null;
  /** The first look at the start (D-202): no sync or move begins before it has ended. */
  private looking: Promise<void> | null = null;
  /** Starting, connecting, stopping, disconnecting, signing in again: one at a time, in order. */
  private turn: Promise<unknown> = Promise.resolve();
  /** Which engine is in charge: what an earlier one still does comes to nothing. */
  private charge = 0;
  /** Ends the current engine's requests to Drive. */
  private requests = new AbortController();
  /** The current engine's calls under way, and those earlier engines left behind. */
  private calls = new Set<Promise<unknown>>();
  private leftover: Promise<unknown> = Promise.resolve();
  private queued = false;
  private changeTimer: NodeJS.Timeout | undefined;
  /** The first change's timer (a second, not restarted by the next ones). */
  private quickTimer: NodeJS.Timeout | undefined;
  private everyTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private retryDelay = 2_000;
  private stopped = false;

  constructor(options: SyncServiceOptions) {
    this.options = options;
  }

  /** Loads the account and state; starts syncing when connected. */
  async start(): Promise<void> {
    if (!this.options.connection.available) {
      this.phase = 'unavailable';
      this.emit();
      return;
    }
    // In its turn: an account disconnected while it is still read and decrypted isn't used after.
    await this.inTurn(async () => {
      this.state = await this.options.store.readState();
      this.account = await this.options.store.readAccount();
      if (!this.account) {
        this.phase = 'disconnected';
        this.emit();
        return;
      }
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
      this.emit();
      // Before anything can be typed, and before a move that is left asks the network (D-202).
      this.looking = this.lookFirst();
      await this.looking;
      if (this.stopped) return;
      this.schedule();
      if (this.state.moving && !this.state.moving.dropped) this.resumeMove();
      else if (this.state.mode !== null) void this.request();
    });
  }

  /**
   * The first look at the lists written before a stop. One that can't be read for a long time (a
   * folder on a network drive that is offline) doesn't hold up the start: its late answer is not used.
   */
  private async lookFirst(): Promise<void> {
    const limit = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(() => {
        limit.abort();
        this.options.log('look: given up, a list takes too long to read');
        done();
      }, this.options.lookMs ?? LOOK_MS);
    });
    const look = this.engine?.look(limit.signal).catch((error: unknown) => {
      this.options.log(`look: ${String(error)}`);
    });
    await Promise.race([look, late]);
    clearTimeout(timer);
    this.looking = null;
  }

  /** Whether sync's session may reach Google now (docs/05 §5): connected with it, or signing in. */
  networkAllowed(): boolean {
    return (
      (this.account !== null && providerOf(this.account) === 'google') ||
      (this.signing !== null && this.signingAt === 'google')
    );
  }

  /**
   * A new engine. One before it may still be waiting for Drive: from here on it can't start to read,
   * write or delete anything (as if Flint had been closed at that point). A call it had already made
   * ends as it will, its requests cut short; the new engine's first run waits for that, so nothing
   * of the old one lands after something of the new.
   */
  private makeEngine(): void {
    this.release();
    if (!this.account) return;
    const mine = this.charge;
    const { calls } = this;
    const inCharge = (): boolean => this.charge === mine;
    const bound = <T extends object>(target: T): T => whileInCharge(target, inCharge, calls);
    // Its own copy: what an earlier engine still notes isn't in it.
    this.state = structuredClone(this.state);
    this.engine = new SyncEngine({
      drive: bound(this.place().drive(this.account, this.requests.signal)),
      local: bound(this.options.local),
      bases: bound(this.options.store.bases),
      state: this.state,
      folderName: this.options.folderName,
      app: this.options.app,
      save: () => (inCharge() ? this.save() : Promise.resolve()),
    });
  }

  /** A place, by its provider; this PC's own when not said. */
  private place(provider: SyncProvider = providerOf(this.account)): PlaceConnection {
    const place = provider === 'google' ? this.options.connection : this.options.microsoft;
    if (!place) throw new Error(`no connection to ${provider}`);
    return place;
  }

  private release(): void {
    this.charge++;
    this.requests.abort();
    this.requests = new AbortController();
    this.leftover = Promise.allSettled([this.leftover, ...this.calls]);
    this.calls = new Set();
    this.engine = null;
    this.running = null;
    this.queued = false;
  }

  private schedule(): void {
    clearInterval(this.everyTimer);
    this.everyTimer = setInterval(() => void this.request(), EVERY_MS);
    this.everyTimer.unref?.();
  }

  /**
   * The Flint folder changed (Workspace.onChange): sync a second after the first change, not
   * restarted by the next ones (the spaces preview: 5 s after the last change was slow).
   */
  changed(): void {
    if (!this.engine || this.state.mode === null || this.quickTimer) return;
    this.quickTimer = setTimeout(() => {
      this.quickTimer = undefined;
      void this.request();
    }, QUICK_AFTER_CHANGE_MS);
    this.quickTimer.unref?.();
  }

  /**
   * Drive's change feed says these files of this account changed: sync now, unless all of them hold
   * what this PC wrote itself a moment ago (D-199).
   */
  remoteChanged(
    fileIds: ReadonlySet<string> = new Set(),
    contents: ReadonlyMap<string, FileContent> = new Map(),
  ): void {
    const { engine } = this;
    const own = (id: string): boolean => {
      const now = contents.get(id);
      return now !== undefined && engine?.knows(id, now.name, now.revision, now.folder) === true;
    };
    if (fileIds.size > 0 && [...fileIds].every(own)) return;
    void this.request();
  }

  /** Woken from sleep, or back online: now. */
  wake(): void {
    this.wakeMove?.();
    if (this.phase === 'offline' || this.phase === 'synced' || this.phase === 'attention')
      void this.request();
  }

  /** Asks for a run; one runs at a time, and one more queues behind it. */
  request(): Promise<void> {
    if (!this.engine || this.state.mode === null || this.stopped) return Promise.resolve();
    if (this.looking) return this.looking.then(() => this.request());
    // A move syncs by itself what it needs to; one that stopped goes on before anything else.
    if (this.move) return Promise.resolve();
    if (this.state.moving && !this.state.moving.dropped) {
      this.resumeMove();
      return Promise.resolve();
    }
    if (this.running) {
      this.queued = true;
      return this.running;
    }
    const run = this.runOnce().finally(() => {
      // Another engine took over meanwhile: its runs are its own.
      if (this.running !== run) return;
      this.running = null;
      if (this.queued) {
        this.queued = false;
        void this.request();
      }
    });
    this.running = run;
    return run;
  }

  private async runOnce(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    clearTimeout(this.retryTimer);
    this.phase = 'syncing';
    this.emit();
    await this.leftover;
    if (this.engine !== engine) return;
    // A move given up before: what it had copied goes, once the other place can be reached.
    if (this.state.moving?.dropped) await this.clearMove();
    // (It had been marked after all, and goes on now.)
    if (this.engine !== engine || this.move) return;
    const began = performance.now();
    const report = await engine.run();
    const took = ((performance.now() - began) / 1000).toFixed(1);
    // Stopped, or signed in again, while it ran: what it says is no longer about this.
    if (this.engine !== engine) return;
    this.lastReport = report;
    await this.options.store
      .writeState(this.state)
      .catch((error: unknown) => this.options.log(`sync state: ${String(error)}`));
    if (this.engine !== engine) return;
    switch (report.status) {
      case 'synced':
        this.phase = 'synced';
        this.problem = null;
        this.retryDelay = 2_000;
        break;
      case 'offline':
        this.phase = 'offline';
        this.problem = null;
        this.retry();
        break;
      case 'auth':
        this.phase = 'attention';
        this.problem = { kind: 'auth', message: 'Sign in again' };
        break;
      case 'quota':
        this.phase = 'attention';
        this.problem = {
          kind: 'quota',
          message: `${this.driveName()} is full`,
          files: report.didNotFit,
          waiting: report.waiting,
        };
        break;
      case 'folder-gone':
        this.phase = 'attention';
        this.problem = {
          kind: 'folder-gone',
          message: `The Flint folder is in ${this.driveName()}'s trash`,
        };
        break;
      case 'error':
        this.phase = 'attention';
        this.problem = { kind: 'error', message: report.message ?? 'Sync failed' };
        this.options.log(`sync failed: ${report.message ?? ''}`);
        this.retry();
        break;
      case 'moved':
        // D-197: another device moved your lists; this one goes along when asked to. The regular
        // runs keep looking: they may come back.
        this.phase = 'moved';
        this.problem = null;
        this.moved = report.moved ?? null;
        break;
      case 'filling':
        this.phase = 'attention';
        this.problem = {
          kind: 'filling',
          message: `${report.filling || 'Another device'} is copying your lists here`,
        };
        break;
      case 'update': {
        // SYNC-02 (D-166): nothing was read or written; the regular runs keep checking.
        const by = report.raisedBy;
        this.phase = 'attention';
        this.problem = {
          kind: 'update',
          message: 'Update Flint to keep syncing',
          raisedBy: by
            ? `${by.name} ${by.version}`.trim() + (by.device ? ` on ${by.device}` : '')
            : null,
        };
        if (this.problemLogged !== report.message) {
          this.problemLogged = report.message ?? '';
          this.options.log(`sync paused: ${report.message ?? ''}`);
        }
        break;
      }
    }
    if (report.status !== 'update') this.problemLogged = '';
    if (report.status !== 'moved' && report.status !== 'offline') this.moved = null;
    if (report.driveSync !== undefined) this.driveSync = report.driveSync;
    if (report.devices.length > 0) this.devices = report.devices;
    if (report.status === 'synced' || report.status === 'quota') {
      const items = await this.options.items();
      if (this.engine !== engine) return;
      this.newer = report.newer.map((listId) => ({
        listId,
        name: items.find((item) => item.id === listId)?.name ?? listId,
      }));
    }
    if (report.downloaded.length > 0 || report.uploaded.length > 0) {
      this.options.log(
        `sync: ${report.downloaded.length} written here, ${report.uploaded.length} to Drive, in ${took} s`,
      );
    }
    await this.countConflicts();
    if (this.engine !== engine) return;
    this.emit();
    // Another PC wrote while this run did, or a note was being typed in: again in a moment.
    if (report.again) {
      this.logAgain(report.againWhy);
      clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => void this.request(), AFTER_CHANGE_MS);
      this.changeTimer.unref?.();
    }
  }

  /** The sync version this PC's place needs, as last read. */
  private driveSync = 1;

  private driveName(provider: SyncProvider = providerOf(this.account)): string {
    return PROVIDER_NAMES[provider].drive;
  }

  /** SYNC-02: the pause last logged, so a run every 3 minutes logs it once. */
  private problemLogged = '';

  /** SYNC-02: Settings → Sync's devices: this PC first, then the others by when they last synced. */
  private deviceViews(): SyncDeviceView[] {
    const device = this.options.local.device;
    const views = this.devices.map((entry) => ({
      device: entry.device,
      app: `${entry.name} ${entry.version}`.trim(),
      seen: entry.device === device ? (this.state.lastSync ?? entry.seen) : entry.seen,
      behind: entry.sync < this.driveSync,
    }));
    return views.sort((a, b) =>
      a.device === device ? -1 : b.device === device ? 1 : b.seen - a.seen,
    );
  }

  /** D-181: the reason last logged for running again, and how many runs in a row gave it. */
  private againLogged = { text: '', count: 0 };

  /**
   * D-181: why a run asks for another, in the log: a new reason at once, the same one again after
   * 10, 100 and 1000 runs in a row (so a run every few seconds doesn't fill the log).
   */
  private logAgain(why: readonly string[]): void {
    const text = why.length > 0 ? why.join('; ') : 'no reason given';
    if (text === this.againLogged.text) {
      const count = ++this.againLogged.count;
      if (count === 10 || count === 100 || count === 1000)
        this.options.log(`sync: again, the same ${count} runs in a row: ${text}`);
      return;
    }
    this.againLogged = { text, count: 1 };
    this.options.log(
      `sync: again in ${AFTER_CHANGE_MS / 1000} s (this PC is ${this.options.local.device}): ${text}`,
    );
  }

  /** Offline or failed: again by itself, backing off up to the 3-minute cycle (D-161 Q8). */
  private retry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.request(), this.retryDelay);
    this.retryTimer.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, EVERY_MS);
  }

  /** Unresolved conflict callouts in synced lists and notes (the popover, the note's chip). */
  async countConflicts(): Promise<void> {
    const items = await this.options.items();
    const out: SyncConflict[] = [];
    for (const id of Object.keys(this.state.items)) {
      const text = await this.options.local.read(id);
      if (text === null) continue;
      // Callouts in notes, and in task bodies (indented under their task).
      const count = countConflicts(text.replace(/^[ \t]+(?=>[ \t]?\[!conflict\])/gim, ''));
      if (count > 0)
        out.push({ listId: id, name: items.find((item) => item.id === id)?.name ?? id, count });
    }
    this.conflicts = out;
  }

  private emit(): void {
    this.options.onStatus(this.status());
  }

  status(): SyncStatusView {
    const report = this.lastReport;
    // From the first moment: the move itself is noted only once this PC's changes are settled and
    // the new place is looked at, seconds later.
    const movingTo = this.move && (this.state.moving?.to.provider ?? this.move.to);
    return {
      // A sign-in open in the browser is what the windows show, whatever a sync does meanwhile.
      phase: this.signing
        ? 'signing-in'
        : this.move
          ? movingTo
            ? 'moving'
            : 'syncing'
          : this.phase,
      provider: providerOf(this.account),
      moving:
        this.move && movingTo
          ? {
              to: movingTo,
              done: this.move.done,
              total: this.move.total,
              settled: this.state.moving?.marked === true,
              waits: this.move.waits,
            }
          : null,
      moved: this.moved
        ? {
            provider: this.moved.provider,
            account: this.moved.account,
            device: this.moved.device,
            at: this.moved.at,
          }
        : null,
      switchError: this.switchError,
      switchOther: this.switchOther,
      signing: this.signing ? { provider: this.signingAt, why: this.signingWhy } : null,
      left: this.state.left,
      email: this.account?.email ?? null,
      lastSync: this.state.lastSync,
      folderId: this.state.folderId,
      // Before the first sync made it: the folder it will be (D-161 Q7).
      folderPath:
        this.state.folderPath ??
        (providerOf(this.account) === 'google'
          ? `My Drive › ${this.options.folderName}`
          : 'My files › Apps › Flint'),
      mode: this.state.mode,
      synced: Object.keys(this.state.items),
      syncedGroups: this.state.groups
        .map((group) => group.id)
        .filter((id) => this.engine?.wanted(id, () => []) ?? false),
      notices: [...this.state.notices],
      problem: this.problem,
      conflicts: this.conflicts,
      remoteOnly: report?.remoteOnly ?? [],
      remoteGroups: report?.remoteGroups ?? this.state.groups,
      linked: this.state.linked,
      device: this.options.local.device,
      connectError: this.connectError,
      devices: this.account ? this.deviceViews() : [],
      newer: this.newer,
    };
  }

  /** What Chosen → Everything would do (D-161 Q9). */
  async previewEverything(): Promise<SyncEverythingPreview> {
    const items = await this.options.items();
    const start = items.filter((item) => !this.state.items[item.id]).length;
    const remote = this.lastReport?.remoteOnly ?? [];
    const stoppedHere = remote.filter((item) => this.state.stopped.includes(item.listId)).length;
    return { start, fromDrive: remote.length, stoppedHere };
  }

  private async save(): Promise<void> {
    await this.options.store.writeState(this.state);
  }

  /** Stop syncing a list or group (here, or everywhere), saved; false when not connected. */
  private async stopNow(id: string, everywhere: boolean): Promise<boolean> {
    if (!this.engine) return false;
    const groups = await this.options.groups();
    this.engine.stop(
      [id],
      everywhere,
      (group) => groups.find((each) => each.id === group)?.lists ?? [],
    );
    // Stopped here: no longer counted as synced at once.
    for (const each of [id, ...(groups.find((group) => group.id === id)?.lists ?? [])]) {
      if (!everywhere) delete this.state.items[each];
    }
    await this.save();
    this.emit();
    return true;
  }

  /**
   * SPACE-07 (D-190): before a list's file leaves Personal (Move to space), syncing stops for it on
   * this PC, so the next round never reads it as deleted (Drive and the other devices keep it).
   * Resolves once no round that may have read it before is still running (one already under way
   * finishes first: it must not read or write the file mid-move) and the stop is saved; it starts
   * no round of its own (the caller asks for one after the move, without waiting). Saved again
   * after that round: its own state write may have begun before the stop and landed after it, and
   * a crash then would bring the list back as synced and missing (the review of preview 3).
   */
  async stopHereBeforeMove(id: string, to: string | null = null): Promise<boolean> {
    if (!this.engine) return false;
    const { engine } = this;
    if (to !== null) await engine.leaves(id, to);
    // Whether it synced here before: a move that then doesn't happen starts it again.
    const groups = await this.options.groups();
    const was = this.engine.wanted(id, (list) =>
      groups.filter((group) => group.lists.includes(list)).map((group) => group.id),
    );
    if (!(await this.stopNow(id, false))) return false;
    const running = this.running;
    if (running) {
      await running.catch(() => undefined);
      // (That round may have synced it once more.)
      if (to !== null && this.engine === engine && this.state.items[id]) {
        await engine.leaves(id, to);
        delete this.state.items[id];
      }
      await this.save();
    }
    return was;
  }

  /**
   * SPACE-07: after a move (or its Undo or Redo) for which `stopHereBeforeMove` stopped syncing:
   * a list still in Personal (the move refused, or something else undone) syncs again if it did
   * before; a list that left only gets the round that tells Drive. Neither is waited for.
   */
  afterMove(id: string, wasSynced: boolean, stillHere: boolean, as = id): void {
    if (stillHere && wasSynced) {
      void this.act({ kind: 'start', id });
      return;
    }
    this.engine?.left(id, as, Date.now() + MOVED_AFTER_MS);
    void this.save().then(() => this.request());
  }

  /** D-224 Q5: your own drive has that list, and it comes here once no space here has it. */
  offers(listId: string): boolean {
    const yes =
      this.state.mode === 'everything' &&
      !this.state.stopped.includes(listId) &&
      this.lastReport?.remoteOnly.some((item) => item.listId === listId) === true;
    // (Its copy in a space goes now: the next round brings it.)
    if (yes) setTimeout(() => void this.request(), 1_000).unref?.();
    return yes;
  }

  /** D-224 Q5: a space changed here: a list that moved there on another device may have come. */
  spacesChanged(): void {
    const { engine } = this;
    void engine?.moversWait().then(
      (some) => some && this.engine === engine && void this.request(),
      () => undefined,
    );
  }

  async act(action: SyncAction): Promise<void> {
    switch (action.kind) {
      case 'connect':
        return action.account === undefined
          ? this.connect(action.mode ?? null, action.provider)
          : this.connectWith(action.account, action.mode ?? null);
      case 'cancel-connect':
        this.signing?.cancel();
        return;
      case 'switch':
        return this.switchTo(action.to, action.account);
      case 'cancel-switch':
        if (!this.move) {
          this.switchError = null;
          this.switchOther = false;
          this.emit();
          return;
        }
        // (Too late once the other devices know: the move is only finished then.)
        this.giveUp = true;
        this.wakeMove?.();
        return;
      case 'follow':
        return this.follow(action.other === true);
      case 'stop-syncing':
        return this.stopSyncing();
      case 'sync-now':
        return this.request();
      case 'mode':
        return this.setMode(action.mode);
      case 'choose':
        return this.choose(action.ids);
      case 'start': {
        if (!this.engine) return;
        this.engine.start([action.id]);
        if (this.state.mode === 'everything') this.state.chosen = [];
        await this.save();
        this.emit();
        return this.request();
      }
      case 'stop': {
        if (!(await this.stopNow(action.id, action.everywhere))) return;
        return this.request();
      }
      case 'dismiss-notice':
        this.state.notices = this.state.notices.filter((id) => id !== action.id);
        await this.save();
        this.emit();
        return;
      case 'open-drive':
        await this.openPlace(action.id);
        return;
      case 'restore-in-drive':
        this.place().open(this.place().trashUrl);
        return;
      case 'free-space':
        this.place(action.provider).open(PROVIDERS[action.provider].storage);
        return;
      case 'update-flint':
        this.options.checkForUpdates?.();
        return;
      case 'new-folder':
        // Start a new folder: what this PC syncs goes up into a fresh "Flint" folder. (Not when it is
        // known where your lists went: this PC goes along there.)
        if (this.moved) return;
        this.state.folderId = null;
        this.state.folderPath = null;
        this.state.items = {};
        this.state.attachments = {};
        this.state.groups = [];
        await this.options.store.forgetBases();
        this.makeEngine();
        this.problem = null;
        await this.save();
        return this.request();
    }
  }

  /** Opens the Flint folder, or a synced list's file, in the browser. */
  private async openPlace(id?: string): Promise<void> {
    const { account } = this;
    if (!account) return;
    const place = this.place();
    const file = id === undefined ? undefined : this.state.items[id];
    try {
      if (file) place.open(await place.fileUrl(file.fileId, account));
      else if (id === undefined && this.state.folderId)
        place.open(await place.folderUrl(this.state.folderId, account));
    } catch (error) {
      this.options.log(`not opened: ${String(error)}`);
    }
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  private async connect(
    mode: SyncMode | null,
    provider: SyncProvider = providerOf(this.account),
  ): Promise<void> {
    const place = this.place(provider);
    // (Signing in again is with the place your lists are in; another one is a switch.)
    if (!place.available || this.signing || (this.account && provider !== providerOf(this.account)))
      return;
    this.connectError = null;
    // Signed out: the same account again, unless another one is chosen on Google's page.
    this.signingAt = provider;
    this.signingWhy = this.account ? 'again' : 'start';
    const signIn = place.signIn(this.account?.email);
    this.signing = signIn;
    this.emit();
    let account: Account;
    try {
      account = await signIn.result;
    } catch (error) {
      if (this.signing !== signIn) return;
      this.options.log(`sign-in: ${error instanceof Error ? error.message : String(error)}`);
      if (!(error instanceof Error && error.name === 'SignInCancelled'))
        this.connectError = signInProblem(error);
      this.signing = null;
      this.emit();
      this.options.onSignInEnded?.();
      return;
    }
    // Stopped or disconnected meanwhile: an answer that comes all the same changes nothing.
    if (this.signing !== signIn) return;
    await this.inTurn(async () => {
      if (this.signing !== signIn) return;
      try {
        await this.adopt(account, mode);
      } finally {
        this.signing = null;
        this.emit();
      }
    });
    this.options.onSignInEnded?.();
    if (this.state.moving && !this.state.moving.dropped) this.resumeMove();
    else if (this.state.mode !== null) await this.request();
  }

  /** Your own lists start syncing with an account that is already connected: no new sign-in. */
  private async connectWith(key: string, mode: SyncMode | null): Promise<void> {
    if (this.signing) return;
    const started = await this.inTurn(async () => {
      // As it is now that it's this one's turn: started, or the account gone, meanwhile.
      if (this.account || this.signing) return false;
      const account = await this.options.accounts.get(key);
      if (!account || !this.place(providerOf(account)).available) {
        this.connectError = 'that account is no longer connected here';
        this.emit();
        return false;
      }
      this.connectError = null;
      await this.adopt(account, mode);
      return true;
    });
    if (started && this.state.mode !== null) await this.request();
  }

  /** From a sign-in's answer, or a connected account, to an engine for it. */
  private async adopt(account: Account, mode: SyncMode | null): Promise<void> {
    const before = this.account;
    const other = before !== null && !sameAccount(before, account);
    // Connected already: signing in again, whoever noticed that it was needed (the change feed can
    // before a sync does). What syncs stays as it was chosen.
    const again = before !== null && this.state.mode !== null;
    try {
      if (!again || other) {
        // What was synced before goes first: closed half-way, Flint never has a new account beside
        // records of another Drive, whose lists would read as deleted there.
        this.release();
        const { chosen, stopped } = this.state;
        this.state = again
          ? { ...emptyState(), mode: this.state.mode, chosen, stopped }
          : { ...emptyState(), mode };
        this.state.provider = providerOf(account);
        this.forgetView();
        await this.save();
        await this.options.store.forgetBases();
      }
      // Another account than the one that was signed out: that one stays, its spaces may need it.
      if (other) await this.options.accounts.keep(before);
      await this.options.store.writeAccount(account);
      this.account = account;
      // Its copy among the other accounts, if it had one, would only grow old.
      await this.options.accounts.remove(keyOf(account));
    } catch (error) {
      // Its files couldn't be written (a full disk, a locked file): as they are now, and said.
      this.options.log(`sync not started: ${String(error)}`);
      this.connectError = 'Flint couldn’t save it on this PC';
      this.account = await this.options.store.readAccount();
      this.state = await this.options.store.readState();
    }
    await this.options.onAccount?.();
    this.problem = null;
    this.move = null;
    this.makeEngine();
    this.phase = !this.account ? 'disconnected' : this.state.mode === null ? 'setup' : 'synced';
    if (this.account) this.schedule();
    this.emit();
  }

  /** The provider replaced this account's sign-in (Microsoft's, at every renewal): kept. */
  async renewed(account: Account): Promise<boolean> {
    if (!sameAccount(this.account, account)) return false;
    this.account = account;
    // In its turn, and only if it is still this PC's then: written after a Disconnect it would be
    // back on disk.
    return this.inTurn(async () => {
      if (!sameAccount(this.account, account)) return false;
      await this.options.store.writeAccount(this.account ?? account);
      return true;
    });
  }

  // ── From one place to the other (D-197) ─────────────────────────────────────────────────────

  /** The account to use there: a connected one, or whoever signs in; null when nobody did. */
  private async accountAt(
    provider: SyncProvider,
    why: 'switch' | 'follow',
    key: string | null,
    hint?: string,
  ): Promise<Account | null> {
    const known = key === null ? null : await this.options.accounts.get(key);
    if (known && providerOf(known) === provider) return known;
    this.signingAt = provider;
    this.signingWhy = why;
    const signIn = this.place(provider).signIn(hint);
    this.signing = signIn;
    this.emit();
    try {
      const account = await signIn.result;
      if (this.signing !== signIn) return null;
      // Among the connected accounts from here on: also if the switch fails, or Flint closes.
      await this.options.accounts.keep(account);
      await this.options.onAccount?.();
      return account;
    } catch (error) {
      if (this.signing === signIn && !(error instanceof Error && error.name === 'SignInCancelled'))
        this.switchError = signInProblem(error);
      this.options.log(`sign-in: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      if (this.signing === signIn) this.signing = null;
      this.emit();
      this.options.onSignInEnded?.();
    }
  }

  private async switchTo(to: SyncProvider, key?: string): Promise<void> {
    if (!this.account || this.state.mode === null || this.signing || this.move) return;
    if (to === providerOf(this.account) || !this.place(to).available) return;
    this.switchError = null;
    this.switchOther = false;
    const from = this.account;
    const account = await this.accountAt(to, 'switch', key ?? null);
    // Stopped, disconnected or moved in another way while the browser was open.
    if (!account || this.account !== from || this.move) return;
    // One given up before is taken away first; one the other devices know of is finished.
    if (this.state.moving && !this.state.moving.marked) await this.clearMove();
    if (this.state.moving && !this.state.moving.marked) {
      this.switchError = `${this.driveName(to)} can’t be reached now. Nothing changed.`;
      this.emit();
      return;
    }
    await this.runMove(account);
  }

  /** After a new engine: the move the one before was at goes on, or a sync. */
  private goOn(): void {
    if (this.state.moving && !this.state.moving.dropped) this.resumeMove();
    else void this.request();
  }

  /** At the start: a move that Flint was closed in goes on. */
  private resumeMove(): void {
    void (async () => {
      const { moving } = this.state;
      if (!moving) return;
      const { id, to } = moving;
      const account = await this.options.accounts.get(accountKey(to.provider, to.account));
      // Asked for twice, it may be done by now: only the very same move goes on.
      if (this.move || this.state.moving?.id !== id || this.state.moving.dropped) return;
      if (account) return this.runMove(account);
      // Its account is no longer connected here.
      if (!this.state.moving?.marked) {
        await this.dropMove();
        await this.request();
        return;
      }
      this.switchError = `Sign in to ${this.driveName(to.provider)} to finish moving your lists.`;
      this.emit();
    })().catch((error: unknown) => this.options.log(`move: ${String(error)}`));
  }

  /** What both `movePlace` and `cancelMove` need, for an engine that stays in charge. */
  private moveOptions(account: Account): MoveOptions {
    const { store, local, app, folderName } = this.options;
    const { signal } = this.requests;
    const [mine, engine] = [this.charge, this.engine];
    const inCharge = (): boolean => this.charge === mine && !this.stopped;
    const bound = <T extends object>(target: T): T => whileInCharge(target, inCharge, this.calls);
    if (!this.account || !engine) throw new Error('not syncing');
    return {
      from: bound(this.place().drive(this.account, signal)),
      to: bound(this.place(providerOf(account)).drive(account, signal)),
      place: { provider: providerOf(account), account: account.email },
      state: this.state,
      save: () => (inCharge() ? this.save() : Promise.reject(new Error('sync: stopped meanwhile'))),
      bases: bound(store.bases),
      read: (id) => local.read(id),
      device: local.device,
      app,
      now: () => local.now(),
      folderName,
      cancelled: () => this.giveUp,
      gathered: () => engine.gather(),
      progress: (done, total) => {
        if (!this.move) return;
        this.move = { ...this.move, done, total, waits: null };
        this.emit();
      },
      settled: async () => {
        for (let run = 0; run < MOVE_TRIES; run++) {
          const report = await engine.run();
          if (report.status === 'offline' || report.status === 'auth')
            throw new DriveError(report.status);
          // (Something didn't fit into the old place: it goes up in the new one.)
          if (report.status !== 'synced' && report.status !== 'quota') return false;
          const { writes, replaced, landing } = this.state;
          const left = Object.keys(writes).length + Object.keys(replaced).length + landing.length;
          if (!report.again && left === 0) return true;
        }
        return false;
      },
    };
  }

  /** Moves your lists there; what it can't do now it tries again by itself. */
  private async runMove(account: Account): Promise<void> {
    if (this.move) return;
    const engine = this.engine;
    if (!engine || providerOf(account) === providerOf(this.account)) return;
    this.move = { to: providerOf(account), done: 0, total: 0, waits: null, tries: 0 };
    this.giveUp = false;
    clearTimeout(this.retryTimer);
    this.emit();
    /** Still this move's to go on with: not stopped, disconnected, or signed in again. */
    const goesOn = (): boolean => this.engine === engine && !this.stopped;
    // A sync under way finishes first; nothing starts another one while `move` is set.
    await this.looking;
    await this.running?.catch(() => undefined);
    for (let delay = 2_000; goesOn(); delay = Math.min(delay * 2, EVERY_MS)) {
      try {
        // As it is stored by now: signed in again meanwhile, that is what counts.
        const latest = (await this.options.accounts.get(keyOf(account))) ?? account;
        const next = await movePlace(this.moveOptions(latest));
        await this.inTurn(() => this.arrive(engine, latest, next));
        return;
      } catch (error) {
        if (!goesOn()) return;
        const settled = this.state.moving?.marked === true;
        const why = this.movedNot(error, providerOf(account));
        this.options.log(`move: ${error instanceof Error ? error.message : String(error)}`);
        const cancelled = this.giveUp && !settled;
        if (why === null || cancelled) {
          // Cancelled (what was copied goes when the place can be reached), or your lists were moved
          // by another device: as it was, or as that one says.
          if (cancelled) await this.dropMove();
          break;
        }
        const before: { done: number; total: number; tries: number } = this.move ?? {
          done: 0,
          total: 0,
          tries: 0,
        };
        const tries: number = before.tries + 1;
        const offline = error instanceof DriveError && error.problem === 'offline';
        const soon =
          (error instanceof MoveError && error.problem === 'unsettled') ||
          (error instanceof DriveError && error.problem === 'changed');
        if (!offline && !settled && !(soon && tries < MOVE_TRIES)) {
          this.switchError = `${why} Nothing changed: your lists still sync with ${this.driveName()}.`;
          await this.dropMove();
          break;
        }
        this.move = {
          to: providerOf(account),
          done: before.done,
          total: before.total,
          waits: why,
          tries,
        };
        this.emit();
        await this.pause(delay);
        if (!goesOn()) return;
        if (this.giveUp && this.state.moving?.marked !== true) {
          await this.dropMove();
          break;
        }
      }
    }
    if (!goesOn()) return;
    this.move = null;
    this.emit();
    await this.request();
  }

  /** The move isn't made: what was copied so far is taken away by the next sync that can. */
  private async dropMove(): Promise<void> {
    if (this.state.moving) this.state.moving.dropped = true;
    await this.save().catch(() => undefined);
  }

  /** A wait that Cancel, coming back online and quitting cut short. */
  private wakeMove: (() => void) | null = null;
  private pause(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.wakeMove = () => {
        clearTimeout(timer);
        done();
      };
    });
  }

  /** Why a move couldn't be made, in words; null for what needs none. */
  private movedNot(error: unknown, to: SyncProvider): string | null {
    if (error instanceof MoveError)
      switch (error.problem) {
        case 'cancelled':
        case 'moved':
          return null;
        case 'busy':
          return `${error.message === 'busy' || error.message === '' ? 'Another device' : error.message} is copying your lists to ${this.driveName(to)} right now.`;
        case 'update':
          return `What is in ${this.driveName(to)} needs a newer Flint.`;
        case 'not-there':
          return `Your lists aren’t in this ${this.driveName(to)}.`;
        case 'unsettled':
          return 'Some changes couldn’t be synced first.';
        case 'mismatch':
          return `A copy in ${this.driveName(to)} didn’t match.`;
      }
    // This PC's own files (a full disk): neither place's.
    if (error instanceof CantSave) return 'Flint couldn’t save it on this PC.';
    const drive = this.driveName(sideOf(error) === 'from' ? undefined : to);
    if (error instanceof DriveError)
      switch (error.problem) {
        case 'offline':
          return `${drive} can’t be reached.`;
        case 'auth':
          return `${drive} asks you to sign in again.`;
        case 'quota':
          return `Your ${drive} is full.`;
        case 'folder-gone':
          return `The Flint folder is in ${drive}’s trash.`;
        default:
          return `${drive} didn’t answer as expected.`;
      }
    return 'Your lists couldn’t be moved.';
  }

  /** What a move that was given up had copied is taken away; left for later when it can't be. */
  private async clearMove(): Promise<void> {
    const { moving } = this.state;
    if (!moving || moving.marked) return;
    const account = await this.options.accounts.get(
      accountKey(moving.to.provider, moving.to.account),
    );
    if (this.state.moving !== moving) return;
    try {
      // (Without the account nothing can be taken away there: Flint's next move there does it.)
      if (account) await cancelMove(this.moveOptions(account));
      else this.state.moving = null;
      await this.save();
    } catch (error) {
      // The other devices know after all: it is finished then.
      if (this.state.moving?.marked) {
        delete this.state.moving.dropped;
        await this.save().catch(() => undefined);
        if (account) void this.runMove(account);
        return;
      }
      this.options.log(`move not cleared yet: ${String(error)}`);
    }
  }

  /** Phase `moved`: this PC goes where the others are. */
  private async follow(other: boolean): Promise<void> {
    const { moved, engine } = this;
    if (!moved || !engine || this.signing || this.move) return;
    this.switchError = null;
    this.switchOther = false;
    const key = other ? null : accountKey(moved.provider, moved.account);
    const account = await this.accountAt(
      moved.provider,
      'follow',
      key,
      other ? undefined : moved.account,
    );
    if (!account || this.engine !== engine || this.move) return;
    this.move = { to: null, done: 0, total: 0, waits: null, tries: 0 };
    this.emit();
    const goesOn = (): boolean => this.engine === engine && !this.stopped;
    await this.looking;
    await this.running?.catch(() => undefined);
    for (let tries = 1, delay = 1_000; goesOn(); tries++, delay *= 2) {
      try {
        const next = await followMove(this.moveOptions(account));
        await this.inTurn(() => this.arrive(engine, account, next));
        return;
      } catch (error) {
        if (!goesOn()) return;
        this.options.log(`not switched: ${error instanceof Error ? error.message : String(error)}`);
        // The place's list of versions may lag, or a list is being typed in: once more in a moment.
        if (error instanceof MoveError && error.problem === 'unsettled' && tries < MOVE_TRIES) {
          await this.pause(delay);
          continue;
        }
        // The device that moved them is gone since: this one brings it to an end.
        const busy = error instanceof MoveError && error.problem === 'busy';
        if (busy && (await leftHalfWay(this.moveOptions(account)).catch(() => false))) {
          if (!goesOn()) return;
          this.move = null;
          return this.runMove(account);
        }
        if (!goesOn()) return;
        this.switchError = this.movedNot(error, moved.provider);
        this.switchOther = error instanceof MoveError && error.problem === 'not-there';
        break;
      }
    }
    if (!goesOn()) return;
    this.move = null;
    this.phase = 'moved';
    this.emit();
    // They may have moved back meanwhile.
    await this.request();
  }

  /**
   * This PC is at the other place from here on. The state's file is the moment of it: with the old
   * one Flint starts again at the old place, with the new one at the new.
   */
  private async arrive(engine: SyncEngine, given: Account, next: SyncState): Promise<void> {
    const before = this.account;
    if (this.engine !== engine || !before) return;
    // As it is stored by now: Microsoft renews it, and it may have been disconnected meanwhile.
    const account = await this.options.accounts.get(keyOf(given));
    if (!account) throw new DriveError('auth');
    this.release();
    const state: SyncState = {
      ...next,
      provider: providerOf(account),
      left: {
        provider: providerOf(before),
        account: before.email,
        at: this.moved?.at ?? this.options.local.now(),
      },
    };
    try {
      // Both sign-ins are where they are needed before, and tidied up after.
      await this.options.accounts.keep(before);
      await this.options.store.writeAccount(account);
      await this.options.store.writeState(state);
    } catch (error) {
      // A full disk, a locked file: still at the old place, and tried again.
      this.options.log(`not switched on this PC: ${String(error)}`);
      this.state = await this.options.store.readState();
      this.move = null;
      this.makeEngine();
      this.phase = this.moved ? 'moved' : 'synced';
      this.switchError = 'Flint couldn’t save it on this PC.';
      this.emit();
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        if (this.state.moving && !this.state.moving.dropped) this.resumeMove();
        else void this.request();
      }, this.retryDelay);
      this.retryTimer.unref?.();
      throw new CantSave();
    }
    this.state = state;
    this.account = account;
    await this.options.store.dropAccount(providerOf(before)).catch(() => undefined);
    await this.options.accounts.remove(keyOf(account)).catch(() => undefined);
    this.forgetView();
    this.move = null;
    this.problem = null;
    this.switchError = null;
    this.switchOther = false;
    await this.options.onAccount?.();
    this.makeEngine();
    this.phase = 'synced';
    this.schedule();
    this.emit();
    void this.request();
  }

  /**
   * This account signed in again somewhere else in the app (Add Google… with the address your own
   * lists sync with): its new sign-in is used here. False when it isn't that account.
   */
  async signedInAgain(account: Account): Promise<boolean> {
    const mine = await this.inTurn(async () => {
      if (!sameAccount(this.account, account)) return false;
      await this.options.store.writeAccount(account);
      this.account = account;
      await this.options.onAccount?.();
      this.problem = null;
      this.connectError = null;
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
      this.move = null;
      this.emit();
      return true;
    });
    if (mine) this.goOn();
    return mine;
  }

  /** Your own lists stop syncing here; the account stays connected, for spaces and for later. */
  private stopSyncing(): Promise<void> {
    this.dropSignIn();
    return this.inTurn(async () => {
      const { account } = this;
      if (!account) return;
      // Kept first: stopped half-way, it is in both places and still listed once.
      await this.options.accounts.keep(account);
      await this.end();
    });
  }

  /**
   * Disconnect (on this PC only): its sign-in is forgotten here. Google isn't told: revoking ends
   * Flint's access for the account, and with it the sign-in on every other device. False when your
   * own lists don't sync with it. Throws when its sign-in couldn't be deleted. `key`: the account's.
   */
  disconnect(key: string): Promise<boolean> {
    const wanted = key.trim().toLowerCase();
    if (this.account && keyOf(this.account) === wanted) this.dropSignIn();
    return this.inTurn(async () => {
      const { moving } = this.state;
      if (moving && accountKey(moving.to.provider, moving.to.account) === wanted) {
        if (moving.marked) {
          // Your lists are there already, for your other devices: here they stop syncing. The old
          // account stays, for its spaces; another device brings the move to an end.
          if (this.account) await this.options.accounts.keep(this.account);
          await this.options.accounts.remove(wanted);
          await this.end();
          return true;
        }
        this.giveUp = true;
        this.wakeMove?.();
        await this.dropMove();
        return false;
      }
      // What is stored counts: that is what the next start goes on with.
      const stored = this.account ?? (await this.options.store.readAccount());
      if (!stored || keyOf(stored) !== wanted) return false;
      await this.options.accounts.remove(wanted);
      await this.end();
      return true;
    });
  }

  /** A sign-in open in the browser is given up; its answer, should it still come, is ignored. */
  private dropSignIn(): void {
    const { signing } = this;
    if (!signing) return;
    this.signing = null;
    signing.cancel();
    this.emit();
  }

  /** What the windows showed of the Drive synced with until now. */
  private forgetView(): void {
    this.moved = null;
    this.driveSync = 1;
    this.lastReport = null;
    this.conflicts = [];
    this.devices = [];
    this.newer = [];
  }

  /** Quitting: what connecting, stopping or disconnecting still writes or deletes. */
  async accountsSettled(): Promise<void> {
    await this.turn;
  }

  /** No more syncing here, from this moment: the account, the state and the bases go. */
  private async end(): Promise<void> {
    this.release();
    this.move = null;
    this.switchError = null;
    this.stopTimers();
    this.state = emptyState();
    this.forgetView();
    this.problem = null;
    this.connectError = null;
    try {
      await this.options.store.forget();
    } catch (error) {
      // Its sign-in couldn't be deleted (a locked file): still connected then, and it goes on.
      this.state = await this.options.store.readState();
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
      this.schedule();
      this.emit();
      throw error;
    }
    this.account = null;
    this.phase = 'disconnected';
    await this.options.onAccount?.();
    this.emit();
  }

  /** What should sync? (setup), or the switch in Settings (D-161 Q9). */
  private async setMode(mode: 'everything' | 'chosen'): Promise<void> {
    if (!this.engine) return;
    const was = this.state.mode;
    if (mode === 'everything') {
      // Everything really is everything: the stopped-here list is cleared.
      this.state.stopped = [];
      this.state.notices = [];
      this.state.chosen = [];
    } else if (was === 'everything') {
      // Nothing stops: what syncs now becomes the chosen set; only new items stay local.
      this.state.chosen = [
        ...Object.keys(this.state.items),
        ...this.state.groups.map((group) => group.id),
      ];
    }
    this.state.mode = mode;
    if (this.phase === 'setup') this.phase = 'synced';
    await this.save();
    this.emit();
    await this.request();
  }

  /** Choose…: exactly these lists, notes and groups sync here (from this PC or from Drive). */
  private async choose(ids: readonly string[]): Promise<void> {
    if (!this.engine) return;
    const chosen = new Set(ids);
    this.state.chosen = [...chosen];
    this.state.stopped = this.state.stopped.filter((id) => !chosen.has(id));
    this.state.notices = this.state.notices.filter((id) => !chosen.has(id));
    await this.save();
    this.emit();
    await this.request();
  }

  private stopTimers(): void {
    clearTimeout(this.changeTimer);
    clearTimeout(this.quickTimer);
    this.quickTimer = undefined;
    clearTimeout(this.retryTimer);
    clearInterval(this.everyTimer);
  }

  /** Quitting: no new runs; waits for one under way (at most as long as the quit waits, D-138). */
  async close(): Promise<void> {
    this.stopped = true;
    this.stopTimers();
    this.wakeMove?.();
    this.signing?.cancel();
    await this.running?.catch(() => undefined);
  }
}
