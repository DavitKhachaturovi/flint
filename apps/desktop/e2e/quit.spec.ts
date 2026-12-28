import { execFile, execFileSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/**
 * D-138: Flint quits cleanly whatever was just closing. A quit while the capture popup was still
 * fading out (Esc, a capture) used to hit the popup's fade timer after the window was gone; the
 * error that threw left Flint unable to exit (an error box nobody saw). Restart to update (D-136)
 * quits the same way, so it is checked with a draft waiting too. Each test starts its own Flint on
 * the suite's fixed clock (D-107), off-screen.
 */
test.describe.configure({ mode: 'serial' });

const appDirectory = join(import.meta.dirname, '..');
const electronPath = execFileSync(process.execPath, ['-p', "require('electron')"], {
  cwd: appDirectory,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
}).trim();
const CLOCK_OFFSET = new Date(2026, 2, 10, 10, 0).getTime() - Date.now();
const NOW = new Date(2026, 2, 10, 10, 0).getTime();

let dataDirectory = '';
/** Flint's process (Playwright's handle is gone once the app has exited). */
let child: ReturnType<ElectronApplication['process']> | undefined;

async function launch(): Promise<{ app: ElectronApplication; main: Page }> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  const started = await electron.launch({
    executablePath: electronPath,
    args: [appDirectory, '--hidden'],
    env: {
      ...env,
      FLINT_E2E: '1',
      FLINT_DATA_DIR: dataDirectory,
      FLINT_E2E_CLOCK_OFFSET: String(CLOCK_OFFSET),
    },
  });
  child = started.process();
  await expect
    .poll(() => started.windows().some((page) => page.url().includes('main-window')), {
      timeout: 15_000,
    })
    .toBe(true);
  const main = started.windows().find((page) => page.url().includes('main-window')) as Page;
  await main.waitForLoadState('domcontentloaded');
  await started.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.getTitle() === 'Flint');
    if (!window) return;
    window.setSkipTaskbar(true);
    window.setBounds({ x: -6000, y: 0, width: 1600, height: 900 });
    window.showInactive();
  });
  return { app: started, main };
}

/** Started again after a kill: its helper processes may still hold its data for a moment. */
async function launchAgain(): Promise<{ app: ElectronApplication; main: Page }> {
  for (let left = 4; ; left--) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      return await launch();
    } catch (error) {
      if (left === 0) throw error;
    }
  }
}

/** Whether Flint's process ends within `ms`. */
function exitsWithin(ms: number): Promise<boolean> {
  const running = child;
  if (!running || running.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    running.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** Flint ends within `ms`; if not, how far its quit got. */
async function exits(ms: number): Promise<void> {
  if (await exitsWithin(ms)) return;
  const log = await readFile(join(dataDirectory, 'logs', 'flint.log'), 'utf8');
  const quitLines = log.split('\n').filter((each) => /quit|error/i.test(each));
  throw new Error(`Flint still runs after ${ms} ms. Its quit so far:\n${quitLines.join('\n')}`);
}

/** Asks Flint to quit, as the tray's Quit does. */
function quit(running: ElectronApplication): void {
  void running
    .evaluate(({ app: electronApp }) => {
      setTimeout(() => electronApp.quit(), 0);
    })
    .catch(() => undefined);
}

const popupOf = (running: ElectronApplication): Page | undefined =>
  running.windows().find((page) => page.url().includes('capture-popup'));

test.beforeEach(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-quit-'));
  await mkdir(join(dataDirectory, 'Flint'), { recursive: true });
  await mkdir(join(dataDirectory, 'appdata'), { recursive: true });
});

test.afterEach(async () => {
  if (child && child.exitCode === null) child.kill();
  child = undefined;
  await chmod(tripFile(), 0o666).catch(() => undefined);
  for (const id of SLOW) await chmod(slowFile(id), 0o666).catch(() => undefined);
  // An ended app's files stay held for a moment; a temporary folder left behind fails nothing.
  await rm(dataDirectory, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  }).catch(() => undefined);
});

test('a quit while the popup fades out (opened from clipboard history, Esc keeps a draft) exits cleanly (CAP-08, NAV-08, D-138)', async () => {
  const { app: running, main } = await launch();
  await running.evaluate((_, at) => {
    const hooks = (
      globalThis as {
        __flintE2E?: { clipboardHistory?: unknown; clipboardSequence?: number };
      }
    ).__flintE2E;
    if (!hooks) return;
    hooks.clipboardHistory = {
      kind: 'ok',
      items: [{ id: 'c1', at: at - 60_000, text: 'deploy the hotfix tonight' }],
    };
    hooks.clipboardSequence = (hooks.clipboardSequence ?? 0) + 1;
  }, NOW);
  await main.locator('.nav', { hasText: 'Inbox' }).click();
  await main.locator('.main .composer-input').click();
  await main.keyboard.press('Control+Shift+h');
  await expect(main.locator('.fl-picker .fl-picker-row')).toHaveCount(1);
  // Capture as task: the popup opens the way the hotkey opens it (the foreground fallback too).
  await main.keyboard.type('hotfix');
  await main.keyboard.press('Shift+Enter');
  await expect.poll(() => popupOf(running) !== undefined, { timeout: 15_000 }).toBe(true);
  const popup = popupOf(running) as Page;
  await expect(popup.locator('#capture')).toHaveValue('deploy the hotfix tonight');
  // Esc keeps it as a draft and the card fades out (140 ms); the quit lands in that fade.
  await popup.locator('#capture').press('Escape');
  await new Promise((resolve) => setTimeout(resolve, 50));
  quit(running);
  await exits(10_000);
  const drafts = await readFile(join(dataDirectory, 'appdata', 'drafts.json'), 'utf8');
  expect(drafts).toContain('deploy the hotfix tonight');
  // Nothing threw on the way out (D-138: the closed popup's fade timer used to).
  expect(await readFile(join(dataDirectory, 'logs', 'flint.log'), 'utf8')).not.toContain(
    'main process error',
  );
});

test('Restart to update quits cleanly with a draft in the popup (APP-06, CAP-08, D-136, D-138)', async () => {
  const { app: running, main } = await launch();
  await expect
    .poll(() =>
      running.evaluate(
        () =>
          (globalThis as { __flintE2E?: { updater?: unknown } }).__flintE2E?.updater !== undefined,
      ),
    )
    .toBe(true);
  await running.evaluate(() =>
    (globalThis as { __flintE2E?: { showPopup?: () => void } }).__flintE2E?.showPopup?.(),
  );
  await expect.poll(() => popupOf(running) !== undefined, { timeout: 15_000 }).toBe(true);
  const popup = popupOf(running) as Page;
  await popup.locator('#capture').fill('call the bank about the card');
  await popup.locator('#capture').press('Escape');
  await running.evaluate(() =>
    (
      globalThis as {
        __flintE2E?: { updater?: { emit: (event: string, arg?: unknown) => void } };
      }
    ).__flintE2E?.updater?.emit('update-downloaded', { version: '9.9.9' }),
  );
  const toast = main.locator('.toast');
  await expect(toast).toContainText('Update ready');
  // Flint quits as the click lands, so Playwright may see the page close under its click.
  await toast
    .getByRole('button', { name: 'Restart now' })
    .click()
    .catch(() => undefined);
  await exits(10_000);
  const log = await readFile(join(dataDirectory, 'logs', 'flint.log'), 'utf8');
  expect(log).toContain('restarting to install 9.9.9');
  // D-140: Flint hid and said so before the installer started.
  expect(log).toContain('update notice shown: Updating Flint to 9.9.9, the windows hidden');
  expect(log).not.toContain('main process error');
  const drafts = await readFile(join(dataDirectory, 'appdata', 'drafts.json'), 'utf8');
  expect(drafts).toContain('call the bank about the card');
});

/** What a test reads and sets of the quit question (D-201). */
interface QuitHooks {
  quit?: () => void;
  quitAnswers?: string[];
  quitQuestions?: string[];
  copied?: string[];
  updater?: { installs: number; emit: (event: string, arg?: unknown) => void };
}
const hooked = <T>(running: ElectronApplication, what: keyof QuitHooks): Promise<T> =>
  running.evaluate(
    (_electron, name) =>
      (globalThis as { __flintE2E?: Record<string, unknown> }).__flintE2E?.[name] as T,
    what,
  );
const answer = (running: ElectronApplication, answers: string[]): Promise<void> =>
  running.evaluate((_electron, next) => {
    const hooks = (globalThis as { __flintE2E?: QuitHooks }).__flintE2E;
    if (hooks) hooks.quitAnswers = next;
  }, answers);
/** The tray's Quit. */
const trayQuit = (running: ElectronApplication): void =>
  void running
    .evaluate(() => {
      setTimeout(() => (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.quit?.(), 0);
    })
    .catch(() => undefined);
const asked = async (running: ElectronApplication): Promise<string[]> =>
  (await hooked<string[] | undefined>(running, 'quitQuestions')) ?? [];

const TRIP = '---\nflint: 1\nid: trip\nmode: note\n---\n';
const tripFile = (): string => join(dataDirectory, 'Flint', 'Trip.md');
const ownCopy = (): string => join(dataDirectory, 'appdata', 'unwritten.json');
const flintLog = (): Promise<string> => readFile(join(dataDirectory, 'logs', 'flint.log'), 'utf8');

/** Text typed in a note that neither its file nor Flint's own copy can take. */
async function nowhereToSave(): Promise<{ app: ElectronApplication; main: Page }> {
  await writeFile(tripFile(), `${TRIP}Tickets`);
  const running = await launch();
  await running.main.locator('.nav', { hasText: 'Trip' }).click();
  const note = running.main.locator('.note-editor .cm-content');
  await expect(note).toHaveText('Tickets');
  await chmod(tripFile(), 0o444);
  // A folder that isn't empty, where Flint's copy would be: neither written nor deleted.
  await mkdir(join(ownCopy(), 'in the way'), { recursive: true });
  await note.click();
  await running.main.keyboard.press('Control+End');
  await running.main.keyboard.type(' for Alex');
  await expect.poll(flintLog, { timeout: 20_000 }).toContain('not kept for the next start');
  return running;
}

test('text that is nowhere on disk: Quit asks first; staying keeps it, and all of Flint; quitting anyway quits (D-201)', async () => {
  const { app: running, main } = await nowhereToSave();
  const note = main.locator('.note-editor .cm-content');
  await answer(running, ['copy', 'stay']);
  trayQuit(running);
  await expect.poll(async () => (await asked(running)).length, { timeout: 15_000 }).toBe(2);
  expect((await asked(running))[0]).toContain('“Trip” isn’t saved');
  expect((await hooked<string[]>(running, 'copied')).at(-1)).toBe('Tickets for Alex');
  // Nothing of Flint has stopped: no quit began, and typing, adding and capturing go on.
  expect(await exitsWithin(1500)).toBe(false);
  expect(await flintLog()).not.toMatch(/Z quitting/);
  await expect(note).toHaveText('Tickets for Alex');
  await note.click();
  await main.keyboard.press('Control+End');
  await main.keyboard.type(' and Sam');
  await main.locator('.nav', { hasText: 'Inbox' }).click();
  await main.locator('.main .composer-input').click();
  await main.keyboard.type('Pack');
  await main.keyboard.press('Enter');
  await expect
    .poll(() => readFile(join(dataDirectory, 'Flint', 'Inbox.md'), 'utf8'))
    .toContain('Pack');
  // Asked again at the next Quit, with what was typed since; that one quits.
  await answer(running, ['quit']);
  trayQuit(running);
  await exits(15_000);
  const log = await flintLog();
  expect(log).toContain('quitting: windows closed');
  expect(log).not.toContain('main process error');
  expect(log).not.toMatch(/Trip|Alex/);
  // Asked once for each Quit but the copy's second look: never again on the way out.
  expect(log.match(/asked before quitting/g)).toHaveLength(3);
});

test('stayed: the text is saved by itself once its file can be written, and Quit asks no more (D-201)', async () => {
  const { app: running } = await nowhereToSave();
  await answer(running, ['stay']);
  trayQuit(running);
  await expect.poll(async () => (await asked(running)).length, { timeout: 15_000 }).toBe(1);
  await chmod(tripFile(), 0o666);
  await expect
    .poll(() => readFile(tripFile(), 'utf8'), { timeout: 20_000 })
    .toBe(`${TRIP}Tickets for Alex`);
  await rm(ownCopy(), { recursive: true });
  trayQuit(running);
  await exits(15_000);
  expect((await flintLog()).match(/asked before quitting/g)).toHaveLength(1);
});

test('text only Flint’s own copy could take: Quit asks nothing, and the next start writes it (D-201)', async () => {
  await writeFile(tripFile(), `${TRIP}Tickets`);
  const { app: running, main } = await launch();
  await main.locator('.nav', { hasText: 'Trip' }).click();
  const note = main.locator('.note-editor .cm-content');
  await expect(note).toHaveText('Tickets');
  await chmod(tripFile(), 0o444);
  await note.click();
  await main.keyboard.press('Control+End');
  await main.keyboard.type(' for Alex');
  await expect(note).toHaveText('Tickets for Alex');
  await main.waitForTimeout(700);
  trayQuit(running);
  await exits(15_000);
  expect(await flintLog()).not.toContain('asked before quitting');
  expect(await readFile(tripFile(), 'utf8')).toBe(`${TRIP}Tickets`);
  await chmod(tripFile(), 0o666);
  const next = await launch();
  await expect
    .poll(() => readFile(tripFile(), 'utf8'), { timeout: 15_000 })
    .toBe(`${TRIP}Tickets for Alex`);
  await expect
    .poll(async () => (await readdir(join(dataDirectory, 'appdata'))).includes('unwritten.json'))
    .toBe(false);
  trayQuit(next.app);
  await exits(15_000);
});

test('Restart to update asks before the installer starts; staying starts none and hides nothing (APP-06, D-201)', async () => {
  const { app: running, main } = await nowhereToSave();
  await expect
    .poll(() =>
      running.evaluate(
        () => (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater !== undefined,
      ),
    )
    .toBe(true);
  await running.evaluate(() =>
    (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater?.emit('update-downloaded', {
      version: '9.9.9',
    }),
  );
  await answer(running, ['stay']);
  await main.locator('.toast').getByRole('button', { name: 'Restart now' }).click();
  await expect.poll(async () => (await asked(running)).length, { timeout: 15_000 }).toBe(1);
  expect(await exitsWithin(1500)).toBe(false);
  expect(
    await running.evaluate(({ BrowserWindow }) => ({
      installs: (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater?.installs,
      visible: BrowserWindow.getAllWindows()
        .find((each) => each.getTitle() === 'Flint')
        ?.isVisible(),
    })),
  ).toEqual({ installs: 0, visible: true });
  await answer(running, ['quit']);
  await main.evaluate(() => window.flintMain.updatesRestart());
  await exits(15_000);
  expect(await flintLog()).toContain('restarting to install 9.9.9');
});

test('another Quit while Flint is quitting asks nothing again, and it ends (D-201)', async () => {
  const { app: running } = await nowhereToSave();
  await answer(running, ['quit']);
  // The second Quit lands in the first one's last saves; the process then stays 3 s longer than it
  // would, or it would be gone before a wrong second question.
  await running.evaluate(({ app: electronApp }) => {
    electronApp.once('will-quit', (event) => {
      event.preventDefault();
      setTimeout(() => electronApp.quit(), 3000);
    });
    electronApp.once('before-quit', () => {
      setTimeout(() => (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.quit?.(), 0);
    });
  });
  trayQuit(running);
  await exits(15_000);
  expect((await flintLog()).match(/asked before quitting/g)).toHaveLength(1);
});

test('Quit right after Restart to update was answered: not asked again, and the update goes on (APP-06, D-201)', async () => {
  const { app: running, main } = await nowhereToSave();
  await expect
    .poll(() =>
      running.evaluate(
        () => (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater !== undefined,
      ),
    )
    .toBe(true);
  await running.evaluate(({ app: electronApp }) => {
    const hooks = (globalThis as { __flintE2E?: QuitHooks }).__flintE2E;
    if (!hooks) return;
    hooks.updater?.emit('update-downloaded', { version: '9.9.9' });
    hooks.quitAnswers = ['quit'];
    // As soon as the question was answered, before the installer starts (0.2 s later).
    const watch = setInterval(() => {
      if ((hooks.quitQuestions ?? []).length === 0) return;
      clearInterval(watch);
      hooks.quit?.();
    }, 5);
    electronApp.once('will-quit', (event) => {
      event.preventDefault();
      setTimeout(() => electronApp.quit(), 3000);
    });
  });
  await main.evaluate(() => void window.flintMain.updatesRestart());
  await exits(20_000);
  const log = await flintLog();
  expect(log.match(/asked before quitting/g)).toHaveLength(1);
  expect(log).toContain('restarting to install 9.9.9');
});

/** Saves that take a while: each of these notes' files is refused for about 1.6 s, one by one. */
const SLOW = Array.from({ length: 16 }, (_, index) => `slow${index + 10}`);
const slowFile = (id: string): string => join(dataDirectory, 'Flint', `${id}.md`);
async function savesHeldUp(): Promise<{ app: ElectronApplication; main: Page }> {
  for (const id of SLOW)
    await writeFile(slowFile(id), `---\nflint: 1\nid: ${id}\nmode: note\n---\nBefore`);
  const running = await launch();
  await expect
    .poll(() =>
      running.app.evaluate(
        () => (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater !== undefined,
      ),
    )
    .toBe(true);
  await running.app.evaluate(() =>
    (globalThis as { __flintE2E?: QuitHooks }).__flintE2E?.updater?.emit('update-downloaded', {
      version: '9.9.9',
    }),
  );
  await expect(running.main.locator('.toast')).toContainText('Update ready');
  for (const id of SLOW) await chmod(slowFile(id), 0o444);
  await running.main.evaluate((ids) => {
    for (const id of ids) void window.flintMain.saveNote(id, 'After', 'Before');
  }, SLOW);
  return running;
}

test('Restart to update while saving is stuck: it says so, says that it didn’t restart, and Try again does (APP-06, D-201)', async () => {
  test.setTimeout(120_000);
  const { main } = await savesHeldUp();
  const toast = main.locator('.toast:not(.unsaved):not(.leaving)');
  await toast.getByRole('button', { name: 'Restart now' }).click();
  await expect(toast).toContainText('Saving first, then Flint restarts', { timeout: 5000 });
  await expect(toast).toContainText('Flint didn’t restart: something is still being saved', {
    timeout: 30_000,
  });
  expect(await flintLog()).not.toContain('restarting to install');
  for (const id of SLOW) await chmod(slowFile(id), 0o666);
  await toast.getByRole('button', { name: 'Try again' }).click();
  await exits(40_000);
  expect(await flintLog()).toContain('restarting to install 9.9.9');
  for (const id of SLOW) expect(await readFile(slowFile(id), 'utf8')).toContain('After');
});

test('Quit while Restart to update waits for a stuck save: Flint quits (D-201)', async () => {
  test.setTimeout(120_000);
  const { app: running, main } = await savesHeldUp();
  const toast = main.locator('.toast:not(.unsaved):not(.leaving)');
  await toast.getByRole('button', { name: 'Restart now' }).click();
  await expect(toast).toContainText('Saving first', { timeout: 5000 });
  trayQuit(running);
  // At most 3 s for the question's sake and 3 s for the last saves; far from the restart's 20 s.
  await exits(15_000);
  expect(await flintLog()).not.toContain('restarting to install');
  // What wasn't written is kept for the next start.
  expect(await readFile(ownCopy(), 'utf8')).toContain('After');
});

test('the Flint folder isn’t moved while a note waits to be saved; then the text goes along (DATA-07, D-201)', async () => {
  await writeFile(tripFile(), `${TRIP}Tickets`);
  const { app: running, main } = await launch();
  await main.locator('.nav', { hasText: 'Trip' }).click();
  await expect(main.locator('.note-editor .cm-content')).toHaveText('Tickets');
  await chmod(tripFile(), 0o444);
  await main.evaluate(() => window.flintMain.saveNote('trip', 'Tickets for Alex', 'Tickets'));
  const elsewhere = join(dataDirectory, 'Elsewhere');
  const move = (): Promise<unknown> =>
    main.evaluate((path) => window.flintMain.changeFolder(path, 'move'), elsewhere);
  expect(await move()).toEqual({
    ok: false,
    problem: '“Trip” isn’t saved yet, so the folder wasn’t moved. Try again in a moment.',
  });
  expect(await readdir(elsewhere).catch(() => [])).toEqual([]);
  await chmod(tripFile(), 0o666);
  expect(await move()).toEqual({ ok: true });
  // D-209: Flint goes on until it restarts; what is saved until then goes along, whoever saves it.
  const note = main.locator('.note-editor .cm-content');
  await note.click();
  await main.keyboard.press('Control+End');
  await main.keyboard.type(', and Sam');
  await main.locator('.nav', { hasText: 'Inbox' }).click();
  await main.locator('.main .composer-input').click();
  await main.keyboard.type('Pack');
  await main.keyboard.press('Enter');
  const old = join(dataDirectory, 'Flint');
  await expect.poll(() => readFile(join(old, 'Inbox.md'), 'utf8')).toContain('Pack');
  await writeFile(join(old, 'By another program.md'), 'hello');
  // Not a Flint folder yet.
  expect(await readdir(elsewhere)).toEqual(['.flint-move']);
  trayQuit(running);
  await exits(15_000);
  const next = await launch();
  await next.main.locator('.nav', { hasText: 'Trip' }).click();
  await expect(next.main.locator('.note-editor .cm-content')).toHaveText(
    'Tickets for Alex, and Sam',
  );
  expect(await readFile(join(elsewhere, 'Trip.md'), 'utf8')).toBe(
    `${TRIP}Tickets for Alex, and Sam`,
  );
  expect(await readFile(join(elsewhere, 'Inbox.md'), 'utf8')).toContain('Pack');
  expect(await readFile(join(elsewhere, 'By another program.md'), 'utf8')).toBe('hello');
  expect(await readdir(elsewhere)).not.toContain('.flint-move');
  // The new folder is the one in use, the old one the backup.
  await next.main.evaluate(() =>
    window.flintMain.saveNote('trip', 'New', 'Tickets for Alex, and Sam'),
  );
  await expect.poll(() => readFile(join(elsewhere, 'Trip.md'), 'utf8')).toBe(`${TRIP}New`);
  expect(await readFile(tripFile(), 'utf8')).toBe(`${TRIP}Tickets for Alex, and Sam`);
  trayQuit(next.app);
  await exits(15_000);
});

test('Flint killed in the middle of moving its folder: the next start uses the old one, says so, and moves it whole when asked again (DATA-07, D-209)', async () => {
  test.setTimeout(120_000);
  await writeFile(tripFile(), `${TRIP}Tickets`);
  const attachments = join(dataDirectory, 'Flint', 'attachments');
  await mkdir(attachments);
  for (let index = 0; index < 1500; index++)
    await writeFile(join(attachments, `${index}.bin`), Buffer.alloc(20_000, index % 251));
  const { app: running, main } = await launch();
  const flint = await running.evaluate(() => process.pid);
  await expect(main.locator('.nav', { hasText: 'Trip' })).toBeVisible();
  const elsewhere = join(dataDirectory, 'New', 'Flint');
  void main
    .evaluate((path) => window.flintMain.changeFolder(path, 'move'), elsewhere)
    .catch(() => undefined);
  const copied = (): Promise<number> =>
    readdir(join(elsewhere, '.flint-move', 'copy', 'attachments')).then(
      (names) => names.length,
      () => 0,
    );
  await expect.poll(copied, { intervals: [20], timeout: 30_000 }).toBeGreaterThan(50);
  // Flint's own process, not only the one that started it: gone in the middle, as in a power cut.
  process.kill(flint, 'SIGKILL');
  await exits(15_000);
  const left = await copied();
  expect(left).toBeLessThan(1500);
  const next = await launchAgain();
  // The copy had stopped where it was.
  expect(left).toBeGreaterThan(50);
  await expect(next.main.locator('.toast')).toContainText(
    'The Flint folder wasn’t moved: Flint was closed during the copy. Flint still uses',
  );
  await next.main.locator('.nav', { hasText: 'Trip' }).click();
  await expect(next.main.locator('.note-editor .cm-content')).toHaveText('Tickets');
  expect(await readdir(join(dataDirectory, 'New')).catch(() => [])).toEqual([]);
  // Asked again, it goes whole.
  expect(
    await next.main.evaluate((path) => window.flintMain.changeFolder(path, 'move'), elsewhere),
  ).toEqual({ ok: true });
  trayQuit(next.app);
  await exits(15_000);
  const last = await launch();
  await expect(last.main.locator('.nav', { hasText: 'Trip' })).toBeVisible();
  expect(await readdir(join(elsewhere, 'attachments'))).toHaveLength(1500);
  expect(await readdir(elsewhere)).not.toContain('.flint-move');
  trayQuit(last.app);
  await exits(15_000);
});

test('after a power cut a file held in the new folder: Flint opens the old one, and the move goes on at the next start (DATA-07, D-209)', async () => {
  await writeFile(tripFile(), `${TRIP}Tickets`);
  const old = join(dataDirectory, 'Flint');
  await mkdir(join(old, 'attachments'));
  await writeFile(join(old, 'attachments', 'shot.bin'), 'shot');
  const { app: running, main } = await launch();
  const elsewhere = join(dataDirectory, 'Elsewhere');
  expect(
    await main.evaluate((path) => window.flintMain.changeFolder(path, 'move'), elsewhere),
  ).toEqual({ ok: true });
  trayQuit(running);
  await exits(15_000);
  // As the power cut left it: the setting names the new folder, one name still waits in the copy.
  const appData = join(dataDirectory, 'appdata');
  const copy = join(elsewhere, '.flint-move', 'copy');
  const names = await readdir(copy);
  for (const name of names)
    if (name !== 'attachments') await rename(join(copy, name), join(elsewhere, name));
  const change = async (file: string, by: object): Promise<void> => {
    const now = JSON.parse(await readFile(join(appData, file), 'utf8').catch(() => '{}')) as object;
    await writeFile(join(appData, file), JSON.stringify({ ...now, ...by }));
  };
  await change('folder-move.json', { phase: 'placing', names });
  await change('settings.json', { flintFolder: elsewhere });
  const held = await open(join(copy, 'attachments', 'shot.bin'));
  try {
    const next = await launch();
    await expect(next.main.locator('.toast')).toContainText(`Flint still uses ${old}`);
    await next.main.locator('.nav', { hasText: 'Inbox' }).click();
    await next.main.locator('.main .composer-input').click();
    await next.main.keyboard.type('Pack');
    await next.main.keyboard.press('Enter');
    await expect.poll(() => readFile(join(old, 'Inbox.md'), 'utf8')).toContain('Pack');
    trayQuit(next.app);
    await exits(15_000);
  } finally {
    await held.close();
  }
  const last = await launch();
  await expect(last.main.locator('.nav', { hasText: 'Trip' })).toBeVisible();
  expect(await readFile(join(elsewhere, 'Inbox.md'), 'utf8')).toContain('Pack');
  expect(await readFile(join(elsewhere, 'attachments', 'shot.bin'), 'utf8')).toBe('shot');
  expect(await readdir(elsewhere)).not.toContain('.flint-move');
  trayQuit(last.app);
  await exits(15_000);
});

test('“Quit without saving” to another folder that then isn’t used: the next Quit asks again (DATA-07, D-201)', async () => {
  const { app: running, main } = await nowhereToSave();
  // The setting can't be written either: the folder isn't changed after all.
  const settings = join(dataDirectory, 'appdata', 'settings.json');
  await rm(settings, { force: true });
  await mkdir(join(settings, 'in the way'), { recursive: true });
  await answer(running, ['stay', 'quit', 'stay']);
  const fresh = (): Promise<unknown> =>
    main.evaluate(
      (path) => window.flintMain.changeFolder(path, 'fresh').catch(() => 'failed'),
      join(dataDirectory, 'Elsewhere'),
    );
  expect(await fresh()).toEqual({
    ok: false,
    problem: 'Something isn’t saved yet, so the folder wasn’t changed.',
  });
  expect(await fresh()).toBe('failed');
  trayQuit(running);
  await expect.poll(async () => (await asked(running)).length, { timeout: 15_000 }).toBe(3);
  expect(await exitsWithin(1500)).toBe(false);
  expect(await flintLog()).not.toMatch(/Z quitting/);
  await answer(running, ['quit']);
  trayQuit(running);
  await exits(15_000);
});

test('a quit that didn’t ask first (app.quit) asks on its way out, and ends (D-201)', async () => {
  const { app: running } = await nowhereToSave();
  await answer(running, ['again', 'copy', 'quit']);
  quit(running);
  await exits(20_000);
  expect((await flintLog()).match(/asked before quitting/g)).toHaveLength(3);
});

/** Windows shuts down or signs out: what it sends to every window (WM_QUERYENDSESSION, then END). */
async function windowsEnds(running: ElectronApplication): Promise<string> {
  const handle = await running.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((each) => each.getTitle() === 'Flint')
      ?.getNativeWindowHandle()
      .readBigUInt64LE()
      .toString(),
  );
  const script = `
    Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);'
    $h = [IntPtr]${handle}; $r = [IntPtr]::Zero
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $asked = [W.U]::SendMessageTimeout($h, 0x11, [IntPtr]::Zero, [IntPtr]::Zero, 2, 5000, [ref]$r)
    Write-Output "asked $asked answer $r"
    $first = $clock.ElapsedMilliseconds
    $null = [W.U]::SendMessageTimeout($h, 0x16, [IntPtr]1, [IntPtr]::Zero, 2, 5000, [ref]$r)
    Write-Output "took $first and $($clock.ElapsedMilliseconds - $first) ms"`;
  return new Promise((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-Command', script], (error, out) =>
      error ? reject(new Error(error.message)) : resolve(out),
    ),
  );
}

test('Windows shutting down is never held up: not by unsaved text, nor by the question left open (D-201)', async () => {
  const { app: running } = await nowhereToSave();
  await answer(running, ['open']);
  trayQuit(running);
  await expect.poll(async () => (await asked(running)).length, { timeout: 15_000 }).toBe(1);
  // Yes, it may end; and Flint does.
  const answered = await windowsEnds(running);
  expect(answered).toMatch(/asked [1-9]\d* answer 1/);
  // At once: Windows waits 5 s before it calls a program hung.
  const [, asking = '', ending = ''] = /took (\d+) and (\d+) ms/.exec(answered) ?? [];
  console.log(`Windows ending: Flint took ${asking} and ${ending} ms`);
  expect(Number(asking || 'NaN')).toBeLessThan(2000);
  expect(Number(ending || 'NaN')).toBeLessThan(2000);
  await exits(5000);
});

test('an error while quitting is logged and Flint still exits, with no error box (D-138)', async () => {
  const { app: running } = await launch();
  // An error nothing catches, thrown from a timer in the middle of the quit.
  void running
    .evaluate(({ app: electronApp }) => {
      electronApp.once('before-quit', () => {
        setTimeout(() => {
          throw new Error('thrown while quitting, on purpose');
        }, 0);
      });
      setTimeout(() => electronApp.quit(), 0);
    })
    .catch(() => undefined);
  await exits(10_000);
  const log = await readFile(join(dataDirectory, 'logs', 'flint.log'), 'utf8');
  expect(log).toContain('main process error');
  expect(log).toContain('thrown while quitting, on purpose');
  expect(log).toContain('quitting');
});
