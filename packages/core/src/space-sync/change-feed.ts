/**
 * Drive's change feed for every connected account (the spaces preview, 11 Dec 2026; docs/05 §5):
 * one cheap call per account says which of Flint's files changed since the last call, and only
 * then does a sync round run (spaces and personal sync alike). Asked at a pace main decides
 * (every second while Flint is in front, 10 s behind other windows, 3 min while the PC is idle;
 * D-199), or slower where a source says so (`every`),
 * and at once when Flint comes to the front. A first call only takes the starting point: the
 * rounds at start-up cover what changed before it. Google's and Microsoft's accounts have a feed
 * each, so one provider being slow doesn't hold up the other.
 */

/** What every platform Flint runs on has beside the language (core has no DOM and no Node types). */
declare const setTimeout: (run: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

export interface FeedSource {
  changesStart(): Promise<string>;
  changes(token: string): Promise<{
    readonly fileIds: readonly string[];
    readonly token: string;
    /** Whether a `.flintmine` is among them (D-195); not said: it may be. */
    readonly spaces?: boolean;
    /** What the changed files hold now, where it is known: what Flint wrote itself is told by it. */
    readonly contents?: ReadonlyMap<string, FileContent>;
  }>;
  /** How often this one is asked at most, given Flint's pace (ms); not said: at that pace. */
  every?(pace: number): number;
}

/** A changed file's name and its content's revision (`RemoteFile.revision`), its folder when known. */
export interface FileContent {
  readonly name: string;
  readonly revision: string;
  readonly folder: string | null;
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
  readonly onChanges: (
    account: string,
    fileIds: ReadonlySet<string>,
    spaces: boolean,
    contents: ReadonlyMap<string, FileContent>,
  ) => void;
  /** The feed lost track of an account for a while (offline, a refused call): sync it whole. */
  readonly onGap: (account: string) => void;
  /** An account's sign-in no longer works, or works again. */
  readonly onSignedOut?: (account: string, signedOut: boolean) => void;
  readonly log: (message: string) => void;
  readonly timers?: FeedTimers;
  readonly clock?: () => number;
}

/** How long a feed that keeps failing sits out: 3 s, 9 s, 21 s… and at most this. */
const FAILING_MS = 3_000;
const LONGEST_FAILING_MS = 180_000;

const realTimers: FeedTimers = {
  setTimeout: (run, ms) => {
    const handle = setTimeout(run, ms);
    // (On Node a timer keeps the program running, unless it is told not to.)
    (handle as { unref?: () => void } | null)?.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle),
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
  private readonly failing = new Map<string, { times: number; wait: number }>();
  /** When each account was last asked. */
  private readonly last = new Map<string, number>();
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
    return this.ask(true);
  }

  private ask(all: boolean): Promise<void> {
    this.polling = this.poll(all).finally(() => {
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
    this.timer = this.timers.setTimeout(() => {
      if (!this.stopped && !this.polling) void this.ask(false);
    }, this.options.pace());
  }

  /** `all`: also those whose turn it isn't yet. */
  private async poll(all: boolean): Promise<void> {
    const { asked: since } = this;
    const sources = this.options.sources();
    // An account disconnected: its token goes (connected again, it starts afresh).
    for (const account of [...this.tokens.keys()])
      if (!sources.has(account)) {
        this.tokens.delete(account);
        this.failing.delete(account);
      }
    // Side by side: one that is slow or told to wait doesn't keep the others from being asked.
    await Promise.all(
      [...sources].map(([account, source]) => this.look(account, source, all, since)),
    );
  }

  private async look(
    account: string,
    source: FeedSource,
    all: boolean,
    since: number,
  ): Promise<void> {
    const clock = this.options.clock ?? Date.now;
    const pace = this.options.pace();
    const every = source.every?.(pace) ?? pace;
    const gone = clock() - (this.last.get(account) ?? -Infinity);
    // (A timer may be early by a little; a clock set back counts as time gone by.)
    if (!all && every > pace && gone >= 0 && gone < every - pace / 10) return;
    this.last.set(account, clock());
    const failing = this.failing.get(account);
    if (failing && failing.wait > 0) {
      // (By the time that went by at this pace, whatever it is.)
      failing.wait -= pace;
      return;
    }
    let asked = false;
    try {
      const token = this.tokens.get(account);
      if (token === undefined) {
        this.tokens.set(account, await source.changesStart());
        this.options.onSignedOut?.(account, false);
        if (this.broken.delete(account)) this.options.onGap(account);
        return;
      }
      asked = true;
      const changed = await source.changes(token);
      this.failing.delete(account);
      this.said.delete(account);
      this.tokens.set(account, changed.token);
      if (changed.fileIds.length > 0)
        this.options.onChanges(
          account,
          new Set(changed.fileIds),
          changed.spaces ?? true,
          changed.contents ?? new Map(),
        );
    } catch (error) {
      if (this.asked !== since) {
        this.tokens.delete(account);
        this.broken.add(account);
        return;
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
        this.failing.set(account, {
          times,
          wait: Math.min((2 ** (times - 1) - 1) * FAILING_MS, LONGEST_FAILING_MS),
        });
      }
    }
  }
}
