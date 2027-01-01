import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/**
 * CAP-05, SPACE-04, D-232: a list picked for `##` is meant whatever is in its name (the shorthand
 * reads only letters, digits, `_`, `.` and `-`): in the capture popup, the main window's composer
 * and mini's, from the `##` menu, the close-match card and the # button, and in a kept draft.
 * Its own Flint on the suite's fixed clock (D-107), off-screen, never focused.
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
let app: ElectronApplication;
let main: Page;

/** The lists, what is typed to find each, and its `##` once picked. */
const NAMES = [
  ['R&D', 'r', '##R&D'],
  ["Alex's list", 'alex', "##Alex's-list"],
  ['🛒 Shop', 'shop', '##🛒-Shop'],
] as const;

const file = (name: string): Promise<string> => readFile(join(flint, `${name}.md`), 'utf8');
const lists = async (): Promise<string[]> =>
  (await readdir(flint)).filter((name) => name.endsWith('.md')).sort();
const call = (name: 'showPopup' | 'showMini'): Promise<void> =>
  app.evaluate((_electron, hook) => {
    (globalThis as { __flintE2E?: Record<string, (() => void) | undefined> }).__flintE2E?.[
      hook
    ]?.();
  }, name);
const page = async (part: string): Promise<Page> => {
  const find = (): Page | undefined => app.windows().find((each) => each.url().includes(part));
  await expect.poll(() => find() !== undefined, { timeout: 15_000 }).toBe(true);
  return find() as Page;
};

const launch = async (): Promise<void> => {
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
  main = await page('main-window');
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.getTitle() === 'Flint');
    if (!window) return;
    window.setSkipTaskbar(true);
    window.setBounds({ x: -6000, y: 0, width: 1300, height: 760 });
    window.showInactive();
  });
  await expect(main.locator('.sidebar .nav', { hasText: 'R&D' })).toBeVisible();
};

test.beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-names-'));
  flint = join(dataDirectory, 'Flint');
  await mkdir(join(flint, '.flint'), { recursive: true });
  const header = (id: string): string => `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n`;
  await writeFile(join(flint, 'Inbox.md'), header('inbox'));
  await writeFile(join(flint, 'R&D.md'), header('rnd1'));
  await writeFile(join(flint, "Alex's list.md"), header('alx1'));
  await writeFile(join(flint, '🛒 Shop.md'), header('shp1'));
  await launch();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dataDirectory, { recursive: true, force: true });
});

/** Types a task and a `##`, takes the list from the menu and saves: all of it, in the right list. */
const pickInMenu = async (
  input: Locator,
  option: (name: string) => Locator,
  task: string,
): Promise<void> => {
  for (const [name, typed, token] of NAMES) {
    await input.click();
    await input.pressSequentially(`${task} ##${typed}`);
    await option(name).click();
    await expect(input).toHaveValue(`${task} ${token}`);
    await expect(option(name)).toHaveCount(0);
    // The cursor going back into the name doesn't open the menu for a part of it.
    for (let step = 1; step < token.length - 2; step++) await input.press('ArrowLeft');
    await expect(option(name)).toHaveCount(0);
    await input.press('End');
    await input.press('Enter');
    await expect
      .poll(() => file(name))
      .toMatch(new RegExp(`- \\[ \\] ${task} (\\[pinned:: true\\] )?\\[id:: `));
    await expect(input).toHaveValue('');
  }
  expect(await lists()).toEqual(["Alex's list.md", 'Inbox.md', 'R&D.md', '🛒 Shop.md'].sort());
  expect(await file('Inbox')).not.toContain(task);
};

test('the capture popup: a list picked in the ## menu, whatever is in its name', async () => {
  const popup = await page('capture-popup');
  const box = popup.locator('#capture');
  for (const [name, typed, token] of NAMES) {
    await call('showPopup');
    await box.fill(`Popup task ##${typed}`);
    await popup.locator('.suggestion', { hasText: name }).click();
    await expect(box).toHaveValue(`Popup task ${token}`);
    await expect(popup.locator('.chip')).toHaveText([name]);
    await expect(popup.locator('#suggestions')).toBeHidden();
    for (let step = 1; step < token.length - 2; step++) await box.press('ArrowLeft');
    await expect(popup.locator('#suggestions')).toBeHidden();
    await box.press('Enter');
    await expect.poll(() => file(name)).toMatch(/- \[ \] Popup task \[id:: /);
    await expect(box).toHaveValue('');
  }
  expect(await lists()).toHaveLength(4);
  expect(await file('Inbox')).not.toContain('Popup task');
});

test('the capture popup: the close-match card and the # button', async () => {
  const popup = await page('capture-popup');
  const box = popup.locator('#capture');
  await call('showPopup');
  await box.fill('Card task ##Alex !h');
  await expect(popup.locator('.option').first()).toContainText("Alex's list");
  await box.press('Enter');
  await expect(box).toHaveValue("Card task ##Alex's-list !h");
  await expect(popup.locator('.choice')).toBeHidden();
  await box.press('Enter');
  await expect
    .poll(() => file("Alex's list"))
    .toMatch(/- \[ \] Card task \[priority:: high\] \[id:: /);
  await expect(box).toHaveValue('');

  await call('showPopup');
  await box.fill('Button task');
  await popup.locator('.tool[data-picker="list"]').click();
  await popup.locator('.fl-picker .fl-picker-row', { hasText: 'R&D' }).click();
  await expect(box).toHaveValue('Button task ##R&D');
  await expect(popup.locator('.chip')).toHaveText(['R&D']);
  // Picked again: the first one goes whole.
  await popup.locator('.tool[data-picker="list"]').click();
  await popup.locator('.fl-picker .fl-picker-row', { hasText: 'Shop' }).click();
  await expect(box).toHaveValue('Button task ##🛒-Shop');
  await box.press('Enter');
  await expect.poll(() => file('🛒 Shop')).toMatch(/- \[ \] Button task \[id:: /);
  await expect(box).toHaveValue('');
});

test("the main window's composer: the ## menu, the card and the # button", async () => {
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  const input = main.locator('.composer-input');
  await pickInMenu(
    input,
    (name) => main.locator('.composer-suggestion', { hasText: name }),
    'Composer task',
  );

  await input.click();
  await input.pressSequentially('Composer card ##Alex !h');
  await expect(main.locator('.composer-option').first()).toContainText("Alex's list");
  await input.press('Enter');
  await expect(input).toHaveValue("Composer card ##Alex's-list !h");
  await expect(main.locator('.composer-chips .chip')).toHaveText(['High', "→ Alex's list"]);
  await input.press('Enter');
  await expect.poll(() => file("Alex's list")).toMatch(/- \[ \] Composer card \[priority:: high\]/);

  await input.click();
  await input.pressSequentially('Composer button');
  await main.getByRole('button', { name: 'Choose list' }).click();
  await main.locator('.fl-picker .fl-picker-row', { hasText: 'R&D' }).click();
  await expect(input).toHaveValue('Composer button ##R&D');
  await input.press('Enter');
  await expect.poll(() => file('R&D')).toMatch(/- \[ \] Composer button \[id:: /);
});

test('the # button: a new list by the name it was given, also one like another list', async () => {
  const input = main.locator('.composer-input');
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  for (const [task, name] of [
    ['New with a sign', 'Q&A'],
    ['New and alike', 'Sho'],
    ['New and short', 'Alex'],
  ] as const) {
    await input.click();
    await input.pressSequentially(task);
    await main.getByRole('button', { name: 'Choose list' }).click();
    await main.locator('.fl-picker-search').fill(name);
    await main.locator('.fl-picker .fl-picker-row', { hasText: `New list "${name}"` }).click();
    await expect(input).toHaveValue(`${task} ##${name}`);
    await expect(main.locator('.composer-chips .chip')).toHaveText([`New list ${name}`]);
    // D-40: the first Enter takes the card, the next one saves.
    await input.press('Enter');
    await expect(main.locator('.composer-choice')).toHaveCount(0);
    await input.press('Enter');
    await expect
      .poll(() => file(name).catch(() => ''))
      .toMatch(new RegExp(`- \\[ \\] ${task} \\[id:: `));
  }
});

test('a draft keeps what was picked: in the composer per list, in the popup over a restart', async () => {
  const input = main.locator('.composer-input');
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  await input.click();
  await input.pressSequentially('Kept here ##r');
  await main.locator('.composer-suggestion', { hasText: 'R&D' }).click();
  await expect(input).toHaveValue('Kept here ##R&D');
  await main.locator('.sidebar .nav', { hasText: 'Shop' }).first().click();
  await expect(main.locator('.composer-input')).toHaveValue('');
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  await expect(input).toHaveValue('Kept here ##R&D');
  await input.press('Enter');
  await expect.poll(() => file('R&D')).toMatch(/- \[ \] Kept here \[id:: /);

  let popup = await page('capture-popup');
  await call('showPopup');
  await popup.locator('#capture').fill('Kept over a restart ##r');
  await popup.locator('.suggestion', { hasText: 'R&D' }).click();
  await popup.locator('#capture').press('Escape');
  await expect
    .poll(() => readFile(join(dataDirectory, 'appdata', 'drafts.json'), 'utf8').catch(() => ''))
    .toContain('Kept over a restart ##R&D');
  await app.close();
  await launch();
  popup = await page('capture-popup');
  await call('showPopup');
  await expect(popup.locator('#capture')).toHaveValue('Kept over a restart ##R&D');
  await expect(popup.locator('.chip')).toHaveText(['R&D']);
  await popup.locator('#capture').press('Enter');
  await expect.poll(() => file('R&D')).toMatch(/- \[ \] Kept over a restart \[id:: /);
});

test("mini's composer: a list picked in the ## menu, whatever is in its name", async () => {
  for (const name of ['Q&A', 'Sho', 'Alex']) await rm(join(flint, `${name}.md`), { force: true });
  await call('showMini');
  const mini = await page('/mini/');
  // Its Today: the task is pinned, and still goes to the picked list.
  await pickInMenu(
    mini.locator('.composer-input'),
    (name) => mini.locator('.composer-suggestion', { hasText: name }),
    'Mini task',
  );
});
