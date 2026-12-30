import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { typeInPalette } from './palette.js';

/**
 * SYNC-01, D-161: Google Drive sync against the fake Drive (test runs never reach Google, APP-09).
 * Connecting and What should sync?, a list synced from its right-click menu, another PC's edits
 * arriving (a task added, the same note line changed: the conflict card), stopping with and
 * without "Also remove from Drive", an item removed from Drive elsewhere, a list deleted on another
 * PC, a linked file on this PC and on another, offline, the palette, Stop syncing, Disconnect. Another PC is
 * Drive written to directly, as its sync would. Its own Flint on the suite's fixed clock (D-107).
 */
test.describe.configure({ mode: 'serial' });

const appDirectory = join(import.meta.dirname, '..');
const electronPath = execFileSync(process.execPath, ['-p', "require('electron')"], {
  cwd: appDirectory,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
}).trim();
const CLOCK_OFFSET = new Date(2026, 2, 10, 10, 0).getTime() - Date.now();

let dataDirectory: string;
let flint: string;
let video: string;
let app: ElectronApplication;
let main: Page;

const head = (id: string, mode = 'tasks'): string =>
  `---\nflint: 1\nid: ${id}\nmode: ${mode}\n---\n`;
const GROCERIES = `${head('groc')}- [ ] Oat milk [id:: aaaaaa]\n- [ ] Dry cleaning [id:: bbbbbb]\n`;
const TRIP = `${head('trip', 'note')}# Kazbegi weekend\n\nLeave Friday after work.\n\nWhere to stay\n`;
const READING = `${head('read')}- [ ] Designing Data-Intensive Applications [id:: rrrrrr]\n`;
const WATCH = `${head('watch')}- [ ] Dune [id:: wwwwww]\n`;

interface Hooks {
  blockedRequests: string[];
  opened: string[];
  syncNow?: () => Promise<void>;
  watchedAccounts?: () => readonly string[];
  signedOut?: string[];
}

const hooks = (): Promise<Hooks> =>
  app.evaluate(() => (globalThis as unknown as { __flintE2E: Hooks }).__flintE2E);

/** One sync run, waited for (the hook resolves when it is done). */
const syncNow = (): Promise<void> =>
  app.evaluate(async () => {
    await (globalThis as unknown as { __flintE2E: Hooks }).__flintE2E.syncNow?.();
  });

/** The accounts whose changes elsewhere are asked for every few seconds. */
const watched = (): Promise<readonly string[]> =>
  app.evaluate(
    () => (globalThis as unknown as { __flintE2E: Hooks }).__flintE2E.watchedAccounts?.() ?? [],
  );

/** Drive's lists by name (what other PCs would read). */
const drive = (): Promise<Record<string, string>> =>
  app.evaluate(() => {
    const fake = (
      globalThis as unknown as { __flintE2E: { syncDrive: { contents(): Map<string, string> } } }
    ).__flintE2E.syncDrive;
    return Object.fromEntries(fake.contents());
  });

/** Another PC writes a list in Drive (its sync's upload), a minute later by Google's clock. */
const writeAsLaptop = (name: string, text: string): Promise<void> =>
  app.evaluate(
    (_electron, args) => {
      type File = { name: string };
      const fake = (
        globalThis as unknown as {
          __flintE2E: {
            syncDrive: {
              clock: number;
              fileNamed(name: string): File | undefined;
              update(file: File, content: Uint8Array, options: { device: string }): void;
            };
          };
        }
      ).__flintE2E.syncDrive;
      fake.clock += 60_000;
      const file = fake.fileNamed(args.name);
      if (!file) throw new Error(`no ${args.name} in Drive`);
      fake.update(file, new TextEncoder().encode(args.text), { device: 'DAVIT-LAPTOP' });
    },
    { name, text },
  );

/** Another PC sets a value in a bookkeeping file in Drive (`removed.json`, `items.json`). */
const setMeta = (name: string, path: readonly string[], value: unknown): Promise<void> =>
  app.evaluate(
    (_electron, args) => {
      type File = { name: string; id: string };
      const fake = (
        globalThis as unknown as {
          __flintE2E: {
            syncDrive: {
              fileNamed(name: string): File | undefined;
              read(file: File): Uint8Array;
              update(file: File, content: Uint8Array, options: { device: string }): void;
            };
          };
        }
      ).__flintE2E.syncDrive;
      const file = fake.fileNamed(args.name);
      if (!file) throw new Error(`no ${args.name} in Drive`);
      const root = JSON.parse(new TextDecoder().decode(fake.read(file))) as Record<string, unknown>;
      let at = root;
      for (const key of args.path.slice(0, -1)) {
        at[key] ??= {};
        at = at[key] as Record<string, unknown>;
      }
      at[args.path[args.path.length - 1] as string] = args.value;
      fake.update(file, new TextEncoder().encode(JSON.stringify(root)), { device: 'DAVIT-LAPTOP' });
    },
    { name, path, value },
  );

const setDrive = (values: Record<string, unknown>): Promise<void> =>
  app.evaluate((_electron, changes) => {
    Object.assign(
      (globalThis as unknown as { __flintE2E: { syncDrive: object } }).__flintE2E.syncDrive,
      changes,
    );
  }, values);

const file = (name: string): Promise<string> => readFile(join(flint, name), 'utf8');
const nav = (name: string): ReturnType<Page['locator']> =>
  main.locator('.sidebar .nav', { hasText: name }).first();
const menu = (): ReturnType<Page['locator']> => main.locator('.fl-menu:not(.fl-submenu)');
const dialog = (): ReturnType<Page['locator']> => main.locator('.sync-dialog');
const statusButton = (): ReturnType<Page['locator']> => main.locator('.sync-button');

/** Right-click → Sync with Google Drive on a sidebar item. */
async function syncMenu(name: string): Promise<void> {
  await nav(name).click({ button: 'right' });
  await menu().getByText('Sync with Google Drive', { exact: true }).click();
}

test.beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-sync-'));
  flint = join(dataDirectory, 'Flint');
  await mkdir(join(flint, '.flint'), { recursive: true });
  await writeFile(join(flint, 'Inbox.md'), head('inbox'));
  await writeFile(join(flint, 'Groceries.md'), GROCERIES);
  await writeFile(join(flint, 'Trip ideas.md'), TRIP);
  await writeFile(join(flint, 'Reading.md'), READING);
  await writeFile(join(flint, 'Watch list.md'), WATCH);
  video = join(dataDirectory, 'Videos', 'kazbegi-flight.mp4');
  await mkdir(join(dataDirectory, 'Videos'), { recursive: true });
  await writeFile(video, 'not really a video');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  app = await electron.launch({
    executablePath: electronPath,
    args: [appDirectory, '--hidden'],
    env: {
      ...env,
      FLINT_E2E: '1',
      FLINT_DATA_DIR: dataDirectory,
      FLINT_E2E_CLOCK_OFFSET: String(CLOCK_OFFSET),
    },
  });
  await expect
    .poll(() => app.windows().some((page) => page.url().includes('main-window')), {
      timeout: 15_000,
    })
    .toBe(true);
  main = app.windows().find((page) => page.url().includes('main-window')) as Page;
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.getTitle() === 'Flint');
    if (!window) return;
    window.setSkipTaskbar(true);
    window.setBounds({ x: -6000, y: 0, width: 1600, height: 1000 });
    window.showInactive();
  });
  await expect(nav('Groceries')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dataDirectory, { recursive: true, force: true });
});

test('before connecting, the status button opens Settings → Sync & accounts, which starts from syncing your own lists', async () => {
  await expect(statusButton()).toHaveAttribute('aria-label', 'Sync your own lists');
  await statusButton().click();
  const section = main.locator('#settings-sync');
  await expect(section).toBeVisible();
  await expect(section).toContainText('Sync your own lists');
  await expect(section).toContainText(
    'Lists and notes outside your spaces, the same on all your devices, through Google Drive or OneDrive. Only you see them.',
  );
  await expect(section).toContainText('Share lists with people');
  await expect(section).toContainText('No accounts yet');
  await expect(section.getByRole('button', { name: 'Start syncing…' })).toBeVisible();
});

test('Start syncing… asks where, then what: Google Drive and Only what I choose preselected (D-197)', async () => {
  await main.locator('#settings-sync').getByRole('button', { name: 'Start syncing…' }).click();
  await expect(dialog()).toBeVisible();
  await expect(dialog().getByRole('radio', { name: /Google Drive/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // OneDrive says beforehand what Microsoft's page will ask for.
  await dialog()
    .getByRole('radio', { name: /OneDrive/ })
    .click();
  await expect(dialog()).toContainText('Microsoft asks for one folder of Flint’s own.');
  await expect(dialog()).toContainText(
    'Goes to OneDrive › Apps › Flint. You can switch at any time.',
  );
  await dialog()
    .getByRole('radio', { name: /Google Drive/ })
    .click();
  await expect(dialog().locator('.sync-folder-note')).toHaveCount(0);
  await expect(dialog().getByRole('radio', { name: /Only what I choose/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await dialog().getByRole('button', { name: 'Sign in and start' }).click();
  await expect(dialog()).toHaveCount(0);
  const section = main.locator('#settings-sync');
  await expect(section).toContainText('On, with Google Drive · you@gmail.com.');
  await expect(section.locator('.sync-account-row')).toContainText('Syncs your own lists.');
  await expect(section.getByRole('radio', { name: 'Chosen items' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(section).toContainText('My Drive › Flint (development)');
  await expect(section.getByRole('button', { name: 'Open in Drive' })).toBeVisible();
  // Nothing chosen: nothing went to Drive.
  await syncNow();
  expect(await drive()).toEqual({});
});

test('the account just connected works at once, without a restart: its changes are asked for, and a space can live with it', async () => {
  expect(await watched()).toEqual(['you@gmail.com']);
  await typeInPalette(main, 'New space');
  await main.locator('.palette-item', { hasText: 'New space…' }).first().click();
  const made = main.locator('.space-new');
  await made.locator('#space-name').fill('Cabin');
  await made.locator('.sync-option', { hasText: 'Your devices' }).click();
  await expect(made.locator('.sync-option.on', { hasText: 'Google Drive' })).toContainText(
    'you@gmail.com',
  );
  await made.locator('.primary-button', { hasText: 'Create' }).click();
  await expect(main.locator('.toast', { hasText: 'Made Cabin' })).toBeVisible();
  await expect(made).toHaveCount(0);
  await typeInPalette(main, 'Switch to “Personal”');
  await main.locator('.palette-item', { hasText: 'Switch to “Personal”' }).first().click();
  await expect(main.locator('.space-btn .space-name')).toHaveText('Personal');
});

test('right-click → Sync with Google Drive: the list goes up, with its header line (no sidebar cloud, D-163)', async () => {
  await syncMenu('Groceries');
  await syncNow();
  expect(await drive()).toEqual({ Groceries: GROCERIES });
  // D-163: a synced row carries no cloud; only a conflict marks it.
  await expect(nav('Groceries').locator('.nav-cloud')).toHaveCount(0);
  await nav('Groceries').click();
  await expect(main.locator('.list-header .sync-line')).toHaveText(/Synced with Google Drive · /);
  // The menu shows it checked.
  await nav('Groceries').click({ button: 'right' });
  await expect(
    menu().getByRole('menuitemradio', { name: /Sync with Google Drive/ }),
  ).toHaveAttribute('aria-checked', 'true');
  // Open in Google Drive: the list's own file, in the browser (recorded in tests).
  await menu().getByText('Open in Google Drive', { exact: true }).click();
  await expect
    .poll(async () =>
      (await hooks()).opened.filter((url) => url.includes('drive.google.com/file/d/')),
    )
    .toHaveLength(1);
  // A list that doesn't sync has no such item.
  await nav('Reading').click({ button: 'right' });
  await expect(menu().getByText('Open in Google Drive', { exact: true })).toHaveCount(0);
  await main.keyboard.press('Escape');
});

test('another PC adds a task: it arrives here', async () => {
  await writeAsLaptop('Groceries', `${GROCERIES}- [ ] Light bulbs [id:: cccccc]\n`);
  await syncNow();
  await expect
    .poll(() => file('Groceries.md'))
    .toBe(`${GROCERIES}- [ ] Light bulbs [id:: cccccc]\n`);
  await expect(main.locator('.row', { hasText: 'Light bulbs' })).toBeVisible();
});

test('the same note line changed on two PCs: both kept, the conflict card resolves it', async () => {
  await syncMenu('Trip ideas');
  await syncNow();
  expect((await drive())['Trip ideas']).toBe(TRIP);
  // Both PCs change the same line before syncing.
  await writeFile(join(flint, 'Trip ideas.md'), TRIP.replace('after work', 'at six'));
  await writeAsLaptop(
    'Trip ideas',
    TRIP.replace('Leave Friday after work.', 'Leave Saturday morning.'),
  );
  await expect.poll(async () => (await file('Trip ideas.md')).includes('at six')).toBe(true);
  await syncNow();
  await expect
    .poll(() => file('Trip ideas.md'))
    .toContain('> [!conflict] Also changed on DAVIT-LAPTOP');
  await nav('Trip ideas').click();
  const card = main.locator('.cm-fl-conflict');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Also changed on DAVIT-LAPTOP');
  await expect(card).toContainText('Leave Saturday morning.');
  await expect(main.locator('.note-card .sync-line')).toContainText('1 conflict');
  // D-163: the sidebar row shows the cloud with "!" while the conflict lasts.
  await expect(nav('Trip ideas').locator('.nav-cloud')).toHaveAttribute('title', '1 sync conflict');
  // The popover lists it.
  await statusButton().click();
  await expect(main.locator('.sync-popover')).toContainText('1 conflict in Trip ideas');
  await main.keyboard.press('Escape');
  await expect(card.getByRole('button')).toHaveText([
    "Use DAVIT-LAPTOP's",
    'Keep mine',
    'Keep both',
  ]);
  await card.getByRole('button', { name: "Use DAVIT-LAPTOP's" }).click();
  await expect(card).toHaveCount(0);
  await expect
    .poll(() => file('Trip ideas.md'))
    .toBe(TRIP.replace('Leave Friday after work.', 'Leave Saturday morning.'));
  // A note just typed in waits for the next run (it never lands under unsaved typing).
  await expect
    .poll(
      async () => {
        await syncNow();
        return (await drive())['Trip ideas'];
      },
      { timeout: 15_000, intervals: [1000] },
    )
    .toBe(TRIP.replace('Leave Friday after work.', 'Leave Saturday morning.'));
  // Resolved: the next run clears the sidebar's mark.
  await expect(nav('Trip ideas').locator('.nav-cloud')).toHaveCount(0);
});

test('stop syncing on this PC: unticked by default; ticked reads Stop syncing everywhere', async () => {
  await syncMenu('Groceries');
  await expect(dialog()).toContainText('Stop syncing "Groceries" on this PC?');
  await expect(dialog()).toContainText(
    'It stays here as a local list. Other devices keep syncing it.',
  );
  const option = dialog().getByRole('checkbox', { name: /Also remove from Drive/ });
  await expect(option).toHaveAttribute('aria-checked', 'false');
  await option.click();
  await expect(dialog().getByRole('button', { name: 'Stop syncing everywhere' })).toBeVisible();
  await option.click();
  await dialog().getByRole('button', { name: 'Stop syncing', exact: true }).click();
  await expect(dialog()).toHaveCount(0);
  await syncNow();
  await expect(nav('Groceries').locator('.nav-cloud')).toHaveCount(0);
  // Drive keeps it for the other PCs; this PC keeps its copy.
  expect(Object.keys(await drive())).toContain('Groceries');
  expect(await file('Groceries.md')).toContain('Light bulbs');
});

test('Also remove from Drive: it leaves Drive, and stays here', async () => {
  await syncMenu('Trip ideas');
  await dialog()
    .getByRole('checkbox', { name: /Also remove from Drive/ })
    .click();
  await dialog().getByRole('button', { name: 'Stop syncing everywhere' }).click();
  await syncNow();
  expect(Object.keys(await drive())).not.toContain('Trip ideas');
  expect(await file('Trip ideas.md')).toContain('Leave Saturday morning.');
});

test('removed from Drive on another device: kept here with the quiet note', async () => {
  await syncMenu('Reading');
  await syncNow();
  expect(Object.keys(await drive())).toContain('Reading');
  await app.evaluate(() => {
    (
      globalThis as unknown as { __flintE2E: { syncDrive: { trashInDrive(name: string): void } } }
    ).__flintE2E.syncDrive.trashInDrive('Reading');
  });
  // (As its Flint does: recorded, or it would be looked at again for a minute first, D-199.)
  await setMeta('removed.json', ['removed', 'read'], {
    how: 'unsynced',
    at: Date.now() + CLOCK_OFFSET,
    device: 'DAVIT-LAPTOP',
  });
  await syncNow();
  await nav('Reading').click();
  await expect(main.locator('.list-header .sync-line')).toHaveText(
    /No longer synced: removed from Drive on another device/,
  );
  expect(await file('Reading.md')).toBe(READING);
  await main.locator('.sync-notice-dismiss').click();
  await expect(main.locator('.list-header .sync-line')).toHaveCount(0);
});

test('a list deleted on another PC goes to this PC’s Trash', async () => {
  await syncMenu('Watch list');
  await syncNow();
  await app.evaluate(() => {
    (
      globalThis as unknown as { __flintE2E: { syncDrive: { trashInDrive(name: string): void } } }
    ).__flintE2E.syncDrive.trashInDrive('Watch list');
  });
  await setMeta('removed.json', ['removed', 'watch'], {
    how: 'deleted',
    at: Date.now(),
    device: 'DAVIT-LAPTOP',
  });
  await syncNow();
  await expect(nav('Watch list')).toHaveCount(0);
  await main.locator('.sidebar-foot .nav', { hasText: 'Trash' }).click();
  await expect(main.getByText('Watch list').first()).toBeVisible();
});

test('a linked file: the crossed-out cloud and why, here and on another PC', async () => {
  const link = pathToFileURL(video).href;
  await writeFile(
    join(flint, 'Trip ideas.md'),
    `${await file('Trip ideas.md')}\n![kazbegi-flight.mp4](${link})\n`,
  );
  await syncMenu('Trip ideas');
  await syncNow();
  await nav('Trip ideas').click();
  const chip = main.locator('.fl-media.linked').first();
  await expect(chip.locator('.fl-media-badge')).toHaveText(/ · Linked$/);
  await chip.locator('.fl-media-cloud').hover();
  const why = main.locator('.fl-sync-explain');
  await expect(why).toContainText('Not synced');
  await expect(why).toContainText('This file is linked from outside the Flint folder');
  await expect(why).toContainText(
    'so it stays on this PC. Other devices show this line with a note.',
  );
  await expect(why).toContainText('Copy into Flint to sync it');
  await main.mouse.move(0, 0);
  // Another PC's linked file: never here, named by its PC.
  const elsewhere = 'file:///D:/Videos/Drone/kazbegi-flight.mp4';
  const text = await file('Trip ideas.md');
  await writeAsLaptop('Trip ideas', `${text}\n![drone](${elsewhere})\n`);
  await setMeta('items.json', ['items', 'trip', 'linked', elsewhere], {
    device: 'DAVIT-LAPTOP',
    size: 1932735283,
  });
  await syncNow();
  await expect.poll(() => file('Trip ideas.md')).toContain(elsewhere);
  await nav('Reading').click();
  await nav('Trip ideas').click();
  const remote = main.locator(`.fl-media.linked[data-link="${elsewhere}"]`);
  await expect(remote.locator('.fl-media-badge')).toHaveText('1.8 GB · on DAVIT-LAPTOP');
  await remote.locator('.fl-media-cloud').hover();
  await expect(main.locator('.fl-sync-explain')).toContainText('Not synced to this device');
  await expect(main.locator('.fl-sync-explain')).toContainText(
    'On DAVIT-LAPTOP this file is linked from outside the Flint folder, so it was never synced. To have it here, open this note on DAVIT-LAPTOP and choose Copy into Flint.',
  );
  await main.mouse.move(0, 0);
});

test('offline: the cloud says so, changes wait, and go up once back', async () => {
  await setDrive({ offline: true });
  await syncMenu('Groceries');
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Offline');
  await statusButton().click();
  await expect(main.locator('.sync-popover')).toContainText("Changes sync when you're back");
  await main.keyboard.press('Escape');
  await setDrive({ offline: false });
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Synced with Google Drive');
  await statusButton().click();
  const popover = main.locator('.sync-popover');
  await expect(popover).toContainText('Synced');
  await expect(popover).toContainText('sync with Google Drive. Everything else stays on this PC.');
  await expect(popover.getByRole('button', { name: 'Sync now' })).toBeVisible();
  await expect(popover.getByRole('button', { name: 'Sync settings…' })).toBeVisible();
  await main.keyboard.press('Escape');
});

test('a full Drive: said once, what waits is named, the rest goes on, and it goes on by itself (D-199)', async () => {
  const toast = main.locator('.toast');
  await setDrive({ quota: 0 });
  await nav('Groceries').click();
  await writeFile(
    join(flint, 'Groceries.md'),
    `${await file('Groceries.md')}- [ ] Rye bread [id:: eeeeee]\n`,
  );
  await expect(main.locator('.row', { hasText: 'Rye bread' })).toBeVisible();
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Sync needs attention');
  await expect(toast).toContainText('Google Drive is full · 1 list isn’t syncing');
  await toast.getByRole('button', { name: 'Show' }).click();
  const popover = main.locator('.sync-popover');
  await expect(popover).toContainText(
    'Google Drive is full. Not syncing: Groceries. It’s safe on this PC and will sync by itself once there’s room.',
  );
  await expect(main.locator('.sync-line')).toHaveText('Not syncing · Google Drive is full');
  await picture('drive-full');
  await popover.getByRole('button', { name: 'Free up space' }).click();
  expect((await hooks()).opened.at(-1)).toBe('https://one.google.com/storage');
  await main.keyboard.press('Escape');
  await expect(nav('Groceries').locator('.nav-cloud')).toHaveAttribute(
    'title',
    'Not syncing: Google Drive is full',
  );
  await typeInPalette(main, 'free up space');
  await expect(
    main.locator('.palette-item', { hasText: 'Free up space in Google Drive' }),
  ).toBeVisible();
  await main.keyboard.press('Escape');
  await main.keyboard.press('Escape');
  // Still full: not said again.
  await expect(toast).toHaveCount(0, { timeout: 15_000 });
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Sync needs attention');
  await expect(toast).toHaveCount(0);
  expect((await drive())['Groceries']).not.toContain('Rye bread');
  await setDrive({ quota: 1e9 });
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Synced with Google Drive');
  await expect(nav('Groceries').locator('.nav-cloud')).toHaveCount(0);
  expect((await drive())['Groceries']).toContain('Rye bread');
});

test('the palette has Sync now and Choose what syncs…; the sort menu has Synced only', async () => {
  await typeInPalette(main, 'sync now');
  await expect(main.locator('.palette-item', { hasText: 'Sync now' }).first()).toBeVisible();
  await main.keyboard.press('Escape');
  await main.keyboard.press('Escape');
  await main.locator('.sort-lists').click();
  await menu().getByText('Synced only', { exact: true }).click();
  await expect(nav('Groceries')).toBeVisible();
  await expect(nav('Reading')).toHaveCount(0);
  await main.locator('.sort-lists').click();
  await menu().getByText('Show all', { exact: true }).click();
  await expect(nav('Reading')).toBeVisible();
});

test('SYNC-02: Settings → Sync lists the devices that sync with this folder', async () => {
  await setMeta('compat.json', ['devices', 'PIXEL-9'], {
    app: 'Flint for Android',
    version: '1.0.0',
    sync: 1,
    seen: new Date(2026, 2, 10, 9, 58).toISOString(),
  });
  await syncNow();
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const devices = main.locator('#settings-sync .sync-devices');
  await expect(devices.locator('.sync-device')).toHaveCount(2);
  // This PC first.
  await expect(devices.locator('.sync-device').first()).toContainText('· this PC');
  await expect(devices.locator('.sync-device').nth(1)).toContainText(
    'PIXEL-9 · Flint for Android 1.0.0',
  );
});

test('SYNC-02: a Drive folder that needs a newer Flint pauses sync with Update Flint', async () => {
  await setMeta('compat.json', ['sync'], 3);
  await setMeta('compat.json', ['raisedBy'], {
    device: 'PIXEL-9',
    app: 'Flint for Android',
    version: '1.4.0',
  });
  const here = await file('Groceries.md');
  await writeAsLaptop('Groceries', `${here}- [ ] Batteries [id:: dddddd]\n`);
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Sync needs attention');
  // Nothing came down while paused.
  expect(await file('Groceries.md')).toBe(here);
  await statusButton().click();
  const popover = main.locator('.sync-popover');
  await expect(popover).toContainText(
    'Update Flint to keep syncing. The Flint folder in Drive was updated by Flint for Android 1.4.0 on PIXEL-9.',
  );
  await expect(popover.getByRole('button', { name: 'Update Flint' })).toBeVisible();
  await main.keyboard.press('Escape');
  await expect(main.locator('#settings-sync')).toContainText('Update Flint to keep syncing');
  // Back at a version this Flint reads (as after updating): the change arrives.
  await setMeta('compat.json', ['sync'], 1);
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Synced with Google Drive');
  await expect.poll(() => file('Groceries.md')).toContain('Batteries');
});

test('SPACE-07 (D-190): a synced list moved into a space stops syncing here; Drive and the other PCs keep it', async () => {
  await writeFile(join(flint, 'Packing.md'), `${head('pack')}- [ ] Passport [id:: pppppp]\n`);
  await expect(nav('Packing')).toBeVisible();
  await syncMenu('Packing');
  await syncNow();
  expect(Object.keys(await drive())).toContain('Packing');
  type Bridge = {
    flintMain: {
      newSpace(request: {
        name: string;
        kind: 'local';
      }): Promise<{ ok: boolean; space?: { id: string } } | null>;
      listAction(action: object): Promise<{ ok: boolean } | null>;
    };
  };
  const space = await main.evaluate(async () => {
    const made = await (window as unknown as Bridge).flintMain.newSpace({
      name: 'Home',
      kind: 'local',
    });
    return made?.space?.id ?? '';
  });
  expect(space).toMatch(/^s-/);
  const moved = await main.evaluate(
    (id) =>
      (window as unknown as Bridge).flintMain.listAction({
        kind: 'moveToSpace',
        id: 'pack',
        space: id,
      }),
    space,
  );
  expect(moved?.ok).toBe(true);
  await syncNow();
  // Still in Drive (not trashed), and never recorded as deleted for the other PCs.
  expect(Object.keys(await drive())).toContain('Packing');
  const removed = await app.evaluate(() => {
    type File = { name: string };
    const fake = (
      globalThis as unknown as {
        __flintE2E: {
          syncDrive: { fileNamed(name: string): File | undefined; read(file: File): Uint8Array };
        };
      }
    ).__flintE2E.syncDrive;
    const file = fake.fileNamed('removed.json');
    return file ? new TextDecoder().decode(fake.read(file)) : '';
  });
  expect(removed).not.toContain('"pack"');
  expect(await readFile(join(flint, 'Spaces', 'Home', 'Packing.md'), 'utf8')).toContain('Passport');
});

const own = () => main.locator('#settings-sync .sync-own');
const account = () => main.locator('#settings-sync .sync-account-row');
const openSettings = () => main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();

test('an account that is signed out says so in its row; Sign in again goes to the same address (SPACE-10)', async () => {
  await openSettings();
  const signedOut = (keys: string[]): Promise<void> =>
    app.evaluate((_electron, list) => {
      (globalThis as unknown as { __flintE2E: Hooks }).__flintE2E.signedOut = list;
    }, keys);
  await signedOut(['you@gmail.com']);
  await expect(account().locator('.space-problem')).toHaveText(
    'Not syncing: Google asks you to sign in again. Your changes wait on this PC.',
    { timeout: 10_000 },
  );
  await account().getByRole('button', { name: 'Sign in again' }).click();
  await expect.poll(async () => (await hooks()).opened).toContain('sign in again: you@gmail.com');
  await signedOut([]);
  await expect(account().locator('.space-problem')).toHaveCount(0);
  await expect(account().getByRole('button', { name: 'Sign in again' })).toHaveCount(0);
  await expect(own()).toContainText('On, with Google Drive · you@gmail.com.');
});

test('Stop syncing keeps the account, and every list here and in Drive; starting again needs no sign-in', async () => {
  const before = await drive();
  await openSettings();
  // Each state comes in with motion (D-89).
  await main.evaluate(() => {
    const page = window as unknown as { moved: string[] };
    page.moved = [];
    document.addEventListener('animationstart', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('#settings-sync')) page.moved.push(target.className);
    });
  });
  await own().getByRole('button', { name: 'Stop syncing…' }).click();
  await expect(dialog()).toContainText('Stop syncing your own lists on this PC?');
  await expect(dialog()).toContainText('stays connected');
  await main.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await expect(own().getByRole('button', { name: 'Stop syncing…' })).toBeFocused();
  await own().getByRole('button', { name: 'Stop syncing…' }).click();
  await dialog().getByRole('button', { name: 'Stop syncing', exact: true }).click();
  await expect(own()).toContainText('Google · you@gmail.com is already connected.');
  await expect(account()).not.toContainText('your own lists');
  await expect
    .poll(() => main.evaluate(() => (window as unknown as { moved: string[] }).moved.length))
    .toBeGreaterThan(0);
  expect(await drive()).toEqual(before);
  expect(await file('Groceries.md')).toContain('Light bulbs');

  await own().getByRole('button', { name: 'Start syncing…' }).click();
  await expect(dialog()).toContainText('you@gmail.com');
  await dialog()
    .getByRole('radio', { name: /Everything/ })
    .click();
  await dialog().getByRole('button', { name: 'Start syncing', exact: true }).click();
  await expect(own()).toContainText('On, with Google Drive · you@gmail.com.');
  await syncNow();
  // Nothing was read as deleted on the way.
  expect(Object.keys(await drive())).toEqual(expect.arrayContaining(Object.keys(before)));
  expect(await file('Groceries.md')).toContain('Light bulbs');
});

/** OneDrive's lists by name, and a change to the fake OneDrive. */
const oneDrive = (): Promise<Record<string, string>> =>
  app.evaluate(() => {
    type E2E = { __flintE2E: { syncOneDrive: { contents(): Map<string, string> } } };
    return Object.fromEntries((globalThis as unknown as E2E).__flintE2E.syncOneDrive.contents());
  });
const setOneDrive = (values: { offline?: boolean; quota?: number }): Promise<void> =>
  app.evaluate((_electron, changes) => {
    type E2E = { __flintE2E: { syncOneDrive: object } };
    Object.assign((globalThis as unknown as E2E).__flintE2E.syncOneDrive, changes);
  }, values);
const signsIn = (answer: string): Promise<void> =>
  app.evaluate((_electron, next) => {
    type E2E = { __flintE2E: { microsoftSignIns?: string[] } };
    (globalThis as unknown as E2E).__flintE2E.microsoftSignIns = [next];
  }, answer);
/** Another PC of yours moves your lists. */
const movedAway = (to: 'google' | 'microsoft', email: string): Promise<void> =>
  app.evaluate(
    async (_electron, args) => {
      type E2E = { __flintE2E: { moveListsAway(to: string, email: string): Promise<void> } };
      await (globalThis as unknown as E2E).__flintE2E.moveListsAway(args.to, args.email);
    },
    { to, email },
  );
const where = () => main.locator('#settings-sync .settings-row', { hasText: /^Where/ });
/** Pictures for a look at it (`FLINT_SHOTS`: a folder). */
const picture = async (name: string): Promise<void> => {
  const folder = process.env['FLINT_SHOTS'];
  if (folder === undefined) return;
  await main.waitForTimeout(500);
  await main.screenshot({ path: join(folder, `${name}.png`) });
};

test('D-197: Switch to OneDrive… says what happens; a sign-in given up, or no way through, changes nothing', async () => {
  await openSettings();
  await expect(where()).toContainText('Google Drive · My Drive › Flint (development)');
  await where().getByRole('button', { name: 'Switch to OneDrive…' }).click();
  await expect(dialog()).toContainText('Switch your own lists to OneDrive?');
  await expect(dialog()).toContainText('Sign in in your browser');
  await expect(dialog()).toContainText('Microsoft asks for one folder of Flint’s own.');
  await expect(dialog().locator('.sync-fact')).toHaveCount(4);
  await expect(dialog()).toContainText('Your spaces stay where they are. Cabin goes on syncing.');
  await picture('switch');
  await main.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await expect(where().getByRole('button', { name: 'Switch to OneDrive…' })).toBeFocused();

  await signsIn('wait');
  await where().getByRole('button', { name: 'Switch to OneDrive…' }).click();
  await dialog().getByRole('button', { name: 'Switch to OneDrive', exact: true }).click();
  await expect(own()).toContainText('Waiting for Microsoft. Finish signing in in your browser.');
  await expect(own()).toContainText('It asks for one folder of Flint’s own, Apps › Flint.');
  // A work account's page for its administrator doesn't come back: the link is offered here (D-222).
  await expect(own().getByRole('button', { name: 'copy the approval link' })).toBeVisible();
  await picture('switch-waiting');
  await own().getByRole('button', { name: 'Cancel' }).click();
  await expect(own()).toContainText('On, with Google Drive · you@gmail.com.');

  // OneDrive can't be reached: it waits, says so, and Cancel leaves all as it was.
  await setOneDrive({ offline: true });
  await where().getByRole('button', { name: 'Switch to OneDrive…' }).click();
  await dialog().getByRole('button', { name: 'Switch to OneDrive', exact: true }).click();
  await expect(own()).toContainText('Moving to OneDrive waits: OneDrive can’t be reached.');
  await expect(own()).toContainText('Google Drive stays in use until everything has arrived.');
  await expect(statusButton()).toHaveAttribute('aria-label', 'Moving your lists to OneDrive');
  await expect(where().getByRole('button')).toHaveCount(0);
  await picture('moving');
  await setOneDrive({ offline: false });
  await own().getByRole('button', { name: 'Cancel' }).click();
  await expect(own()).toContainText('On, with Google Drive · you@gmail.com.');
  await expect(statusButton()).toHaveAttribute('aria-label', 'Synced with Google Drive');
  expect(await oneDrive()).toEqual({});

  // No room: said in its row, until it is put away.
  await setOneDrive({ quota: 60 });
  await where().getByRole('button', { name: 'Switch to OneDrive…' }).click();
  await expect(dialog()).toContainText('you@outlook.com');
  await dialog().getByRole('button', { name: 'Switch to OneDrive', exact: true }).click();
  await expect(own().locator('.space-problem')).toHaveText(
    'Your lists didn’t move. Your OneDrive is full. Nothing changed: your lists still sync with Google Drive.',
  );
  await picture('switch-failed');
  await own().getByRole('button', { name: 'Not now' }).click();
  await expect(own().locator('.space-problem')).toHaveCount(0);
  await expect(own().getByRole('button', { name: 'Sync now' })).toBeVisible();
  expect(await oneDrive()).toEqual({});
  await setOneDrive({ quota: 1e9 });
});

test('D-197: your own lists go to OneDrive, and everything that names the place says so', async () => {
  const before = await drive();
  await openSettings();
  await main.evaluate(() => {
    const page = window as unknown as { moved: string[] };
    page.moved = [];
    document.addEventListener('animationstart', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('#settings-sync .sync-own')) page.moved.push(target.className);
    });
  });
  await typeInPalette(main, 'Switch your own lists');
  await main.locator('.palette-item', { hasText: 'Switch your own lists to OneDrive…' }).click();
  await dialog().getByRole('button', { name: 'Switch to OneDrive', exact: true }).click();
  await expect(own()).toContainText('On, with OneDrive · you@outlook.com.');
  await expect(where()).toContainText('OneDrive · My files › Apps › Flint › Flint (development)');
  await expect(where().getByRole('button', { name: 'Switch to Google Drive…' })).toBeVisible();
  expect(await oneDrive()).toEqual(before);
  // Its states come in with motion (D-89).
  expect(
    await main.evaluate(() => (window as unknown as { moved: string[] }).moved.length),
  ).toBeGreaterThan(0);
  const microsoft = account().filter({ hasText: 'you@outlook.com' });
  await expect(microsoft).toContainText(
    'Syncs your own lists. Can open only its folder Apps › Flint.',
  );
  await expect(account().filter({ hasText: 'you@gmail.com' })).toContainText(
    'Syncs the space Cabin.',
  );
  await picture('onedrive');
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Synced with OneDrive');
  await nav('Groceries').click({ button: 'right' });
  await expect(menu().getByRole('menuitemradio', { name: /Sync with OneDrive/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await main.keyboard.press('Escape');
  // A change made here goes there, not to Google Drive.
  const groceries = await file('Groceries.md');
  await writeFile(join(flint, 'Groceries.md'), `${groceries}- [ ] Rice [id:: ffffff]\n`);
  await expect
    .poll(async () => {
      await syncNow();
      return (await oneDrive())['Groceries'];
    })
    .toContain('Rice');
  expect((await drive())['Groceries']).not.toContain('Rice');
  // An account that gave its folder only can't hold a space yet: it is asked for more first.
  await typeInPalette(main, 'New space');
  await main.locator('.palette-item', { hasText: 'New space…' }).first().click();
  const made = main.locator('.space-new');
  await made.locator('.sync-option', { hasText: 'Your devices' }).click();
  await expect(made.locator('.space-account')).toHaveText(['you@gmail.com']);
  await main.keyboard.press('Escape');
  await expect(made).toHaveCount(0);
});

test('D-197: another PC moves your lists: this one pauses, says where, and goes along', async () => {
  await movedAway('google', 'you@gmail.com');
  await syncNow();
  await expect(statusButton()).toHaveAttribute('aria-label', 'Sync is paused: your lists moved');
  // Said by itself, once, with the way to go along (D-222).
  const toast = main.locator('.toast:not(.leaving)');
  await expect(toast).toContainText(
    'Your lists moved to Google Drive on LAPTOP. This PC is paused.',
  );
  await expect(toast.getByRole('button', { name: 'Switch this PC too…' })).toBeVisible();
  await toast.getByRole('button', { name: 'Not now' }).click();
  await expect(toast).toHaveCount(0);
  await syncNow();
  await expect(toast).toHaveCount(0);
  await openSettings();
  await expect(own()).toContainText('Paused: your lists moved to Google Drive on LAPTOP, today at');
  await expect(own()).toContainText('Changes you make here wait, and go along when you switch.');
  await expect(main.locator('#settings-sync .sync-under')).toHaveCount(0);
  await picture('moved');
  const reading = await file('Reading.md');
  await writeFile(join(flint, 'Reading.md'), `${reading}- [ ] Refactoring [id:: gggggg]\n`);
  await statusButton().click();
  const popover = main.locator('.sync-popover');
  await expect(popover).toContainText('Your lists moved to Google Drive');
  await popover.getByRole('button', { name: 'Switch this PC too…' }).click();
  // Its account is connected already: no sign-in.
  await expect(own()).toContainText('On, with Google Drive · you@gmail.com.');
  await syncNow();
  await expect.poll(async () => (await drive())['Reading']).toContain('Refactoring');
  expect(await file('Groceries.md')).toContain('Rice');
  // Going back replaces what OneDrive still has: said first.
  await where().getByRole('button', { name: 'Switch to OneDrive…' }).click();
  await expect(dialog().locator('.space-problem')).toContainText(
    'OneDrive still has your lists from when you left it today at',
  );
  await expect(dialog().getByRole('button', { name: 'Switch and replace' })).toBeVisible();
  await picture('switch-back');
  await main.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await account()
    .filter({ hasText: 'you@outlook.com' })
    .getByRole('button', { name: 'Disconnect…' })
    .click();
  await dialog().getByRole('button', { name: 'Disconnect on this PC' }).click();
  await expect(account()).toHaveCount(1);
});

test('Disconnect, on this PC only: it says what stops here, and keeps everything here and in Drive', async () => {
  const before = await drive();
  await openSettings();
  await account().getByRole('button', { name: 'Disconnect…' }).click();
  await expect(dialog()).toContainText('Disconnect Google on this PC?');
  await expect(dialog().locator('.sync-stops')).toContainText('Your own lists');
  await expect(dialog()).toContainText('Your other devices stay signed in');
  await dialog().getByRole('button', { name: 'Disconnect on this PC' }).click();
  await expect(account()).toHaveCount(0);
  await expect(own().getByRole('button', { name: 'Start syncing…' })).toBeVisible();
  await expect(main.locator('#settings-sync')).toContainText('No accounts yet');
  expect(await drive()).toEqual(before);
  expect(await file('Groceries.md')).toContain('Light bulbs');
  // Google is no longer asked about the account.
  await expect.poll(watched).toEqual([]);
});

test('Ctrl+K has each action of the section (D-106)', async () => {
  const offers = async (typed: string, label: string): Promise<void> => {
    await typeInPalette(main, typed);
    await expect(main.locator('.palette-item', { hasText: label }).first()).toBeVisible();
    await main.keyboard.press('Escape');
    await expect(main.locator('.palette-field')).toHaveCount(0);
  };
  await offers('start syncing', 'Start syncing your own lists…');
  await offers('new shared', 'New shared space…');
  await offers('add a google', 'Add a Google account…');
  await openSettings();
  await main.locator('#settings-sync').getByRole('button', { name: 'Add Google…' }).click();
  // Connected again, its space goes on by itself.
  await expect(account()).toContainText('Syncs the space Cabin.');
  await offers('disconnect', 'Disconnect Google · you@gmail.com…');
});

test('no request leaves Flint (APP-09)', async () => {
  expect((await hooks()).blockedRequests).toEqual([]);
});
