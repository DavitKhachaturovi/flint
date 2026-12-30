/**
 * APP-06, D-136: updates from GitHub Releases (electron-updater). Checks 30 s after start, then
 * every 4 hours while Flint runs, and on waking when a check is due; downloads in the background;
 * installs on Restart now, or when Flint quits. Stable releases only, never a downgrade. Errors are
 * only shown in Settings → About, never as a toast. Development, test and benchmark builds pass no
 * updater and never contact anything.
 *
 * D-225: the checks go on while an update is ready, and a newer version takes its place once it is
 * downloaded; until then the ready one stays installable (kept-installer.ts).
 */
import { UPDATE_VIEW_OFF, isOfflineError, type UpdateView } from '../shared/updates.js';
import { compareVersions } from '../shared/whats-new.js';

/** What Flint uses of electron-updater's AppUpdater (a fake in tests). */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<unknown>;
  /** Downloads what the last check found; an update that is ready stays installable (D-225). */
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'checking-for-update' | 'update-not-available', listener: () => void): unknown;
  on(event: 'update-available', listener: (info: { version: string }) => void): unknown;
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown;
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

/**
 * D-136: the hosts the updater reads GitHub Releases from (the release feed and latest.yml on
 * github.com, the files on GitHub's release-asset hosts after its redirect), HTTPS only. Nothing
 * else is ever allowed through Flint's network guard.
 */
export const UPDATE_HOSTS: readonly string[] = [
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
];

export function isUpdateRequest(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      parsed.username === '' &&
      UPDATE_HOSTS.includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** What a test run's fake updater records (D-136; development builds only, never contacts). */
export interface TestUpdaterRecord {
  emit: (event: string, arg?: unknown) => void;
  checks: number;
  downloads: number;
  installs: number;
}

/**
 * A fake electron-updater for the end-to-end tests: a test emits its events. Like the real one,
 * quitAndInstall quits Flint (`quit`), so a test sees Restart to update end the app.
 */
export function testUpdater(quit: () => void): { updater: UpdaterLike; record: TestUpdaterRecord } {
  const listeners = new Map<string, ((arg?: unknown) => void)[]>();
  const record: TestUpdaterRecord = {
    checks: 0,
    downloads: 0,
    installs: 0,
    emit: (event, arg) => {
      for (const listener of listeners.get(event) ?? []) listener(arg);
    },
  };
  const updater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: false,
    checkForUpdates: () => {
      record.checks++;
      record.emit('checking-for-update');
      return Promise.resolve(null);
    },
    downloadUpdate: () => {
      record.downloads++;
      return Promise.resolve([]);
    },
    quitAndInstall: () => {
      record.installs++;
      setTimeout(quit, 0);
    },
    on: (event: string, listener: (arg?: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return updater;
    },
  };
  return { updater: updater as unknown as UpdaterLike, record };
}

/** The first check waits this long after start, off the startup path (Q2 of M9). */
export const FIRST_CHECK_MS = 30_000;
/**
 * D-140: Restart now hides Flint first, then starts the installer this long after: starting it
 * blocks Flint while Windows checks the new installer (24 s measured), and nothing frozen may show.
 */
export const RESTART_DELAY_MS = 200;
/** Then one check every this long while Flint runs. */
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/** An error's message (a test's fake updater sends a plain object). */
function messageOf(error: unknown): string {
  const message = (error as { readonly message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : String(error);
}

export interface UpdateServiceOptions {
  /** null: this build never updates (development, tests, the benchmark). */
  readonly updater: UpdaterLike | null;
  /** Settings → About → Check for updates automatically. */
  readonly automatic: () => boolean;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** Every change of the view (to the main window and the tray). */
  readonly changed: (view: UpdateView) => void;
  /**
   * Before quitAndInstall: lets the app's quit go through (windows hide on close otherwise), and
   * (D-140) hides every window and says Flint is updating, before the installer starts.
   */
  readonly beforeInstall: (version: string) => void;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

export class UpdateService {
  private readonly options: UpdateServiceOptions;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private state: UpdateView;
  private timer: unknown = null;
  private lastCheck: number | null = null;

  constructor(options: UpdateServiceOptions) {
    this.options = options;
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.state = options.updater ? { ...UPDATE_VIEW_OFF, phase: 'idle' } : UPDATE_VIEW_OFF;
    const updater = options.updater;
    if (!updater) return;
    // Flint starts the downloads itself: never again what is ready already (D-225).
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on('checking-for-update', () =>
      this.set({ phase: 'checking', version: null, percent: null, error: null }),
    );
    updater.on('update-not-available', () => this.nothingNewer());
    updater.on('update-available', (info) => {
      const { ready } = this.state;
      // electron-updater compares with the running version only, so it finds the ready one again.
      if (ready !== null && compareVersions(info.version, ready) <= 0) {
        this.nothingNewer();
        return;
      }
      this.options.log(`update available: ${info.version}`);
      this.set({
        phase: 'downloading',
        checkedAt: this.options.now(),
        version: info.version,
        percent: 0,
      });
      void this.download(updater);
    });
    updater.on('download-progress', (progress) => {
      if (this.state.phase === 'downloading') this.set({ percent: progress.percent });
    });
    updater.on('update-downloaded', (info) => {
      this.options.log(`update downloaded: ${info.version}`);
      this.set({ phase: 'idle', ready: info.version, version: null, percent: null, error: null });
    });
    updater.on('error', (error) => {
      this.options.log(`update error: ${error.message}`);
      // Not from a check or a download: a ready update stays as it is.
      if (this.state.ready !== null && !this.busy()) return;
      this.failed(error);
    });
  }

  view(): UpdateView {
    return this.state;
  }

  /** Starts the automatic checks (if on): the first one 30 s from now. */
  start(): void {
    this.schedule(FIRST_CHECK_MS);
  }

  /** Settings → About's switch changed: stop the automatic checks, or start them again. */
  automaticChanged(): void {
    if (!this.options.automatic()) {
      this.cancel();
      return;
    }
    const due = this.lastCheck === null ? FIRST_CHECK_MS : this.lastCheck + CHECK_EVERY_MS;
    this.schedule(this.lastCheck === null ? FIRST_CHECK_MS : Math.max(0, due - this.options.now()));
  }

  /** The computer woke up: check now if a check is due (timers don't run while it sleeps). */
  resumed(): void {
    if (!this.options.updater || !this.options.automatic()) return;
    if (this.lastCheck === null || this.options.now() - this.lastCheck >= CHECK_EVERY_MS) {
      this.schedule(0);
    }
  }

  /** A check: automatic, or "Check for updates" (also when the automatic checks are off). */
  async check(): Promise<void> {
    const updater = this.options.updater;
    if (!updater) return;
    if (this.busy()) return;
    this.lastCheck = this.options.now();
    try {
      await updater.checkForUpdates();
    } catch (error) {
      // electron-updater also emits 'error'; this only makes sure nothing is left unhandled.
      this.options.log(`update check failed: ${messageOf(error)}`);
      if (this.state.phase === 'checking') this.failed(error);
    }
  }

  /** "Restart now": the ready update installs silently (also while a newer one downloads). */
  restart(): void {
    const updater = this.options.updater;
    const version = this.state.ready;
    if (!updater || version === null) return;
    this.options.log(`restarting to install ${version}`);
    this.options.beforeInstall(version);
    this.setTimer(() => updater.quitAndInstall(true, true), RESTART_DELAY_MS);
  }

  /** The toast was shown, or "Later" pressed: it isn't shown again this session. */
  toastSeen(): void {
    if (!this.state.toastSeen) this.set({ toastSeen: true });
  }

  dispose(): void {
    this.cancel();
  }

  private busy(): boolean {
    return this.state.phase === 'checking' || this.state.phase === 'downloading';
  }

  private nothingNewer(): void {
    this.set({ phase: 'idle', checkedAt: this.options.now(), version: null, percent: null });
  }

  private async download(updater: UpdaterLike): Promise<void> {
    try {
      await updater.downloadUpdate();
    } catch (error) {
      this.options.log(`update download failed: ${messageOf(error)}`);
      // electron-updater also emits 'error', except for a download that never started.
      if (this.state.phase === 'downloading') this.failed(error);
    }
  }

  /** The check or the download failed; what is ready stays ready, and the next check tries again. */
  private failed(error: unknown): void {
    this.set({
      phase: 'error',
      checkedAt: this.options.now(),
      error: isOfflineError(messageOf(error)) ? 'offline' : 'failed',
      percent: null,
    });
  }

  private schedule(ms: number): void {
    this.cancel();
    if (!this.options.updater || !this.options.automatic()) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.check().finally(() => this.schedule(CHECK_EVERY_MS));
    }, ms);
  }

  private cancel(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private set(change: Partial<UpdateView>): void {
    this.state = { ...this.state, ...change };
    this.options.changed(this.state);
  }
}
