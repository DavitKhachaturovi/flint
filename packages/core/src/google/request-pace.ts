/**
 * How fast one account is asked (SYNC-01, D-199): requests go side by side, so what a provider says
 * about too many of them counts for all, and writes keep to the rate Google recommends.
 */
import type { HttpResponse } from './http.js';

declare const setTimeout: (run: () => void, ms: number) => unknown;
declare const performance: { now(): number };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Google: "avoid exceeding 3 requests per second of sustained write or insert requests, per account". */
export const WRITES_PER_SECOND = 3;
/** Writes that may go at once before that rate counts: an everyday sync never waits. */
export const WRITES_BURST = 20;

export class RequestPace {
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  /** Nothing is asked before this. */
  private until = 0;
  /** When the next write's turn would be if none had been saved up. */
  private turn = -Infinity;

  constructor(
    options: {
      readonly now?: () => number;
      readonly wait?: (ms: number) => Promise<void>;
    } = {},
  ) {
    // (Never the PC's clock: set back an hour, everything would wait for an hour.)
    this.now = options.now ?? (() => performance.now());
    this.wait = options.wait ?? sleep;
  }

  /** The provider is busy: no request of this account for that long. */
  hold(ms: number): void {
    this.until = Math.max(this.until, this.now() + ms);
  }

  /** Resolves when a request may go. */
  async ready(write: boolean): Promise<void> {
    if (write) {
      const each = 1000 / WRITES_PER_SECOND;
      const now = this.now();
      this.turn = Math.max(this.turn + each, now - (WRITES_BURST - 1) * each);
      if (this.turn - now >= 1) await this.wait(this.turn - now);
    }
    // Again only when it was held longer meanwhile, never by the clock alone.
    for (let held = -Infinity; held !== this.until;) {
      held = this.until;
      const left = held - this.now();
      if (left > 0) await this.wait(left);
    }
  }
}

/** `Retry-After` in ms: seconds, or a date; null when not said. */
export function retryAfter(
  response: Pick<HttpResponse, 'headers'>,
  now = Date.now(),
): number | null {
  const said = response.headers.get('Retry-After');
  if (said === null || said.trim() === '') return null;
  const ms = /^\d+(\.\d+)?$/.test(said.trim()) ? Number(said) * 1000 : Date.parse(said) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
