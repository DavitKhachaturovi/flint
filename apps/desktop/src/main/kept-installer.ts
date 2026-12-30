/**
 * APP-06, D-225: a downloaded update stays installable while a newer one downloads.
 *
 * electron-updater (6.8.12) can't do that by itself: a second download first empties its `pending`
 * folder, the ready installer with it, but still points at it. Until the newer one is whole,
 * Restart now and a quit would quit Flint and install nothing; after a failed download too. So
 * before a download starts, the ready installer is kept in a folder of Flint's own (`ready`, beside
 * `pending`) and installed from there, until the newer one is downloaded and its SHA-512 checked.
 */
import { existsSync } from 'node:fs';
import { copyFile, link, mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { NsisUpdater, UpdateDownloadedEvent } from 'electron-updater';

/** The folder in electron-updater's cache folder (`%LOCALAPPDATA%\flint-updater`). */
export const READY_FOLDER = 'ready';

/** electron-updater's Windows updater (`Base`, loaded when it is needed), with the above. */
export function keepingUpdater(
  Base: typeof NsisUpdater,
  log: (line: string) => void,
  ...args: ConstructorParameters<typeof NsisUpdater>
): NsisUpdater {
  class KeepingUpdater extends Base {
    /** The ready installer's kept file, while a newer one isn't there yet. */
    private kept: string | null = null;
    /** The kept file of before being removed. */
    private removing: Promise<void> = Promise.resolve();
    private tidied = false;

    /** What Restart now and a quit install: never a file that is still downloading. */
    protected override get installerPath(): string | null {
      return this.kept ?? super.installerPath;
    }

    override async checkForUpdates(): ReturnType<NsisUpdater['checkForUpdates']> {
      if (!this.tidied) {
        this.tidied = true;
        await this.tidy();
      }
      return super.checkForUpdates();
    }

    override async downloadUpdate(
      ...download: Parameters<NsisUpdater['downloadUpdate']>
    ): ReturnType<NsisUpdater['downloadUpdate']> {
      // If this fails, nothing is downloaded: the ready one is still where it was.
      await this.keep();
      return super.downloadUpdate(...download);
    }

    /** The new installer is whole, checked and in place: it is the one to install from now on. */
    protected override dispatchUpdateDownloaded(event: UpdateDownloadedEvent): void {
      if (this.kept !== null) {
        this.kept = null;
        // Never under an installer that was just started from it (the next start removes it).
        if (!this.quitAndInstallCalled) this.removing = this.removeReady();
      }
      super.dispatchUpdateDownloaded(event);
    }

    private async keep(): Promise<void> {
      if (this.kept !== null && existsSync(this.kept)) return;
      const ready = super.installerPath;
      const helper = this.downloadedUpdateHelper;
      if (ready === null || helper === null || !existsSync(ready)) return;
      await this.removing;
      const folder = join(helper.cacheDir, READY_FOLDER);
      const kept = join(folder, basename(ready));
      await mkdir(folder, { recursive: true });
      await rm(kept, { force: true });
      try {
        // A second name for the same file: at once, and no second 130 MB.
        await link(ready, kept);
      } catch {
        // A disk without hard links: a copy, under its name only once it is whole.
        await copyFile(ready, `${kept}.part`);
        await rename(`${kept}.part`, kept);
      }
      this.kept = kept;
      log(`update kept while a newer one downloads: ${basename(kept)}`);
    }

    /** What an earlier run kept (installed since, or downloaded again when it is needed). */
    private async tidy(): Promise<void> {
      try {
        // Private in its types; if a later version drops it, only this tidying stops.
        const helper = await (
          this as unknown as { getOrCreateDownloadHelper(): Promise<{ readonly cacheDir: string }> }
        ).getOrCreateDownloadHelper();
        if (this.kept === null) await this.removeReady(helper.cacheDir);
      } catch (error) {
        log(`updater: kept installers not looked for: ${String(error)}`);
      }
    }

    private async removeReady(cache = this.downloadedUpdateHelper?.cacheDir): Promise<void> {
      if (cache === undefined) return;
      // An installer that still runs can't be removed: the next start tries again.
      await rm(join(cache, READY_FOLDER), { recursive: true, force: true }).catch((error) =>
        log(`updater: a kept installer not removed: ${String(error)}`),
      );
    }
  }
  return new KeepingUpdater(...args);
}
