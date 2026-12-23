/**
 * Google Drive sync in the running app (SYNC-01, D-161, docs/05 §5): signs in, runs the engine
 * 5 s after a change, every 3 minutes, on waking and when the network is back, and on Sync now;
 * one run at a time; reports its status to the windows. Local data is never changed by a problem.
 */
import {
  SYNC_VERSION,
  SyncEngine,
  countConflicts,
  emptyState,
  type Drive,
  type LocalSide,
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
  SyncStatusView,
} from '../../shared/sync.js';
import { signInProblem } from './oauth.js';
import type { Account, SyncStore } from './store.js';

export const AFTER_CHANGE_MS = 5_000;
export const EVERY_MS = 3 * 60_000;
/** A change here goes up this soon (D-161 with the spaces preview's speed-up, 11 Dec 2026). */
export const QUICK_AFTER_CHANGE_MS = 1_000;

/** Sign-in and Drive, real or (in test runs) the fake. */
export interface SyncConnection {
  /** Whether this build can sync at all (a Google client ID, docs/06 §6). */
  readonly available: boolean;
  /** Opens the sign-in; resolves with the account's address and refresh token. */
  /** `hint`: the address to sign in with again. */
  signIn(hint?: string): {
    readonly result: Promise<{ email: string; refreshToken: string }>;
    cancel(): void;
  };
  /**
   * SPACE-06 (D-189 Q6, S3b): the sign-in with Google's picker showing only these files (a space's
   * two); resolves with the account chosen and the files picked (`drive.file` opens only those).
   */
  pickSpace(fileIds: readonly string[]): {
    readonly result: Promise<{ email: string; refreshToken: string; picked: readonly string[] }>;
    cancel(): void;
  };
  /** The Drive for a signed-in account. */
  drive(refreshToken: string): Drive;
  /** Opens a link in the browser (Open in Drive, Restore it in Drive). */
  open(url: string): void;
  folderUrl(id: string): string;
  fileUrl(id: string): string;
  readonly trashUrl: string;
}

export interface SyncServiceOptions {
  readonly store: SyncStore;
  readonly connection: SyncConnection;
  readonly local: LocalSide;
  /** `Flint` (installed) or `Flint (development)` (D-161 Q7). */
  readonly folderName: string;
  /** SYNC-02: this app and its version, for Drive's device list. */
  readonly app: SyncApp;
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

const sameAddress = (one: Account | null, other: Account): boolean =>
  one !== null && one.email.trim().toLowerCase() === other.email.trim().toLowerCase();

export class SyncService {
  private readonly options: SyncServiceOptions;
  private state: SyncState = emptyState();
  private account: { email: string; refreshToken: string } | null = null;
  private engine: SyncEngine | null = null;
  private phase: SyncPhase = 'disconnected';
  private problem: SyncProblem | null = null;
  private lastReport: SyncReport | null = null;
  private conflicts: SyncConflict[] = [];
  /** SYNC-02: Drive's devices as last read, and the items that wait for a newer Flint. */
  private devices: readonly SyncDevice[] = [];
  private newer: SyncNewerItem[] = [];
  private signing: { cancel(): void } | null = null;
  /** Why the last sign-in failed, for Settings → Sync (cleared by the next try). */
  private connectError: string | null = null;
  private running: Promise<void> | null = null;
  /** Stopping: nothing starts until what was synced here is forgotten. */
  private ending: Promise<void> | null = null;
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
    this.schedule();
    if (this.state.mode !== null) void this.request();
  }

  /** Whether sync's session may reach Google now (docs/05 §5): connected, or signing in. */
  networkAllowed(): boolean {
    return this.account !== null || this.phase === 'signing-in';
  }

  private makeEngine(): void {
    if (!this.account) return;
    this.engine = new SyncEngine({
      drive: this.options.connection.drive(this.account.refreshToken),
      local: this.options.local,
      bases: this.options.store.bases,
      state: this.state,
      folderName: this.options.folderName,
      app: this.options.app,
      save: () => this.save(),
    });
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

  /** Drive's change feed says this account's files changed (another device): sync now. */
  remoteChanged(): void {
    void this.request();
  }

  /** Woken from sleep, or back online: now. */
  wake(): void {
    if (this.phase === 'offline' || this.phase === 'synced' || this.phase === 'attention')
      void this.request();
  }

  /** Asks for a run; one runs at a time, and one more queues behind it. */
  request(): Promise<void> {
    if (!this.engine || this.state.mode === null || this.stopped) return Promise.resolve();
    if (this.running) {
      this.queued = true;
      return this.running;
    }
    this.running = this.runOnce().finally(() => {
      this.running = null;
      if (this.queued) {
        this.queued = false;
        void this.request();
      }
    });
    return this.running;
  }

  private async runOnce(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    clearTimeout(this.retryTimer);
    this.phase = 'syncing';
    this.emit();
    const report = await engine.run();
    // Stopped, or signed in again, while it ran: what it says is no longer about this.
    if (this.engine !== engine) return;
    this.lastReport = report;
    await this.options.store
      .writeState(this.state)
      .catch((error: unknown) => this.options.log(`sync state: ${String(error)}`));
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
        this.problem = { kind: 'quota', message: 'Google Drive is full', files: report.didNotFit };
        break;
      case 'folder-gone':
        this.phase = 'attention';
        this.problem = { kind: 'folder-gone', message: "The Flint folder is in Drive's trash" };
        break;
      case 'error':
        this.phase = 'attention';
        this.problem = { kind: 'error', message: report.message ?? 'Sync failed' };
        this.options.log(`sync failed: ${report.message ?? ''}`);
        this.retry();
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
    if (report.devices.length > 0) this.devices = report.devices;
    if (report.status === 'synced' || report.status === 'quota') {
      const items = await this.options.items();
      this.newer = report.newer.map((listId) => ({
        listId,
        name: items.find((item) => item.id === listId)?.name ?? listId,
      }));
    }
    if (report.downloaded.length > 0 || report.uploaded.length > 0) {
      this.options.log(
        `sync: ${report.downloaded.length} written here, ${report.uploaded.length} to Drive`,
      );
    }
    await this.countConflicts();
    this.emit();
    // Another PC wrote while this run did, or a note was being typed in: again in a moment.
    if (report.again) {
      this.logAgain(report.againWhy);
      clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => void this.request(), AFTER_CHANGE_MS);
      this.changeTimer.unref?.();
    }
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
      behind: entry.sync < SYNC_VERSION,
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
    return {
      phase: this.phase,
      email: this.account?.email ?? null,
      lastSync: this.state.lastSync,
      folderId: this.state.folderId,
      // Before the first sync made it: the folder it will be (D-161 Q7).
      folderPath: this.state.folderPath ?? `My Drive › ${this.options.folderName}`,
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
  async stopHereBeforeMove(id: string): Promise<boolean> {
    if (!this.engine) return false;
    // Whether it synced here before: a move that then doesn't happen starts it again.
    const groups = await this.options.groups();
    const was = this.engine.wanted(id, (list) =>
      groups.filter((group) => group.lists.includes(list)).map((group) => group.id),
    );
    if (!(await this.stopNow(id, false))) return false;
    const running = this.running;
    if (running) {
      await running.catch(() => undefined);
      await this.save();
    }
    return was;
  }

  /**
   * SPACE-07: after a move (or its Undo or Redo) for which `stopHereBeforeMove` stopped syncing:
   * a list still in Personal (the move refused, or something else undone) syncs again if it did
   * before; a list that left only gets the round that tells Drive. Neither is waited for.
   */
  afterMove(id: string, wasSynced: boolean, stillHere: boolean): void {
    if (stillHere && wasSynced) void this.act({ kind: 'start', id });
    else void this.request();
  }

  async act(action: SyncAction): Promise<void> {
    switch (action.kind) {
      case 'connect':
        return action.account === undefined
          ? this.connect(action.mode ?? null)
          : this.connectWith(action.account, action.mode ?? null);
      case 'cancel-connect':
        this.signing?.cancel();
        return;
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
        if (action.id !== undefined) {
          const file = this.state.items[action.id];
          if (file) this.options.connection.open(this.options.connection.fileUrl(file.fileId));
          return;
        }
        if (this.state.folderId)
          this.options.connection.open(this.options.connection.folderUrl(this.state.folderId));
        return;
      case 'restore-in-drive':
        this.options.connection.open(this.options.connection.trashUrl);
        return;
      case 'update-flint':
        this.options.checkForUpdates?.();
        return;
      case 'new-folder':
        // Start a new folder: what this PC syncs goes up into a fresh "Flint" folder.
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

  private async connect(mode: SyncMode | null): Promise<void> {
    if (!this.options.connection.available || this.signing) return;
    this.phase = 'signing-in';
    this.connectError = null;
    this.emit();
    // Signed out: the same account again, unless another one is chosen on Google's page.
    const signIn = this.options.connection.signIn(this.account?.email);
    this.signing = signIn;
    let account: Account;
    try {
      account = await signIn.result;
    } catch (error) {
      this.options.log(`sign-in: ${error instanceof Error ? error.message : String(error)}`);
      if (!(error instanceof Error && error.name === 'SignInCancelled'))
        this.connectError = signInProblem(error);
      this.phase = this.account ? (this.problem ? 'attention' : 'synced') : 'disconnected';
      this.emit();
      return;
    } finally {
      // Over once Google answered, not after the first sync: it can be stopped meanwhile.
      this.signing = null;
      this.options.onSignInEnded?.();
    }
    await this.begin(account, mode);
  }

  /** Your own lists start syncing with an account that is already connected: no new sign-in. */
  private async connectWith(key: string, mode: SyncMode | null): Promise<void> {
    if (!this.options.connection.available || this.signing || this.account) return;
    const account = await this.options.accounts.get(key);
    if (!account) {
      this.connectError = 'that account is no longer connected here';
      this.emit();
      return;
    }
    this.connectError = null;
    await this.begin(account, mode);
  }

  /** From a sign-in's answer, or a connected account, to syncing. */
  private async begin(account: Account, mode: SyncMode | null): Promise<void> {
    await this.ending;
    try {
      await this.adopt(account, mode);
    } catch (error) {
      // Its files couldn't be written (a full disk, a locked file): not connected, and said.
      this.options.log(`sync not started: ${String(error)}`);
      this.account = null;
      this.engine = null;
      this.connectError = 'Flint couldn’t save it on this PC';
      this.phase = 'disconnected';
      this.emit();
      return;
    }
    if (this.state.mode !== null) await this.request();
  }

  private async adopt(account: Account, mode: SyncMode | null): Promise<void> {
    const before = this.account;
    const other = before !== null && !sameAddress(before, account);
    // Connected already: signing in again, whoever noticed that it was needed (the change feed can
    // before a sync does). What syncs stays as it was chosen.
    const again = before !== null && this.state.mode !== null;
    if (!again || other) {
      // What was synced before goes first: closed half-way, Flint never has a new account beside
      // records of another Drive, whose lists would read as deleted there.
      this.state = again
        ? { ...emptyState(), mode: this.state.mode, chosen: this.state.chosen }
        : { ...emptyState(), mode };
      await this.save();
      await this.options.store.forgetBases();
    }
    // Another account than the one that was signed out: that one stays, its spaces may need it.
    if (other) await this.options.accounts.keep(before);
    this.account = account;
    await this.options.store.writeAccount(account);
    // Its copy among the other accounts, if it had one, would only grow old.
    await this.options.accounts.remove(account.email);
    await this.options.onAccount?.();
    this.problem = null;
    this.makeEngine();
    this.phase = this.state.mode === null ? 'setup' : 'synced';
    this.schedule();
    this.emit();
  }

  /**
   * This account signed in again somewhere else in the app (Add Google… with the address your own
   * lists sync with): its new sign-in is used here. False when it isn't that account.
   */
  async signedInAgain(account: Account): Promise<boolean> {
    if (!sameAddress(this.account, account)) return false;
    this.account = account;
    await this.options.store.writeAccount(account);
    await this.options.onAccount?.();
    this.problem = null;
    this.makeEngine();
    if (this.phase === 'attention') this.phase = this.state.mode === null ? 'setup' : 'synced';
    this.emit();
    void this.request();
    return true;
  }

  /** Whether your own lists sync with this account (its address). */
  syncsWith(address: string): boolean {
    return this.account?.email.trim().toLowerCase() === address.trim().toLowerCase();
  }

  /** Your own lists stop syncing here; the account stays connected, for spaces and for later. */
  private async stopSyncing(): Promise<void> {
    const { account } = this;
    if (!account) return;
    // Kept first: stopped half-way, it is in both places and still listed once.
    await this.options.accounts.keep(account);
    await this.end();
  }

  /**
   * Disconnect (on this PC only): its sign-in is forgotten here. Google isn't told: revoking ends
   * Flint's access for the account, and with it the sign-in on every other device.
   */
  async disconnect(): Promise<void> {
    const { account } = this;
    if (!account) return;
    await this.options.accounts.remove(account.email);
    await this.end();
  }

  /** No more syncing here: the account, the state and the bases go, after a run under way. */
  private async end(): Promise<void> {
    const running = this.running;
    this.stopTimers();
    this.account = null;
    this.engine = null;
    this.problem = null;
    this.connectError = null;
    this.phase = 'disconnected';
    this.queued = false;
    const forget = async (): Promise<void> => {
      // What it still writes (a list, a base, its state) is whole, and forgotten after it.
      await running?.catch(() => undefined);
      this.state = emptyState();
      this.lastReport = null;
      this.conflicts = [];
      this.devices = [];
      this.newer = [];
      await this.options.store.forget();
    };
    this.ending = forget().finally(() => (this.ending = null));
    this.emit();
    await this.ending;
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
    this.signing?.cancel();
    await this.running?.catch(() => undefined);
  }
}
