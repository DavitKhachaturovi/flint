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
  type RemoteName,
  type RemoteOnlyItem,
  type SyncDevice,
  type SyncReport,
  type SyncState,
  type SyncedGroup,
} from '@flint/core/sync';
import type { SyncStore } from './store';

/** A change here goes up this soon after the first one. */
export const AFTER_CHANGE_MS = 1_000;
/** A run that asks for another (a note being typed in, another device writing): this much later. */
export const AGAIN_MS = 5_000;
/** How often Drive is asked for changes while Flint is in front. */
export const LOOK_MS = 5_000;
export const EVERY_MS = 3 * 60_000;
const FIRST_RETRY_MS = 2_000;
/** A move that isn't settled yet is tried again this often before Flint says so. */
const MOVE_TRIES = 5;

/** Where your own lists sync through (D-197, D-223): one of them at a time. */
export type SyncProvider = SyncState['provider'];

export const DRIVE_NAMES: Readonly<Record<SyncProvider, string>> = {
  google: 'Google Drive',
  microsoft: 'OneDrive',
};
const COMPANIES: Readonly<Record<SyncProvider, string>> = {
  google: 'Google',
  microsoft: 'Microsoft',
};

/** The connected account: its sign-in is with Google Play services, or in the phone's safe. */
export interface SyncAccount {
  readonly provider: SyncProvider;
  readonly email: string;
}

export type SyncMode = 'everything' | 'chosen';

export type SyncPhase =
  | 'disconnected'
  | 'signing-in'
  /** Connected; What should sync? isn't answered yet. */
  | 'setup'
  | 'synced'
  | 'syncing'
  /** This phone is moving your lists to the other place (D-197): `moving`. */
  | 'moving'
  | 'offline'
  /** `problem` says what. */
  | 'attention'
  /** Another device moved your lists somewhere else (D-197): `moved`. */
  | 'moved';

export interface SyncProblem {
  readonly kind: 'auth' | 'quota' | 'folder-gone' | 'error' | 'update' | 'filling';
  readonly message: string;
  /** Drive is full: what waits for room. */
  readonly files: readonly { readonly name: string; readonly size: number }[];
  readonly waiting: readonly RemoteName[];
}

/** A move under way. */
export interface SyncMoving {
  readonly to: SyncProvider;
  readonly done: number;
  readonly total: number;
  /** The other devices know: it can only be finished now. */
  readonly settled: boolean;
  /** What it waits for before it tries again. */
  readonly waits: string | null;
}

export interface SyncView {
  readonly phase: SyncPhase;
  /** The place your lists are in; before connecting, Google Drive. */
  readonly provider: SyncProvider;
  /** Which sign-in is open. */
  readonly signingAt: SyncProvider | null;
  readonly moving: SyncMoving | null;
  /** Why the last switch wasn't made. */
  readonly switchError: string | null;
  /** Your lists weren't in that account: another one may have them. */
  readonly switchOther: boolean;
  /** The other place was left before: its old copies are replaced on going back (D-197 Q2). */
  readonly leftOther: boolean;
  readonly email: string | null;
  readonly lastSync: number | null;
  readonly folderPath: string;
  readonly mode: SyncMode | null;
  /** Lists and notes synced here, and groups that are. */
  readonly synced: readonly string[];
  readonly syncedGroups: readonly string[];
  readonly chosen: readonly string[];
  /** "No longer synced: removed from Drive on another device". */
  readonly notices: readonly string[];
  readonly problem: SyncProblem | null;
  /** Unresolved conflicts, by list. */
  readonly conflicts: Readonly<Record<string, number>>;
  readonly remoteOnly: readonly RemoteOnlyItem[];
  readonly remoteGroups: readonly SyncedGroup[];
  readonly moved: Moved | null;
  readonly devices: readonly SyncDevice[];
  readonly connectError: string | null;
}

/** What Google's client has beside `Drive`: what changed since a token. */
export interface Changes {
  changesStart(): Promise<string>;
  changes(token: string): Promise<{
    readonly fileIds: readonly string[];
    readonly token: string;
    readonly contents: ReadonlyMap<
      string,
      { readonly name: string; readonly revision: string; readonly folder: string | null }
    >;
  }>;
}

/** One of the two places, as the service needs it. */
export interface SyncPlace {
  /** An account's files; `signal` ends its requests. */
  readonly drive: (email: string, signal: AbortSignal) => Drive & Partial<Changes>;
  /** Its sign-in: the account's address, or null when it was closed. */
  readonly signIn: (hint: string | null) => Promise<string | null>;
  /** Whether an account's sign-in is on this phone; Google's always is (Play services). */
  readonly has?: (email: string) => Promise<boolean>;
  /** Forgets every sign-in that nothing needs: these are what your own lists need. */
  readonly keepOnly?: (emails: readonly string[]) => Promise<void>;
}

export interface SyncServiceOptions {
  readonly store: SyncStore;
  readonly local: LocalSide;
  readonly places: Readonly<Record<SyncProvider, SyncPlace>>;
  readonly folderName: string;
  readonly app: { readonly name: string; readonly version: string };
  /** Whether anything may sync now, and pictures and files too (D-224 Q3). Always, unless said. */
  readonly mayRun?: () => boolean;
  readonly mayCarry?: () => boolean;
  readonly log?: (message: string) => void;
}

const FOR_WIFI = 'It waits for Wi-Fi, as it copies your pictures and files too.';

/** The new place couldn't be written down on this phone (a full disk). */
class CantSave extends Error {}

/** What carries a file's content. */
const COPIES = new Set<PropertyKey>(['read', 'create', 'update']);

/** What answers at once and changes nothing, whoever asks. */
const ASKED = new Set<PropertyKey>(['now', 'busy', 'holds']);

/**
 * Sync in the running app (SYNC-01, MOB-13): one run at a time; soon after a change here, when
 * something changed in Drive while Flint is in front, every 3 minutes, on coming back to Flint, and
 * when asked. As the desktop's service, moves between Google Drive and OneDrive included (D-197, D-223).
 * A problem never changes a list.
 */
export class SyncService {
  private readonly options: SyncServiceOptions;
  private readonly listeners = new Set<() => void>();
  private state: SyncState = emptyState();
  private account: SyncAccount | null = null;
  private engine: SyncEngine | null = null;
  private filesOnce = false;
  /** How much of the pictures and files that come has come, 0 to 1; null: none are being loaded. */
  filesShare: number | null = null;

  private shared(share: number | null): void {
    const before = this.filesShare;
    if (share === before) return;
    if (share !== null && before !== null && share - before < 0.02 && share < 1) return;
    this.filesShare = share;
    for (const listener of this.listeners) listener();
  }
  private drive: (Drive & Partial<Changes>) | null = null;
  private phase: SyncPhase = 'disconnected';
  private problem: SyncProblem | null = null;
  private report: SyncReport | null = null;
  private moved: Moved | null = null;
  private conflicts: Record<string, number> = {};
  private devices: readonly SyncDevice[] = [];
  private connectError: string | null = null;
  private signing: SyncProvider | null = null;
  private move: {
    /** Where this phone moves your lists; null while it goes along with another one's move. */
    readonly to: SyncProvider | null;
    done: number;
    total: number;
    waits: string | null;
    tries: number;
  } | null = null;
  /** Cancel was pressed: until the other devices know, the move is given up. */
  private giveUp = false;
  private switchError: string | null = null;
  private switchOther = false;
  /** Ends a move's wait early: Cancel, or Flint in front again. */
  private wakeMove: (() => void) | null = null;
  /** Which engine is in charge: what an earlier one still does comes to nothing. */
  private charge = 0;
  private requests = new AbortController();
  private calls = new Set<Promise<unknown>>();
  private leftover: Promise<unknown> = Promise.resolve();
  private running: Promise<void> | null = null;
  private queued = false;
  private front = false;
  /** Drive's change token, and whether it is being asked now. */
  private token: string | null = null;
  private looking = false;
  private lastRun = 0;
  private retryDelay = FIRST_RETRY_MS;
  private lookDelay = LOOK_MS;
  private readonly timers = new Map<'change' | 'again' | 'look', ReturnType<typeof setTimeout>>();
  view: SyncView;

  constructor(options: SyncServiceOptions) {
    this.options = options;
    this.view = this.look();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    this.view = this.look();
    for (const listener of this.listeners) listener();
  }

  private look(): SyncView {
    const { state, report, move } = this;
    const { moving, left } = state;
    // From the first moment (D-222): the move itself is noted only once this phone's changes are
    // settled and the new place is looked at, seconds later.
    const movingTo = move && (moving?.to.provider ?? move.to);
    const provider = this.provider;
    return {
      phase: this.signing ? 'signing-in' : move ? (movingTo ? 'moving' : 'syncing') : this.phase,
      provider,
      signingAt: this.signing,
      moving:
        move && movingTo
          ? {
              to: movingTo,
              done: move.done,
              total: move.total,
              settled: moving?.marked === true,
              waits: move.waits,
            }
          : null,
      switchError: this.switchError,
      switchOther: this.switchOther,
      leftOther: left !== null && left.provider !== provider,
      email: this.account?.email ?? null,
      lastSync: state.lastSync,
      folderPath:
        state.folderPath ??
        (provider === 'google'
          ? `My Drive › ${this.options.folderName}`
          : 'My files › Apps › Flint'),
      mode: state.mode,
      synced: Object.keys(state.items),
      syncedGroups: state.groups
        .map(({ id }) => id)
        .filter((id) => this.engine?.wanted(id, () => []) ?? false),
      chosen: [...state.chosen],
      notices: [...state.notices],
      problem: this.problem,
      conflicts: this.conflicts,
      remoteOnly: report?.remoteOnly ?? [],
      remoteGroups: report?.remoteGroups ?? state.groups,
      moved: this.moved,
      devices: this.account === null ? [] : this.devices,
      connectError: this.connectError,
    };
  }

  private get provider(): SyncProvider {
    return this.account?.provider ?? 'google';
  }

  private driveName(provider: SyncProvider = this.provider): string {
    return DRIVE_NAMES[provider];
  }

  /** This phone's name, as the other devices see it. */
  get device(): string {
    return this.options.local.device;
  }

  /** Reads what was connected before; nothing is asked of the network yet. */
  async load(): Promise<void> {
    this.state = await this.options.store.readState();
    this.account = await this.options.store.readAccount();
    if (this.account !== null) {
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
    }
    this.emit();
  }

  // ── The engine ──

  /** A new engine. What the one before still does can't read, write or delete any more. */
  private makeEngine(): void {
    this.release();
    const { account } = this;
    if (account === null) return;
    const mine = this.charge;
    const inCharge = (): boolean => this.charge === mine;
    // Its own copy: what an earlier engine still notes isn't in it.
    this.state = JSON.parse(JSON.stringify(this.state)) as SyncState;
    const { state } = this;
    this.drive = this.options.places[account.provider].drive(account.email, this.requests.signal);
    this.lookDelay = LOOK_MS;
    this.engine = new SyncEngine({
      drive: this.bound(this.drive, inCharge),
      local: this.bound(this.options.local, inCharge),
      bases: this.bound(this.options.store.bases, inCharge),
      state,
      folderName: this.options.folderName,
      app: this.options.app,
      attachments: () => this.filesOnce || (this.options.mayCarry?.() ?? true),
      onShare: (share) => inCharge() && this.shared(share),
      save: () => (inCharge() ? this.options.store.writeState(state) : Promise.resolve()),
    });
  }

  private bound<T extends object>(target: T, inCharge: () => boolean): T {
    const { calls } = this;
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

  private release(): void {
    this.charge++;
    this.requests.abort();
    this.requests = new AbortController();
    this.leftover = Promise.allSettled([this.leftover, ...this.calls]);
    this.calls = new Set();
    this.engine = null;
    this.drive = null;
    this.running = null;
    this.queued = false;
    this.token = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private later(name: 'change' | 'again' | 'look', ms: number, run: () => void): void {
    clearTimeout(this.timers.get(name));
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        run();
      }, ms),
    );
  }

  // ── When it runs ──

  /** Something was changed here: a moment after the first change, not put off by the next ones. */
  changed(): void {
    if (this.engine && this.state.mode !== null && !this.timers.has('change'))
      this.later('change', AFTER_CHANGE_MS, () => void this.request());
  }

  /** Flint came to the front, or left it: then what waits goes up now, while Android lets it. */
  setFront(front: boolean): void {
    if (front === this.front) return;
    this.front = front;
    if (front) {
      this.retryDelay = FIRST_RETRY_MS;
      this.lookDelay = LOOK_MS;
      this.wakeMove?.();
      void this.request();
    } else {
      clearTimeout(this.timers.get('look'));
      this.timers.delete('look');
      if (this.timers.has('change')) void this.request();
    }
  }

  /** Asks for a run; one at a time, and one more behind it. Resolves when nothing is left to do. */
  request(): Promise<void> {
    if (!this.engine || this.state.mode === null) return Promise.resolve();
    // A move syncs by itself what it needs to; one that was cut off goes on before anything else.
    if (this.move) {
      // (Wi-Fi may be what it waits for.)
      if (this.moveHeld) this.wakeMove?.();
      return this.resting;
    }
    if (this.state.moving && !this.state.moving.dropped) return this.resumeMove();
    if (this.options.mayRun?.() === false) return Promise.resolve();
    if (this.running) {
      this.queued = true;
      return this.running;
    }
    for (const name of ['change', 'again'] as const) {
      clearTimeout(this.timers.get(name));
      this.timers.delete(name);
    }
    const { engine } = this;
    const run: Promise<void> = this.runOnce(engine)
      .catch((error: unknown) => {
        // This phone's own files: the engine says everything else itself.
        this.options.log?.(`sync: ${String(error)}`);
        if (this.engine === engine) this.failed(error);
      })
      .then(() => {
        if (this.running !== run) return undefined;
        this.running = null;
        if (this.queued) {
          this.queued = false;
          return this.request();
        }
        this.watch();
        return undefined;
      });
    this.running = run;
    return run;
  }

  /** Get now (D-224 Q3): the pictures and files that wait for Wi-Fi, on any network. */
  async getFiles(): Promise<void> {
    this.filesOnce = true;
    try {
      // (One under way may have held them back already.)
      if (this.running) await this.running;
      await this.request();
    } finally {
      this.filesOnce = false;
      this.shared(null);
    }
  }

  /** While Flint is in front: looks for changes in Drive every few seconds. */
  private watch(): void {
    if (this.front && this.engine)
      this.later('look', this.lookDelay, () => void this.lookForChanges());
  }

  private async lookForChanges(): Promise<void> {
    const { drive, engine } = this;
    if (!drive || !engine || this.running || this.looking || this.move) return;
    // (Asked again once there is Wi-Fi: `request`.)
    if (this.options.mayRun?.() === false) return;
    let run = Date.now() - this.lastRun > EVERY_MS;
    this.looking = true;
    try {
      if (drive.changes && drive.changesStart) {
        const { token } = this;
        if (token === null) {
          // What changed before this token is covered by a run after it.
          const start = await drive.changesStart();
          if (this.engine !== engine) return;
          this.token = start;
          this.lookDelay = LOOK_MS;
          run = true;
        } else {
          const changed = await drive.changes(token);
          if (this.engine !== engine) return;
          this.token = changed.token;
          this.lookDelay = LOOK_MS;
          run ||= changed.fileIds.some((id) => {
            const now = changed.contents.get(id);
            return !now || !engine.knows(id, now.name, now.revision, now.folder);
          });
        }
      }
    } catch (error) {
      if (this.engine !== engine) return;
      // Offline, or refused: from the start once it answers again. A run says what is wrong.
      this.token = null;
      run ||= this.phase === 'synced';
      // Offline costs nothing to ask again; a refusal (signed out, too many requests) waits longer.
      if (!(error instanceof DriveError && error.problem === 'offline'))
        this.lookDelay = Math.min(this.lookDelay * 2, EVERY_MS);
      this.options.log?.(`changes: ${String(error)}`);
    } finally {
      this.looking = false;
    }
    if (run) await this.request();
    else this.watch();
  }

  private async runOnce(engine: SyncEngine): Promise<void> {
    this.phase = 'syncing';
    this.emit();
    await this.leftover;
    if (this.engine !== engine) return;
    // A move given up before: what it had copied goes, once the other place can be reached.
    if (this.state.moving?.dropped) await this.clearMove();
    // (It had been marked after all, and goes on now.)
    if (this.engine !== engine || this.move) return;
    const report = await engine.run();
    if (this.engine !== engine) return;
    this.lastRun = Date.now();
    this.report = report;
    await this.options.store
      .writeState(this.state)
      .catch((error: unknown) => this.options.log?.(`sync state: ${String(error)}`));
    if (this.engine !== engine) return;
    this.take(report);
    if (report.devices.length > 0) this.devices = report.devices;
    await this.countConflicts();
    if (this.engine !== engine) return;
    this.emit();
    if (report.status === 'offline' || report.status === 'error') {
      this.later('again', this.retryDelay, () => void this.request());
      this.retryDelay = Math.min(this.retryDelay * 2, EVERY_MS);
    } else {
      this.retryDelay = FIRST_RETRY_MS;
      if (report.again) this.later('again', AGAIN_MS, () => void this.request());
    }
  }

  private failed(error: unknown): void {
    this.phase = 'attention';
    this.problem = { kind: 'error', message: String(error), files: [], waiting: [] };
    this.emit();
    this.later('again', this.retryDelay, () => void this.request());
    this.retryDelay = Math.min(this.retryDelay * 2, EVERY_MS);
  }

  private take(report: SyncReport): void {
    const problem = (kind: SyncProblem['kind'], message: string): void => {
      this.phase = 'attention';
      this.problem = { kind, message, files: report.didNotFit, waiting: report.waiting };
    };
    this.problem = null;
    const { moved } = this;
    if (report.status !== 'offline') this.moved = null;
    // They came back: the sign-in for going along isn't needed.
    if (moved && report.status === 'synced') void this.tidy();
    switch (report.status) {
      case 'synced':
        this.phase = 'synced';
        break;
      case 'offline':
        this.phase = this.moved ? 'moved' : 'offline';
        break;
      case 'moved':
        this.phase = 'moved';
        this.moved = report.moved ?? null;
        break;
      case 'auth':
        problem('auth', `Sign in to ${COMPANIES[this.provider]} again`);
        break;
      case 'quota':
        problem('quota', `${this.driveName()} is full`);
        break;
      case 'folder-gone':
        problem('folder-gone', `The Flint folder is in ${this.driveName()}’s trash`);
        break;
      case 'filling':
        problem('filling', `${report.filling || 'Another device'} is copying your lists here`);
        break;
      case 'update':
        problem('update', 'Update Flint to keep syncing');
        break;
      case 'error':
        this.options.log?.(`sync failed: ${report.message ?? ''}`);
        problem('error', report.message ?? 'Sync failed');
        break;
    }
  }

  /** Conflicts in synced lists and notes that nobody settled yet, task notes included. */
  private async countConflicts(): Promise<void> {
    const found: Record<string, number> = {};
    for (const id of Object.keys(this.state.items)) {
      const text = (await this.options.local.read(id)) ?? '';
      const count = countConflicts(text.replace(/^[ \t]+(?=>[ \t]?\[!conflict\])/gim, ''));
      if (count > 0) found[id] = count;
    }
    this.conflicts = found;
  }

  // ── What the user asks for ──

  /**
   * Signs in, or signs in again (then with the place your lists are in: another one is a switch).
   * What was synced with another account is forgotten.
   */
  async connect(provider: SyncProvider = this.provider): Promise<void> {
    const before = this.account;
    if (this.signing || this.move || (before && provider !== before.provider)) return;
    this.signing = provider;
    this.connectError = null;
    this.emit();
    try {
      const email = await this.options.places[provider].signIn(before?.email ?? null);
      if (email === null || this.account !== before) return;
      if (email !== before?.email) {
        // The records go before the account changes: beside another Drive, they would read as
        // "deleted there".
        const { mode, chosen, stopped } = this.state;
        this.release();
        this.state = { ...emptyState(), provider, ...(before && { mode, chosen, stopped }) };
        this.forgetView();
        await this.options.store.writeState(this.state);
        await this.options.store.forgetBases();
        this.account = { provider, email };
        await this.options.store.writeAccount(this.account);
      }
      this.problem = null;
      this.switchError = null;
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
    } catch (error) {
      this.connectError = error instanceof Error ? error.message : String(error);
      this.options.log?.(`sign-in: ${this.connectError}`);
    } finally {
      this.signing = null;
      this.emit();
    }
    await this.request();
  }

  // ── From one place to the other (D-197, D-223) ──

  /** Resolves when the move under way ends, or has to wait: a sync in the background ends then. */
  private resting: Promise<void> = Promise.resolve();
  private rest: () => void = () => undefined;

  private beginMove(to: SyncProvider | null): void {
    this.move = { to, done: 0, total: 0, waits: null, tries: 0 };
    this.giveUp = false;
    this.resting = new Promise((done) => (this.rest = done));
    clearTimeout(this.timers.get('again'));
    this.timers.delete('again');
    this.emit();
  }

  private endMove(): void {
    this.move = null;
    this.movingTo = null;
    this.onAny = false;
    this.rest();
    this.emit();
  }

  /** The account to use there: whoever signs in; null when nobody did. */
  private async accountAt(
    provider: SyncProvider,
    hint: string | null,
  ): Promise<SyncAccount | null> {
    const place = this.options.places[provider];
    if (hint !== null && (await place.has?.(hint)) === true) return { provider, email: hint };
    this.signing = provider;
    this.emit();
    try {
      const email = await place.signIn(hint);
      return email === null ? null : { provider, email };
    } catch (error) {
      this.switchError = error instanceof Error ? error.message : String(error);
      this.options.log?.(`sign-in: ${this.switchError}`);
      return null;
    } finally {
      this.signing = null;
      this.emit();
    }
  }

  /** Forgets a sign-in kept on this phone that nothing here needs any more. */
  /** The sign-ins your own lists need there: also where they move to, or were moved. */
  needs(provider: SyncProvider): readonly string[] {
    const { account, moved } = this;
    const { moving } = this.state;
    return [
      ...(account?.provider === provider ? [account.email] : []),
      ...(moving?.to.provider === provider ? [moving.to.account] : []),
      ...(this.movingTo?.provider === provider ? [this.movingTo.email] : []),
      ...(moved?.provider === provider ? [moved.account] : []),
    ];
  }

  private async tidy(): Promise<void> {
    for (const provider of ['google', 'microsoft'] as const) {
      if (this.signing === provider) continue;
      const needed = this.needs(provider);
      await this.options.places[provider]
        .keepOnly?.(needed)
        .catch((error: unknown) => this.options.log?.(`sign-in not forgotten: ${String(error)}`));
    }
  }

  /** Moves your lists to the other place, for all your devices. */
  async switchTo(to: SyncProvider, onAny = false): Promise<void> {
    const from = this.account;
    if (!from || this.state.mode === null || this.signing || this.move || to === from.provider)
      return;
    this.switchError = null;
    this.switchOther = false;
    const { moving } = this.state;
    const account = await this.accountAt(to, moving?.marked === true ? moving.to.account : null);
    if (!account || this.account !== from || this.move) return;
    if (this.state.moving?.marked === true && account.email !== this.state.moving.to.account) {
      this.switchError = `Your lists are moving to ${this.state.moving.to.account}. Sign in with that account.`;
      this.emit();
      return;
    }
    // One given up before is taken away first; one the other devices know of is finished.
    if (this.state.moving && !this.state.moving.marked) await this.clearMove();
    if (this.state.moving && !this.state.moving.marked) {
      this.switchError = `${this.driveName(to)} can’t be reached now. Nothing changed.`;
      this.emit();
      return;
    }
    this.onAny = onAny;
    await this.runMove(account);
  }

  /** Cancel while it copies (too late once the other devices know), or puts its message away. */
  cancelSwitch(): void {
    if (this.move) {
      this.giveUp = true;
      this.wakeMove?.();
      return;
    }
    this.switchError = null;
    this.switchOther = false;
    this.emit();
  }

  /** A move that Flint was closed in goes on. */
  private async resumeMove(): Promise<void> {
    const { moving } = this.state;
    if (!moving) return;
    const { id, to } = moving;
    const { has } = this.options.places[to.provider];
    const there = has === undefined || (await has(to.account));
    // Asked for twice, it may be done by now: only the very same move goes on.
    if (this.move || this.state.moving?.id !== id || this.state.moving.dropped) return;
    if (there) return this.runMove({ provider: to.provider, email: to.account });
    if (!this.state.moving.marked) {
      await this.dropMove();
      return this.request();
    }
    this.switchError = `Sign in to ${this.driveName(to.provider)} to finish moving your lists.`;
    this.emit();
  }

  /** What moving, cancelling and going along need, for an engine that stays in charge. */
  private moveOptions(to: SyncAccount): MoveOptions {
    const { store, local, app, folderName, places } = this.options;
    const { account, engine, state } = this;
    if (!account || !engine) throw new Error('not syncing');
    const mine = this.charge;
    const { signal } = this.requests;
    const inCharge = (): boolean => this.charge === mine;
    return {
      from: this.onWifi(
        this.bound(places[account.provider].drive(account.email, signal), inCharge),
      ),
      to: this.onWifi(this.bound(places[to.provider].drive(to.email, signal), inCharge)),
      place: { provider: to.provider, account: to.email },
      state,
      save: () =>
        inCharge() ? store.writeState(state) : Promise.reject(new Error('sync: stopped meanwhile')),
      bases: this.bound(store.bases, inCharge),
      read: (id) => local.read(id),
      device: local.device,
      app,
      now: () => local.now(),
      folderName,
      cancelled: () => this.giveUp,
      gathered: () => engine.gather(),
      progress: (done, total) => {
        if (!this.move || !inCharge()) return;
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
          const { writes, replaced, landing } = state;
          const left = Object.keys(writes).length + Object.keys(replaced).length + landing.length;
          if (!report.again && left === 0) return true;
        }
        return false;
      },
    };
  }

  private moveHeld = false;
  /** Where the move that runs, or waits to, goes; its sign-in is needed. */
  private movingTo: SyncAccount | null = null;
  /** The user said to do it on mobile data too; until it ends, or Flint is closed. */
  private onAny = false;
  private mayMove(): boolean {
    const { mayRun, mayCarry } = this.options;
    if (this.onAny) return true;
    return this.state.moving?.marked === true ? (mayRun?.() ?? true) : (mayCarry?.() ?? true);
  }

  /** Wi-Fi gone in the middle of a move: as if it were offline, so it waits and goes on after. */
  private onWifi<T extends object>(drive: T): T {
    return new Proxy(drive, {
      get: (of, key) => {
        const value: unknown = Reflect.get(of, key, of);
        if (typeof value !== 'function' || !COPIES.has(key)) return value;
        return (...args: unknown[]): unknown =>
          this.mayMove()
            ? Reflect.apply(value, of, args)
            : Promise.reject(new DriveError('offline'));
      },
    });
  }

  /** Moves your lists there; what it can't do now it tries again by itself. */
  private async runMove(account: SyncAccount): Promise<void> {
    const { engine } = this;
    if (this.move || !engine || account.provider === this.provider) return;
    this.movingTo = account;
    this.beginMove(account.provider);
    /** Still this move's to go on with: not disconnected, or signed in again. */
    const goesOn = (): boolean => this.engine === engine;
    // A sync under way finishes first; nothing starts another one while `move` is set.
    await this.running?.catch(() => undefined);
    for (let delay = FIRST_RETRY_MS; goesOn(); delay = Math.min(delay * 2, EVERY_MS)) {
      // It copies pictures and files too (D-224 Q3); once the other devices know, little is left.
      this.moveHeld = !this.mayMove();
      if (this.moveHeld) {
        const at: NonNullable<SyncService['move']> = this.move ?? {
          to: account.provider,
          done: 0,
          total: 0,
          waits: null,
          tries: 0,
        };
        this.move = { ...at, waits: FOR_WIFI };
        this.rest();
        this.emit();
        await this.pause(EVERY_MS);
        if (!goesOn()) return;
        if (this.giveUp && this.state.moving?.marked !== true) {
          await this.dropMove();
          break;
        }
        delay = FIRST_RETRY_MS / 2;
        continue;
      }
      try {
        const next = await movePlace(this.moveOptions(account));
        await this.arrive(engine, account, next);
        return;
      } catch (error) {
        if (!goesOn()) return;
        this.options.log?.(`move: ${error instanceof Error ? error.message : String(error)}`);
        const settled = this.state.moving?.marked === true;
        const cancelled = this.giveUp && !settled;
        const why = this.movedNot(error, account.provider);
        if (why === null || cancelled) {
          // Cancelled (what was copied goes when the place can be reached), or your lists were
          // moved by another device: as it was, or as that one says.
          if (cancelled) await this.dropMove();
          break;
        }
        const now: { done: number; total: number; tries: number } = this.move ?? {
          done: 0,
          total: 0,
          tries: 0,
        };
        const { done, total } = now;
        const tries: number = now.tries + 1;
        const problem = error instanceof DriveError ? error.problem : null;
        if (settled && problem === 'auth') {
          // It can only be finished, and only after a sign-in: that is asked for.
          if (sideOf(error) === 'from') {
            this.phase = 'attention';
            this.problem = {
              kind: 'auth',
              message: `Sign in to ${COMPANIES[this.provider]} again`,
              files: [],
              waiting: [],
            };
          } else
            this.switchError = `Sign in to ${this.driveName(account.provider)} to finish moving your lists.`;
          this.endMove();
          return;
        }
        const soon =
          (error instanceof MoveError && error.problem === 'unsettled') || problem === 'changed';
        if (problem !== 'offline' && !settled && !(soon && tries < MOVE_TRIES)) {
          this.switchError = `${why} Nothing changed: your lists still sync with ${this.driveName()}.`;
          await this.dropMove();
          break;
        }
        this.move = { to: account.provider, done, total, waits: why, tries };
        this.rest();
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
    this.endMove();
    await this.request();
  }

  /** The move isn't made: what was copied so far is taken away by the next sync that can. */
  private async dropMove(): Promise<void> {
    if (!this.state.moving) return;
    this.state.moving.dropped = true;
    await this.options.store.writeState(this.state).catch(() => undefined);
  }

  /** A wait that Cancel and coming back to Flint cut short. */
  private pause(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      this.wakeMove = () => {
        clearTimeout(timer);
        done();
      };
    });
  }

  /** Why your lists couldn't be moved, in words; null for what needs none. */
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
    // This phone's own files (no room left): neither place's.
    if (error instanceof CantSave) return 'Flint couldn’t save it on this phone.';
    if (!(error instanceof DriveError)) return 'Your lists couldn’t be moved.';
    const drive = this.driveName(sideOf(error) === 'from' ? undefined : to);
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
  }

  /** What a move that was given up had copied is taken away; left for later when it can't be. */
  private async clearMove(): Promise<void> {
    const { moving } = this.state;
    if (!moving || moving.marked) return;
    const to: SyncAccount = { provider: moving.to.provider, email: moving.to.account };
    const { has } = this.options.places[to.provider];
    const there = has === undefined || (await has(to.email));
    if (this.state.moving !== moving) return;
    try {
      // (Without its sign-in nothing can be taken away there: Flint's next move there does it.)
      if (there) await cancelMove(this.moveOptions(to));
      else this.state.moving = null;
      await this.options.store.writeState(this.state);
      if (this.state.moving === null) await this.tidy();
    } catch (error) {
      // The other devices know after all: it is finished then.
      if (this.state.moving?.marked) {
        delete this.state.moving.dropped;
        await this.options.store.writeState(this.state).catch(() => undefined);
        void this.runMove(to);
        return;
      }
      this.options.log?.(`move not cleared yet: ${String(error)}`);
    }
  }

  /** Phase `moved`: this phone goes where the others are. `other`: with another account. */
  async follow(other = false): Promise<void> {
    const { moved, engine } = this;
    if (!moved || !engine || this.signing || this.move) return;
    this.switchError = null;
    this.switchOther = false;
    const account = await this.accountAt(moved.provider, other ? null : moved.account);
    if (!account || this.engine !== engine || this.move) return;
    this.beginMove(null);
    const goesOn = (): boolean => this.engine === engine;
    await this.running?.catch(() => undefined);
    for (let tries = 1, delay = 1_000; goesOn(); tries++, delay *= 2) {
      try {
        const next = await followMove(this.moveOptions(account));
        await this.arrive(engine, account, next);
        return;
      } catch (error) {
        if (!goesOn()) return;
        this.options.log?.(
          `not switched: ${error instanceof Error ? error.message : String(error)}`,
        );
        // The place's list of versions may lag, or a list is being typed in: once more in a moment.
        if (error instanceof MoveError && error.problem === 'unsettled' && tries < MOVE_TRIES) {
          await this.pause(delay);
          continue;
        }
        // The device that moved them is gone since: this one brings it to an end.
        const busy = error instanceof MoveError && error.problem === 'busy';
        if (busy && (await leftHalfWay(this.moveOptions(account)).catch(() => false))) {
          if (!goesOn()) return;
          this.endMove();
          return this.runMove(account);
        }
        if (!goesOn()) return;
        this.switchError = this.movedNot(error, moved.provider);
        this.switchOther = error instanceof MoveError && error.problem === 'not-there';
        break;
      }
    }
    if (!goesOn()) return;
    this.phase = 'moved';
    this.endMove();
    // They may have moved back meanwhile.
    await this.request();
  }

  /**
   * This phone is at the other place from here on. The state's file is the moment of it (its
   * `provider` says which account counts): with the old one Flint starts again at the old place.
   */
  private async arrive(engine: SyncEngine, account: SyncAccount, next: SyncState): Promise<void> {
    const { account: before, options } = this;
    if (this.engine !== engine || !before) return;
    const left = {
      provider: before.provider,
      account: before.email,
      at: this.moved?.at ?? options.local.now(),
    };
    const state: SyncState = { ...next, provider: account.provider, left };
    this.release();
    try {
      await options.store.writeAccount(account);
      await options.store.writeState(state);
    } catch (error) {
      // No room left: still at the old place, and tried again.
      options.log?.(`not switched on this phone: ${String(error)}`);
      this.state = await options.store.readState();
      this.makeEngine();
      this.phase = this.moved ? 'moved' : 'synced';
      this.switchError = this.movedNot(new CantSave(), account.provider);
      this.endMove();
      this.later('again', this.retryDelay, () => void this.request());
      return;
    }
    this.state = state;
    this.account = account;
    this.forgetView();
    this.switchError = null;
    this.switchOther = false;
    this.makeEngine();
    this.phase = 'synced';
    this.endMove();
    await options.store.dropAccount(before.provider).catch(() => undefined);
    await this.tidy();
    void this.request();
  }

  private forgetView(): void {
    this.report = null;
    this.moved = null;
    this.problem = null;
    this.conflicts = {};
    this.devices = [];
  }

  /** On this phone only: lists stay here and in Drive, and other devices go on. */
  async disconnect(): Promise<void> {
    this.release();
    this.account = null;
    this.state = emptyState();
    this.forgetView();
    this.move = null;
    this.rest();
    this.wakeMove?.();
    this.switchError = null;
    this.switchOther = false;
    this.phase = 'disconnected';
    this.emit();
    // What the last run was still writing ends first: nothing of it comes back after this.
    await this.leftover;
    await this.options.store.forget();
    await this.tidy();
  }

  private async asked(change: (engine: SyncEngine) => void): Promise<void> {
    if (!this.engine) return;
    change(this.engine);
    await this.options.store.writeState(this.state);
    this.emit();
    // (Not waited for: a run goes on by itself.)
    void this.request();
  }

  /** What should sync? (D-161 Q9): from Everything, what syncs now stays chosen. */
  setMode(mode: SyncMode, chosen?: readonly string[]): Promise<void> {
    return this.asked(() => {
      const { state } = this;
      if (mode === 'everything') {
        state.stopped = [];
        state.notices = [];
        state.chosen = [];
      } else if (state.mode === 'everything')
        state.chosen = [...Object.keys(state.items), ...state.groups.map(({ id }) => id)];
      state.mode = mode;
      if (chosen) this.pick(chosen);
      if (this.phase === 'setup') this.phase = 'synced';
    });
  }

  /** Exactly these lists, notes and groups sync here. */
  choose(ids: readonly string[]): Promise<void> {
    return this.asked(() => this.pick(ids));
  }

  private pick(ids: readonly string[]): void {
    const { state } = this;
    const chosen = new Set(ids);
    state.chosen = [...chosen];
    state.stopped = state.stopped.filter((id) => !chosen.has(id));
    state.notices = state.notices.filter((id) => !chosen.has(id));
  }

  startItem(id: string): Promise<void> {
    return this.asked((engine) => engine.start([id]));
  }

  /** Stops one list, note or group: here, or everywhere (out of Drive; every device keeps its own). */
  async stopItem(id: string, everywhere: boolean): Promise<void> {
    const groups = await this.options.local.groups();
    const lists = groups.find((group) => group.id === id)?.lists ?? [];
    return this.asked((engine) => {
      engine.stop([id], everywhere, () => lists);
      if (!everywhere) for (const each of [id, ...lists]) delete this.state.items[each];
    });
  }

  /** Your lists are moving to the other place, or wait for this phone to go along (D-223). */
  get busyMoving(): boolean {
    return this.move !== null || this.state.moving !== null || this.moved !== null;
  }

  /**
   * SPACE-07: before a list's file leaves your own lists, syncing stops for it on this phone, so that
   * no run reads it as deleted; what is in Drive and on your other devices stays. Resolves once no
   * run that may have read it before is under way, and that is saved. Whether it synced here.
   */
  async stopBeforeMove(id: string, to: string | null = null): Promise<boolean> {
    const { engine } = this;
    if (!engine) return false;
    const groups = await this.options.local.groups();
    const was = engine.wanted(id, (list) =>
      groups.filter(({ lists }) => lists.includes(list)).map((group) => group.id),
    );
    const stop = async (): Promise<void> => {
      if (to !== null) await engine.leaves(id, to);
      engine.stop([id], false, () => []);
      delete this.state.items[id];
      await this.options.store.writeState(this.state);
    };
    await stop();
    if (this.running) {
      await this.running.catch(() => undefined);
      // (That run may have written its state after the first stop.)
      if (this.engine === engine) await stop();
    }
    this.emit();
    return was;
  }

  /** D-224 Q5: your own drive has that list, and it comes here once no space here has it. */
  offers = (listId: string): boolean =>
    this.state.mode === 'everything' &&
    !this.state.stopped.includes(listId) &&
    this.report?.remoteOnly.some((item) => item.listId === listId) === true;

  /** D-224 Q5: a space changed here: a list that moved there on another device may have come. */
  spacesChanged(): void {
    const { engine } = this;
    void engine?.moversWait().then(
      (some) => some && this.engine === engine && void this.request(),
      () => undefined,
    );
  }

  /** `as`: the ID it has where it went. After such a move, or one that wasn't made: a list still here syncs again if it did before. */
  afterMove(id: string, wasSynced: boolean, stillHere: boolean, as = id): void {
    if (stillHere && wasSynced) void this.startItem(id);
    else void this.asked((engine) => engine.left(id, as, Date.now() + MOVED_AFTER_MS));
  }

  dismissNotice(id: string): Promise<void> {
    return this.asked(() => {
      this.state.notices = this.state.notices.filter((each) => each !== id);
    });
  }

  /** The folder in Drive is gone: what syncs here goes up into a new one. */
  async newFolder(): Promise<void> {
    if (this.account === null || this.moved || this.problem?.kind !== 'folder-gone') return;
    this.release();
    Object.assign(this.state, {
      folderId: null,
      folderPath: null,
      items: {},
      attachments: {},
      groups: [],
    });
    this.problem = null;
    await this.leftover;
    await this.options.store.writeState(this.state);
    await this.options.store.forgetBases();
    this.makeEngine();
    this.emit();
    await this.request();
  }
}
