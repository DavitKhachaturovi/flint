/**
 * Drive's change feed for every connected account (the spaces preview, 11 Dec 2026; docs/05 §5):
 * one cheap call per account says which of Flint's files changed since the last call, and only
 * then does a sync round run (spaces and personal sync alike). Asked at a pace main decides
 * (about every 3 s while Flint is in front, 30 s behind other windows, 3 min while the PC is idle)
 * and at once when Flint comes to the front. A first call only takes the starting point: the
 * rounds at start-up cover what changed before it.
 */

export interface FeedSource {
  changesStart(): Promise<string>;
  changes(token: string): Promise<{ readonly fileIds: readonly string[]; readonly token: string }>;
}

export interface FeedTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ChangeFeedOptions {
  /** The connected accounts' sources, by address (read again before each call). */
  readonly sources: () => ReadonlyMap<string, FeedSource>;
  /** How long until the next call (ms). */
  readonly pace: () => number;
  /** Files changed in an account (never empty). */
  readonly onChanges: (account: string, fileIds: ReadonlySet<string>) => void;
  /** The feed lost track of an account for a while (offline, a refused call): sync it whole. */
  readonly onGap: (account: string) => void;
  readonly log: (message: string) => void;
  readonly timers?: FeedTimers;
}

const realTimers: FeedTimers = {
  setTimeout: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class ChangeFeed {
  private readonly options: ChangeFeedOptions;
  private readonly timers: FeedTimers;
  /** The next token per account. */
  private readonly tokens = new Map<string, string>();
  /** Accounts whose feed broke off: told once it is back. */
  private readonly broken = new Set<string>();
  private timer: unknown = null;
  private polling: Promise<void> | null = null;
  private again = false;
  private stopped = true;

  constructor(options: ChangeFeedOptions) {
    this.options = options;
    this.timers = options.timers ?? realTimers;
  }

  start(): void {
    this.stopped = false;
    void this.now();
  }

  stop(): void {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
  }

  /** Asks every account now (Flint came to the front); one call at a time, one more queued. */
  now(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.polling) {
      this.again = true;
      return this.polling;
    }
    this.timers.clearTimeout(this.timer);
    this.polling = this.poll().finally(() => {
      this.polling = null;
      if (this.again) {
        this.again = false;
        void this.now();
      } else this.next();
    });
    return this.polling;
  }

  private next(): void {
    if (this.stopped) return;
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => void this.now(), this.options.pace());
  }

  private async poll(): Promise<void> {
    const sources = this.options.sources();
    // An account disconnected: its token goes (connected again, it starts afresh).
    for (const account of [...this.tokens.keys()])
      if (!sources.has(account)) this.tokens.delete(account);
    for (const [account, source] of sources) {
      try {
        const token = this.tokens.get(account);
        if (token === undefined) {
          this.tokens.set(account, await source.changesStart());
          if (this.broken.delete(account)) this.options.onGap(account);
          continue;
        }
        const changed = await source.changes(token);
        this.tokens.set(account, changed.token);
        if (changed.fileIds.length > 0) this.options.onChanges(account, new Set(changed.fileIds));
      } catch (error) {
        // Offline or refused: the next call starts afresh, and the account syncs whole once it
        // answers again (what changed meanwhile isn't lost).
        this.options.log(`change feed (${account}): ${String(error)}`);
        this.tokens.delete(account);
        this.broken.add(account);
      }
    }
  }
}
