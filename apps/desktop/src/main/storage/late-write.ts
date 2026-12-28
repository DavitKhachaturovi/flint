/**
 * D-201: a file Flint always writes whole from memory (the sidebar, Today's order, the tasks' dates,
 * Focus, the recent lists): a write that failed is tried again by itself, as it then is, instead of
 * waiting for the next change. Nothing waits for it and nobody is told: a quit tries once more.
 */
const AGAIN_MS = 15_000;

export class LateWrite {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private failed = false;
  private readonly write: (options: { readonly once: boolean }) => Promise<void>;

  /** `write` writes the file as it is now; `once`: it failed before, so one try is enough. */
  constructor(write: (options: { readonly once: boolean }) => Promise<void>) {
    this.write = write;
  }

  /** Writes it now, after a write under way; never throws: failed, it is tried again later. */
  now(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queue = this.queue.then(async () => {
      try {
        await this.write({ once: this.failed });
        this.failed = false;
      } catch {
        this.failed = true;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.now(), AGAIN_MS);
        this.timer.unref();
      }
    });
    return this.queue;
  }

  /** What failed before, once more (a quit). */
  settled(): Promise<void> {
    return this.timer !== undefined ? this.now() : this.queue;
  }
}
