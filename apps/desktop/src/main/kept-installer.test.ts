/**
 * APP-06, D-225: electron-updater's real Windows updater, with a stand-in feed and download (no
 * network) and a stand-in for starting the installer (nothing is installed), in a folder of its own.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import electronUpdater, { type NsisUpdater } from 'electron-updater';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { READY_FOLDER, keepingUpdater } from './kept-installer.js';

let folder = '';
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flint-kept-'));
  await writeFile(join(folder, 'app-update.yml'), 'updaterCacheDirName: flint-updater\n');
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** An installer's content: its version (what a test reads back). */
const installer = (version: string): string => `installer ${version}`;
const sha512 = (text: string): string => createHash('sha512').update(text).digest('base64');

function setUp() {
  const quits: ((code: number) => void)[] = [];
  const started: { version: string; args: string[] }[] = [];
  /** What the feed offers, and how its download goes. */
  const feed = {
    version: '1.0.0',
    notes: '',
    download: (file: string): Promise<void> => writeFile(file, installer(feed.version)),
  };
  const log: string[] = [];
  const updater = keepingUpdater(electronUpdater.NsisUpdater, (line) => log.push(line), null, {
    version: '1.0.0',
    name: 'Flint',
    isPackaged: true,
    appUpdateConfigPath: join(folder, 'app-update.yml'),
    userDataPath: join(folder, 'user'),
    baseCachePath: folder,
    whenReady: () => Promise.resolve(),
    relaunch: () => undefined,
    quit: () => undefined,
    onQuit: (handler) => quits.push(handler),
  });
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.disableDifferentialDownload = true;
  updater.on('error', () => undefined);
  class Feed {
    isUseMultipleRangeRequest = false;
    fileExtraDownloadHeaders = null;
    setRequestHeaders(): void {}
    getLatestVersion(): Promise<unknown> {
      const file = `Flint-Setup-${feed.version}.exe`;
      const sum = sha512(installer(feed.version));
      return Promise.resolve({
        version: feed.version,
        releaseNotes: feed.notes,
        files: [{ url: file, sha512: sum }],
        path: file,
        sha512: sum,
      });
    }
    resolveFiles(info: { files: { url: string }[] }): unknown[] {
      return info.files.map((file) => ({
        url: new URL(`https://acme.example/${file.url}`),
        info: file,
      }));
    }
  }
  updater.setFeedURL({ provider: 'custom', updateProvider: Feed } as never);
  const inside = updater as unknown as {
    httpExecutor: unknown;
    spawnLog: (file: string, args: string[]) => Promise<boolean>;
  };
  inside.httpExecutor = { download: (_url: URL, file: string) => feed.download(file) };
  inside.spawnLog = async (file, args) => {
    started.push({
      version: await readFile(file, 'utf8').catch(() => `missing: ${basename(file)}`),
      args,
    });
    return true;
  };
  return { updater, feed, quits, started, log };
}

async function get(updater: NsisUpdater): Promise<void> {
  await updater.checkForUpdates();
  await updater.downloadUpdate();
}
const cache = (...parts: string[]): string => join(folder, 'flint-updater', ...parts);

/** Restart now (as quitAndInstall does, without quitting the test). */
async function restart(set: ReturnType<typeof setUp>): Promise<string | undefined> {
  set.updater.install(true, true);
  await expect.poll(() => set.started.length).toBe(1);
  expect(set.started[0]?.args).toEqual(['--updated', '/S', '--force-run']);
  return set.started[0]?.version;
}
/** A quit, as Electron tells electron-updater about it. */
async function quit(set: ReturnType<typeof setUp>): Promise<string | undefined> {
  expect(set.quits).toHaveLength(1);
  set.quits[0]?.(0);
  await expect.poll(() => set.started.length).toBe(1);
  expect(set.started[0]?.args).toEqual(['--updated', '/S']);
  return set.started[0]?.version;
}

describe.each([
  ['Restart now', restart],
  ['a quit', quit],
])('a ready update while a newer one downloads: %s (APP-06, D-225)', (_name, install) => {
  it('installs the ready one while the newer one is half there', async () => {
    const set = setUp();
    set.feed.version = '1.1.0';
    await get(set.updater);
    set.feed.version = '1.2.0';
    let finish = (): void => undefined;
    let half = (): void => undefined;
    const halfThere = new Promise<void>((resolve) => (half = resolve));
    set.feed.download = async (file) => {
      await writeFile(file, 'installer 1.');
      half();
      await new Promise<void>((resolve) => (finish = resolve));
      await writeFile(file, installer('1.2.0'));
    };
    const second = get(set.updater);
    await halfThere;
    // electron-updater itself has removed it by now.
    expect(existsSync(cache('pending', 'Flint-Setup-1.1.0.exe'))).toBe(false);
    expect(await install(set)).toBe(installer('1.1.0'));
    finish();
    await second;
    // What was started is never taken away under it.
    expect(await readdir(cache(READY_FOLDER))).toEqual(['Flint-Setup-1.1.0.exe']);
  });

  it('installs the ready one after the newer one failed, also twice', async () => {
    const set = setUp();
    set.feed.version = '1.1.0';
    await get(set.updater);
    set.feed.version = '1.2.0';
    set.feed.download = async (file) => {
      await writeFile(file, 'installer 1.');
      throw new Error('net::ERR_CONNECTION_RESET');
    };
    await expect(get(set.updater)).rejects.toThrow('ERR_CONNECTION_RESET');
    await expect(get(set.updater)).rejects.toThrow('ERR_CONNECTION_RESET');
    expect(await install(set)).toBe(installer('1.1.0'));
  });

  it('installs the newer one once it is there, and leaves no kept file', async () => {
    const set = setUp();
    set.feed.version = '1.1.0';
    await get(set.updater);
    set.feed.version = '1.2.0';
    await get(set.updater);
    await expect.poll(() => existsSync(cache(READY_FOLDER))).toBe(false);
    // And a third one after it.
    set.feed.version = '1.3.0';
    await get(set.updater);
    await expect.poll(() => existsSync(cache(READY_FOLDER))).toBe(false);
    expect(await install(set)).toBe(installer('1.3.0'));
  });

  it('installs the newer one when its download works at the second try', async () => {
    const set = setUp();
    set.feed.version = '1.1.0';
    await get(set.updater);
    set.feed.version = '1.2.0';
    const works = set.feed.download;
    set.feed.download = () => Promise.reject(new Error('net::ERR_CONNECTION_RESET'));
    await expect(get(set.updater)).rejects.toThrow('ERR_CONNECTION_RESET');
    set.feed.download = works;
    await get(set.updater);
    expect(await install(set)).toBe(installer('1.2.0'));
  });
});

describe('keepingUpdater (APP-06, D-225)', () => {
  it('downloads nothing when the ready one can’t be kept: it stays where it was', async () => {
    const set = setUp();
    set.feed.version = '1.1.0';
    await get(set.updater);
    // The folder's name is taken by a file.
    await writeFile(cache(READY_FOLDER), '');
    set.feed.version = '1.2.0';
    let downloads = 0;
    set.feed.download = () => Promise.resolve(void downloads++);
    await expect(get(set.updater)).rejects.toThrow();
    expect(downloads).toBe(0);
    expect(await restart(set)).toBe(installer('1.1.0'));
  });

  it('removes what an earlier run kept, at its first check', async () => {
    await mkdir(cache(READY_FOLDER), { recursive: true });
    await writeFile(cache(READY_FOLDER, 'Flint-Setup-0.9.0.exe'), 'old');
    const set = setUp();
    await set.updater.checkForUpdates();
    expect(existsSync(cache(READY_FOLDER))).toBe(false);
    expect(set.log).toEqual([]);
  });
});
