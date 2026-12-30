import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { typeInPalette } from './palette.js';

/**
 * NOTE-11 (D-216): locked notes. Windows Hello is never asked: the tests' hook answers for it. Its
 * own Flint on the suite's fixed clock (D-107), off-screen, never focused.
 */
test.describe.configure({ mode: 'serial' });

const appDirectory = join(import.meta.dirname, '..');
const electronPath = execFileSync(process.execPath, ['-p', "require('electron')"], {
  cwd: appDirectory,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
}).trim();
const CLOCK_OFFSET = new Date(2026, 2, 10, 10, 0).getTime() - Date.now();
const SECRET = 'The cake is at five';

let dataDirectory: string;
let flint: string;
let app: ElectronApplication;
let main: Page;

type Hooks = {
  hello?: 'verified' | 'cancelled' | 'none';
  helloAsked?: string[];
  opened: string[];
  savePdfTo?: string;
};
const hello = (answer: 'verified' | 'cancelled' | 'none'): Promise<void> =>
  app.evaluate((_electron, value) => {
    const hooks = (globalThis as { __flintE2E?: Hooks }).__flintE2E;
    if (hooks) hooks.hello = value;
  }, answer);
const nav = (name: string): Locator =>
  main.locator('.nav:not(.flip-ghost)', { hasText: name }).first();
const menu = async (name: string, item: string): Promise<void> => {
  await nav(name).click({ button: 'right' });
  await main.locator('.fl-menu .fl-menu-item', { hasText: item }).click();
};
const locked = (): Locator => main.locator('.locked-note');
const editor = (): Locator => main.locator('.note-card .cm-content');
/** What any part of the window has of the note's text. */
const shows = (page: Page = main): Promise<boolean> =>
  page.evaluate((text) => document.documentElement.innerHTML.includes(text), SECRET);

test.beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-locked-'));
  flint = join(dataDirectory, 'Flint');
  await mkdir(join(flint, '.flint'), { recursive: true });
  await writeFile(join(flint, 'Inbox.md'), '---\nflint: 1\nid: inbox\nmode: tasks\n---\n');
  await writeFile(
    join(flint, 'Birthday surprise.md'),
    `---\nflint: 1\nid: party\nmode: note\n---\n${SECRET}.\n`,
  );
  await writeFile(
    join(flint, 'Roadmap.md'),
    '---\nflint: 1\nid: roadmap\nmode: note\n---\nOpen.\n',
  );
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
    window.setBounds({ x: -6000, y: 0, width: 1300, height: 700 });
    window.showInactive();
  });
  await expect(nav('Birthday surprise')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dataDirectory, { recursive: true, force: true });
});

test('without Windows Hello a note can’t be locked, and Flint says why', async () => {
  await hello('none');
  await menu('Birthday surprise', 'Lock');
  await expect(main.locator('.toast', { hasText: 'Set up Windows Hello' })).toBeVisible();
  await expect(nav('Birthday surprise').locator('.lock-mark')).toHaveCount(0);
});

test('the first lock says what it is; the note stays open until it is left', async () => {
  await hello('cancelled');
  await nav('Birthday surprise').click();
  await expect(editor()).toContainText(SECRET);
  await menu('Birthday surprise', 'Lock');
  const dialog = main.getByRole('dialog', { name: 'Lock “Birthday surprise”?' });
  await expect(dialog).toContainText('isn’t encrypted');
  await dialog.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(nav('Birthday surprise').locator('.lock-mark')).toBeVisible();
  await expect(main.locator('.lock-now')).toBeVisible();
  await expect(editor()).toContainText(SECRET);
  // What is typed is saved, and the note closes with the next place.
  await editor().click();
  await main.keyboard.press('Control+End');
  await main.keyboard.type('Eight guests');
  await nav('Roadmap').click();
  await expect(editor()).toContainText('Open.');
  await expect
    .poll(() => readFile(join(flint, 'Birthday surprise.md'), 'utf8'))
    .toContain('Eight guests');
  await nav('Birthday surprise').click();
  await expect(locked()).toContainText('This note is locked');
  await expect(editor()).toHaveCount(0);
  expect(await shows()).toBe(false);
});

test('Unlock opens it once Windows Hello says yes; Lock now closes it', async () => {
  await locked().getByRole('button', { name: 'Unlock' }).click();
  await expect(locked()).toBeVisible();
  await hello('verified');
  await locked().getByRole('button', { name: 'Unlock' }).click();
  await expect(editor()).toContainText(SECRET);
  await expect(main.locator('.header-status')).toContainText('Locks when you leave it');
  await main.locator('.lock-now').click();
  await expect(locked()).toBeVisible();
  expect(await shows()).toBe(false);
  const asked = await app.evaluate(
    () => (globalThis as { __flintE2E?: Hooks }).__flintE2E?.helloAsked ?? [],
  );
  expect(new Set(asked)).toEqual(new Set(['Birthday surprise']));
});

test('search finds it by its title only', async () => {
  await typeInPalette(main, 'cake is at');
  await expect(main.locator('.palette')).toBeVisible();
  await expect(main.locator('.palette')).not.toContainText(SECRET);
  await main.keyboard.press('Escape');
  await typeInPalette(main, 'Birthday');
  await expect(main.locator('.palette')).toContainText('Birthday surprise');
  await main.keyboard.press('Escape');
  await expect(main.locator('.palette')).toHaveCount(0);
});

test('a copy and a PDF ask first, and nothing is made when the answer is no', async () => {
  const target = join(dataDirectory, 'Birthday.pdf');
  await app.evaluate((_electron, path) => {
    const hooks = (globalThis as { __flintE2E?: Hooks }).__flintE2E;
    if (hooks) hooks.savePdfTo = path;
  }, target);
  await hello('cancelled');
  await menu('Birthday surprise', 'Export as PDF…');
  await menu('Birthday surprise', 'Duplicate');
  await expect(nav('Birthday surprise copy')).toHaveCount(0);
  await expect(stat(target)).rejects.toThrow();
  await hello('verified');
  await menu('Birthday surprise', 'Duplicate');
  await expect(nav('Birthday surprise copy').locator('.lock-mark')).toBeVisible();
});

test('mini mode has only its title', async () => {
  const view = await main.evaluate(() => window.flintMain.view('party'));
  expect(view).toMatchObject({ locked: 'closed', noteText: null });
  await nav('Birthday surprise').click();
  await locked().getByRole('button', { name: 'Unlock' }).click();
  await expect(editor()).toContainText(SECRET);
  // The text is in the main window now; mini asks main for the same note, and hasn't got it.
  await main.locator('button:has(svg)[aria-label="Mini mode"]').first().click();
  await expect.poll(() => app.windows().some((page) => page.url().includes('mini'))).toBe(true);
  const mini = app.windows().find((page) => page.url().includes('mini')) as Page;
  await expect
    .poll(() => mini.evaluate(() => window.flintMain.view('party')))
    .toMatchObject({ locked: 'closed', noteText: null });
  expect(await shows(mini)).toBe(false);
  await expect(editor()).toContainText(SECRET);
});

test('hiding the window closes the note; Remove lock asks first', async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.getTitle() === 'Flint');
    window?.hide();
    window?.showInactive();
  });
  await expect(locked()).toBeVisible();
  await hello('cancelled');
  await menu('Birthday surprise', 'Remove lock');
  await expect(locked()).toBeVisible();
  await hello('verified');
  await menu('Birthday surprise', 'Remove lock');
  await expect(editor()).toContainText(SECRET);
  await expect(nav('Birthday surprise').locator('.lock-mark')).toHaveCount(0);
});
