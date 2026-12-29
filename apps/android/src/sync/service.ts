import {
  DriveError,
  SyncEngine,
  countConflicts,
  emptyState,
  type Drive,
  type LocalSide,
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

export type SyncMode = 'everything' | 'chosen';

export type SyncPhase =
  | 'disconnected'
  | 'signing-in'
  /** Connected; What should sync? isn't answered yet. */
  | 'setup'
  | 'synced'
  | 'syncing'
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

export interface SyncView {
  readonly phase: SyncPhase;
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

export interface SyncServiceOptions {
  readonly store: SyncStore;
  readonly local: LocalSide;
  /** An account's files; `signal` ends its requests. */
  readonly drive: (email: string, signal: AbortSignal) => Drive & Partial<Changes>;
  /** Google's sign-in: the account's address, or null when it was closed. */
  readonly signIn: (hint: string | null) => Promise<string | null>;
  readonly folderName: string;
  readonly app: { readonly name: string; readonly version: string };
  readonly log?: (message: string) => void;
}

/** What answers at once and changes nothing, whoever asks. */
const ASKED = new Set<PropertyKey>(['now', 'busy', 'holds']);

/**
 * Sync in the running app (SYNC-01, MOB-13): one run at a time; soon after a change here, when
 * something changed in Drive while Flint is in front, every 3 minutes, on coming back to Flint, and
 * when asked. As the desktop's service, without the moves between places: when another device moved
 * your lists away from Google Drive, the phone pauses and says so. A problem never changes a list.
 */
export class SyncService {
  private readonly options: SyncServiceOptions;
  private readonly listeners = new Set<() => void>();
  private state: SyncState = emptyState();
  private email: string | null = null;
  private engine: SyncEngine | null = null;
  private drive: (Drive & Partial<Changes>) | null = null;
  private phase: SyncPhase = 'disconnected';
  private problem: SyncProblem | null = null;
  private report: SyncReport | null = null;
  private moved: Moved | null = null;
  private conflicts: Record<string, number> = {};
  private devices: readonly SyncDevice[] = [];
  private connectError: string | null = null;
  private signing = false;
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
    const { state, report } = this;
    return {
      phase: this.signing ? 'signing-in' : this.phase,
      email: this.email,
      lastSync: state.lastSync,
      folderPath: state.folderPath ?? `My Drive › ${this.options.folderName}`,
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
      devices: this.email === null ? [] : this.devices,
      connectError: this.connectError,
    };
  }

  /** This phone's name, as the other devices see it. */
  get device(): string {
    return this.options.local.device;
  }

  /** Reads what was connected before; nothing is asked of Google yet. */
  async load(): Promise<void> {
    this.state = await this.options.store.readState();
    this.email = await this.options.store.readAccount();
    if (this.email !== null) {
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
    }
    this.emit();
  }

  // ── The engine ──

  /** A new engine. What the one before still does can't read, write or delete any more. */
  private makeEngine(): void {
    this.release();
    const { email } = this;
    if (email === null) return;
    const mine = this.charge;
    const inCharge = (): boolean => this.charge === mine;
    // Its own copy: what an earlier engine still notes isn't in it.
    this.state = JSON.parse(JSON.stringify(this.state)) as SyncState;
    const { state } = this;
    this.drive = this.options.drive(email, this.requests.signal);
    this.lookDelay = LOOK_MS;
    this.engine = new SyncEngine({
      drive: this.bound(this.drive, inCharge),
      local: this.bound(this.options.local, inCharge),
      bases: this.bound(this.options.store.bases, inCharge),
      state,
      folderName: this.options.folderName,
      app: this.options.app,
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

  /** While Flint is in front: looks for changes in Drive every few seconds. */
  private watch(): void {
    if (this.front && this.engine)
      this.later('look', this.lookDelay, () => void this.lookForChanges());
  }

  private async lookForChanges(): Promise<void> {
    const { drive, engine } = this;
    if (!drive || !engine || this.running || this.looking) return;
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
    if (report.status !== 'offline') this.moved = null;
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
        problem('auth', 'Sign in to Google again');
        break;
      case 'quota':
        problem('quota', 'Google Drive is full');
        break;
      case 'folder-gone':
        problem('folder-gone', 'The Flint folder is in Google Drive’s trash');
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

  /** Signs in, or signs in again. What was synced with another account's Drive is forgotten. */
  async connect(): Promise<void> {
    if (this.signing) return;
    this.signing = true;
    this.connectError = null;
    this.emit();
    try {
      const email = await this.options.signIn(this.email);
      if (email === null) return;
      if (email !== this.email) {
        // The records go before the account changes: beside another Drive, they would read as
        // "deleted there".
        const { mode, chosen, stopped } = this.state;
        const again = this.email !== null;
        this.release();
        this.state = { ...emptyState(), ...(again && { mode, chosen, stopped }) };
        this.forgetView();
        await this.options.store.writeState(this.state);
        await this.options.store.forgetBases();
        await this.options.store.writeAccount(email);
        this.email = email;
      }
      this.problem = null;
      this.makeEngine();
      this.phase = this.state.mode === null ? 'setup' : 'synced';
    } catch (error) {
      this.connectError = error instanceof Error ? error.message : String(error);
      this.options.log?.(`sign-in: ${this.connectError}`);
    } finally {
      this.signing = false;
      this.emit();
    }
    await this.request();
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
    this.email = null;
    this.state = emptyState();
    this.forgetView();
    this.phase = 'disconnected';
    this.emit();
    // What the last run was still writing ends first: nothing of it comes back after this.
    await this.leftover;
    await this.options.store.forget();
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

  dismissNotice(id: string): Promise<void> {
    return this.asked(() => {
      this.state.notices = this.state.notices.filter((each) => each !== id);
    });
  }

  /** The folder in Drive is gone: what syncs here goes up into a new one. */
  async newFolder(): Promise<void> {
    if (this.email === null || this.problem?.kind !== 'folder-gone') return;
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
