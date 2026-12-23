/**
 * Drive's change feed for every connected account (the spaces preview, 11 Dec 2026; docs/05 §5):
 * one cheap call per account says which of Flint's files changed since the last call, and only
 * then does a sync round run (spaces and personal sync alike). Asked at a pace main decides
 * (about every 3 s while Flint is in front, 30 s behind other windows, 3 min while the PC is idle)
 * and at once when Flint comes to the front. A first call only takes the starting point: the
 * rounds at start-up cover what changed before it. Google's and Microsoft's accounts have a feed
 * each, so one provider being slow doesn't hold up the other.
 */

export interface FeedSource {
  changesStart(): Promise<string>;
  changes(token: string): Promise<{
    readonly fileIds: readonly string[];
    readonly token: string;
    /** Whether a `.flintmine` is among them (D-195); not said: it may be. */
    readonly spaces?: boolean;
  }>;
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
  readonly onChanges: (account: string, fileIds: ReadonlySet<string>, spaces: boolean) => void;
  /** The feed lost track of an account for a while (offline, a refused call): sync it whole. */
  readonly onGap: (account: string) => void;
  /** An account's sign-in no longer works, or works again. */
  readonly onSignedOut?: (account: string, signedOut: boolean) => void;
  readonly log: (message: string) => void;
  readonly timers?: FeedTimers;
}

/** The most calls a feed that keeps failing sits out (3 min at the pace in front). */
const MOST_SKIPPED = 60;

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
  /**
   * Feeds that start but then don't answer, again and again (being offline is no such case): each
   * is asked less and less often, so its account isn't synced whole every few seconds.
   */
  private readonly failing = new Map<string, { times: number; skip: number }>();
  /** What was last logged about an account: the same again isn't. */
  private readonly said = new Map<string, string>();
  /** Counts `fresh`: a failure from before it is about an old sign-in. */
  private asked = 0;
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

  /** An account was connected or signed in again: asked at once, whatever failed before. */
  fresh(): Promise<void> {
    this.asked++;
    this.failing.clear();
    this.said.clear();
    return this.now();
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
    const { asked: since } = this;
    const sources = this.options.sources();
    // An account disconnected: its token goes (connected again, it starts afresh).
    for (const account of [...this.tokens.keys()])
      if (!sources.has(account)) {
        this.tokens.delete(account);
        this.failing.delete(account);
      }
    for (const [account, source] of sources) {
      const failing = this.failing.get(account);
      if (failing && failing.skip > 0) {
        failing.skip--;
        continue;
      }
      let asked = false;
      try {
        const token = this.tokens.get(account);
        if (token === undefined) {
          this.tokens.set(account, await source.changesStart());
          this.options.onSignedOut?.(account, false);
          if (this.broken.delete(account)) this.options.onGap(account);
          continue;
        }
        asked = true;
        const changed = await source.changes(token);
        this.failing.delete(account);
        this.said.delete(account);
        this.tokens.set(account, changed.token);
        if (changed.fileIds.length > 0)
          this.options.onChanges(account, new Set(changed.fileIds), changed.spaces ?? true);
      } catch (error) {
        if (this.asked !== since) {
          this.tokens.delete(account);
          this.broken.add(account);
          continue;
        }
        // Offline or refused: the next call starts afresh, and the account syncs whole once it
        // answers again (what changed meanwhile isn't lost).
        const text = `change feed (${account}): ${String(error)}`;
        if (this.said.get(account) !== text) this.options.log(text);
        this.said.set(account, text);
        this.tokens.delete(account);
        this.broken.add(account);
        // Signed out: only signing in again helps, and that asks at once (`fresh`).
        const signedOut = (error as { problem?: unknown } | null)?.problem === 'auth';
        if (signedOut) this.options.onSignedOut?.(account, true);
        if (asked || signedOut) {
          const times = (failing?.times ?? 0) + 1;
          this.failing.set(account, { times, skip: Math.min(2 ** (times - 1) - 1, MOST_SKIPPED) });
        }
      }
    }
  }
}
