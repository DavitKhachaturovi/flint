import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/**
 * D-198: the fixes after 1.10.0: nothing typed is lost by clicking somewhere else, the Completed
 * section stays as it was left, wide pictures are never cropped, mini keeps today's passed
 * reminders, and the shared space's card and its people field; and the requests with them: subtasks
 * that fold, Copy ID, a note as a PDF, any note from mini's Note tab. Its own Flint on the suite's fixed
 * clock (D-107), off-screen, never focused.
 */
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 8000 });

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

/** A grey PNG of this size. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const row = Buffer.alloc(width + 1, 120);
  row[0] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const file = (name: string): Promise<string> => readFile(join(flint, `${name}.md`), 'utf8');
const nav = (name: string): ReturnType<Page['locator']> =>
  main.locator('.nav:not(.flip-ghost)', { hasText: name }).first();
const open = async (name: string): Promise<void> => {
  await nav(name).click();
  await expect(main.locator('.content h1, .content .note-title').first()).toContainText(name);
};
const row = (text: string): ReturnType<Page['locator']> =>
  main.locator('.content .row:not(.leaving)', { hasText: text });

test.beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-feedback-'));
  flint = join(dataDirectory, 'Flint');
  await mkdir(join(flint, 'attachments'), { recursive: true });
  await writeFile(join(flint, 'attachments', 'strip.png'), png(1800, 60));
  await writeFile(join(flint, 'attachments', 'wide.png'), png(1800, 500));
  await writeFile(join(flint, 'attachments', 'tall.png'), png(60, 1500));
  await writeFile(
    join(flint, 'Work.md'),
    [
      '---\nflint: 1\nid: work\nmode: tasks\n---',
      '- [ ] Write the report [id:: w1]',
      '- [ ] Plan the sprint [id:: w2]',
      '- [ ] Strip of a log [id:: w3]',
      '  ![](attachments/strip.png)',
      '- [ ] Old thing [id:: w4]',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(flint, 'Errands.md'),
    [
      '---\nflint: 1\nid: errands\nmode: tasks\n---',
      '- [ ] Ring the vet [reminder:: 2026-03-10T08:30] [id:: e1]',
      '- [ ] Fetch the parcel [reminder:: 2026-03-10T18:00] [id:: e2]',
      '- [ ] From last week [reminder:: 2026-03-03T18:00] [id:: e3]',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(flint, 'Plan.md'),
    '---\nflint: 1\nid: plan\nmode: note\n---\nFirst line.\n\n![](attachments/strip.png)\n\n![](attachments/wide.png)\n\n![](attachments/tall.png)\n\nLast line.\n',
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
    window.setBounds({ x: -6000, y: 0, width: 1700, height: 700 });
    window.showInactive();
  });
  await expect(nav('Work')).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dataDirectory, { recursive: true, force: true });
});

test('a first start here: what was due before it doesn’t ring, it waits in Overdue (REM-07, D-198)', async () => {
  const state = join(dataDirectory, 'appdata', 'reminders-state.json');
  await expect
    .poll(() => readFile(state, 'utf8').catch(() => ''), { timeout: 15_000 })
    .toContain('"e3"');
  const toasts = await app.evaluate(
    () => (globalThis as { __flintE2E?: { toasts: string[] } }).__flintE2E?.toasts ?? [],
  );
  expect(toasts).toEqual([]);
});

test('the side panel’s title: a click on another task, another list or the page saves it; Esc discards it (NAV-07, D-198)', async () => {
  await open('Work');
  const field = main.locator('.panel-title-input');
  const type = async (task: string, text: string): Promise<void> => {
    await row(task).click();
    await main.locator('.panel-inner:not([aria-hidden]) .panel-title').first().click();
    await expect(field).toBeFocused();
    await field.fill(text);
  };
  await type('Write the report', 'Write the long report');
  await row('Plan the sprint').click();
  await expect(main.locator('.panel-inner:not([aria-hidden]) .panel-title').first()).toHaveText(
    'Plan the sprint',
  );
  await expect(row('Write the long report')).toBeVisible();
  await expect.poll(() => file('Work')).toContain('- [ ] Write the long report');
  expect(await file('Work')).toContain('- [ ] Plan the sprint');

  await type('Plan the sprint', 'Plan the next sprint');
  await open('Errands');
  await expect.poll(() => file('Work')).toContain('- [ ] Plan the next sprint');
  await open('Work');

  await type('Plan the next sprint', 'Never mind');
  await main.keyboard.press('Escape');
  await expect(main.locator('.panel-inner:not([aria-hidden]) .panel-title').first()).toHaveText(
    'Plan the next sprint',
  );
  expect(await file('Work')).not.toContain('Never mind');

  // A subtask being typed there, too.
  await main.getByRole('button', { name: 'Add subtask' }).click();
  await main.locator('.panel-subtask-input').fill('Book the room');
  await row('Write the long report').click();
  await expect.poll(() => file('Work')).toMatch(/\n[ \t]+- \[ \] Book the room/);
});

test('a row, a new row, a task’s page and a note’s title keep what was typed when a list is clicked (D-198)', async () => {
  const editing = main.locator('.row.editing .title-input');
  await row('Write the long report').dblclick();
  await expect(editing).toBeFocused();
  await main.keyboard.press('End');
  await main.keyboard.type(' today');
  await open('Errands');
  await expect.poll(() => file('Work')).toContain('- [ ] Write the long report today');

  await open('Work');
  await row('Write the long report today').dblclick();
  await expect(editing).toBeFocused();
  await main.keyboard.press('Enter');
  await expect(main.locator('.row.editing[data-key="new-row"]')).toHaveCount(1);
  await main.keyboard.type('Send it to Alex');
  await open('Errands');
  await expect.poll(() => file('Work')).toContain('- [ ] Send it to Alex');

  await open('Work');
  await row('Send it to Alex').click();
  await main.keyboard.press('Shift+Enter');
  await main.locator('.page-title').click();
  await main.locator('.page-title-input').fill('Send it to Sam');
  await nav('Errands').click();
  await expect.poll(() => file('Work')).toContain('- [ ] Send it to Sam');

  await open('Plan');
  await main.locator('.note-title').click();
  await main.locator('.note-title-input').fill('Roadmap');
  await nav('Errands').click();
  await expect(nav('Roadmap')).toBeVisible();
});

test('subtasks fold away and back with their button, remembered; a selected one shows (TASK-04, D-198)', async () => {
  await open('Work');
  const parent = row('Plan the next sprint');
  const button = parent.locator('.subtasks-toggle');
  await expect(row('Write the long report').locator('.subtasks-toggle')).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await row('Book the room').click();
  await button.click();
  await expect(main.locator('.row.leaving.remove.subtask')).toHaveCount(1);
  await expect(main.locator('.row.subtask')).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toHaveText('0/1');
  // The selection went to the task; ↓ goes past the folded subtask.
  await expect(parent).toHaveClass(/(^| )sel( |$)/);
  await main.reload();
  await open('Work');
  await expect(main.locator('.row.subtask')).toHaveCount(0);
  // Add subtask, from the menu, opens them.
  await parent.click({ button: 'right' });
  await main.locator('.fl-menu .fl-menu-item', { hasText: 'Add' }).first().hover();
  await main.locator('.fl-menu .fl-menu-item', { hasText: 'Subtask' }).last().click();
  await expect(row('Book the room')).toBeVisible();
  await expect(main.locator('.row.editing.subtask')).toHaveCount(1);
  await main.keyboard.press('Escape');
  // The menu folds and opens them too (and so does Ctrl+K, which has the menu's entries).
  await parent.click({ button: 'right' });
  await main.locator('.fl-menu .fl-menu-item', { hasText: 'Hide subtasks' }).click();
  await expect(row('Book the room')).toHaveCount(0);
  await button.click();
  await expect(row('Book the room')).toBeVisible();
});

test('Copy ID in the menus of a task, a list and a note (AGENT-01, D-198)', async () => {
  const copied = (): Promise<string[]> =>
    app.evaluate(
      () => (globalThis as { __flintE2E?: { copied?: string[] } }).__flintE2E?.copied ?? [],
    );
  const copy = async (what: ReturnType<Page['locator']>): Promise<void> => {
    await what.click({ button: 'right' });
    await main.locator('.fl-menu .fl-menu-item', { hasText: 'Copy ID' }).click();
  };
  await copy(row('Plan the next sprint'));
  await expect(main.locator('.toast', { hasText: 'Copied ID w2' })).toBeVisible();
  await copy(nav('Errands'));
  await copy(nav('Roadmap'));
  await expect.poll(copied).toEqual(['w2', 'errands', 'plan']);
});

test('a note as a PDF: from its menu, with its pictures (DATA-05, D-198)', async () => {
  const target = join(dataDirectory, 'Roadmap.pdf');
  await app.evaluate((_electron, path) => {
    const hooks = (globalThis as { __flintE2E?: { savePdfTo?: string } }).__flintE2E;
    if (hooks) hooks.savePdfTo = path;
  }, target);
  await nav('Roadmap').click({ button: 'right' });
  await main.locator('.fl-menu .fl-menu-item', { hasText: 'Export as PDF…' }).click();
  await expect(main.locator('.toast', { hasText: 'Saved Roadmap.pdf' })).toBeVisible();
  const pdf = await readFile(target);
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  // Its three pictures are in it.
  expect(pdf.toString('latin1').match(/\/Subtype ?\/Image/g)?.length).toBe(3);
  expect((await stat(target)).size).toBeGreaterThan(5000);
  if (process.env.FLINT_KEEP_PDF) await writeFile(process.env.FLINT_KEEP_PDF, pdf);
});

test('Completed stays folded, or open, after a restart (TASK-06, D-198)', async () => {
  await open('Work');
  await row('Old thing').locator('.check').click();
  const head = main.locator('.completed-head');
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await head.click();
  await main.reload();
  await open('Work');
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await head.click();
  await main.reload();
  await open('Work');
  await expect(head).toHaveAttribute('aria-expanded', 'true');
});

/** How each picture's box compares with the picture: the same shape, inside its column. */
const shapes = (within: string): Promise<{ off: number; over: number }[]> =>
  main.evaluate((selector) => {
    const column = document.querySelector(selector)?.getBoundingClientRect();
    // Not CodeMirror's own spacers beside a widget, which are pictures too.
    const pictures = `${selector} :is(.cm-fl-image, .body-view) img`;
    return [...document.querySelectorAll<HTMLImageElement>(pictures)].map((image) => {
      const box = image.getBoundingClientRect();
      const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
      return {
        // How far the box is from the scaled picture (px): cropped or stretched when it isn't 0.
        off: Math.round(
          Math.max(
            box.width - image.naturalWidth * scale,
            box.height - image.naturalHeight * scale,
          ),
        ),
        over: Math.round(Math.max(0, box.right - (column?.right ?? 0))),
      };
    });
  }, within);

test('wide and tall pictures get smaller to fit, never cut: in a note and in a task (MEDIA-01, D-198)', async () => {
  await open('Roadmap');
  await expect(main.locator('.note-editor img.fl-wide')).toHaveCount(2);
  await expect(main.locator('.note-editor img.fl-tall')).toHaveCount(2);
  await expect
    .poll(() => shapes('.note-editor'))
    .toEqual([
      { off: 0, over: 0 },
      { off: 0, over: 0 },
      { off: 0, over: 0 },
    ]);
  await open('Work');
  await row('Strip of a log').click();
  await expect.poll(() => shapes('.context-panel')).toContainEqual({ off: 0, over: 0 });
  expect((await shapes('.context-panel')).every((each) => each.off === 0)).toBe(true);
});

test('a link pattern left half-typed is there again; Cancel lets it go (NOTE-07, D-198)', async () => {
  const settings = main.locator('.sidebar-foot .nav', { hasText: 'Settings' });
  await settings.click();
  const add = main.getByRole('button', { name: /^Add( a)? (link )?pattern/ });
  await add.click();
  const field = main.getByLabel('Example link', { exact: true });
  await field.last().fill('https://tracker.example/T-12');
  await open('Work');
  await settings.click();
  await expect(field.last()).toHaveValue('https://tracker.example/T-12');
  await main.locator('.link-editor').getByRole('button', { name: 'Cancel' }).click();
  await expect(main.locator('.link-editor')).toHaveCount(0);
  await open('Work');
  await settings.click();
  await expect(add).toBeVisible();
  await expect(main.locator('.link-editor')).toHaveCount(0);
});

test('mini’s Today keeps a reminder of today whose time has passed (MINI-01, D-198)', async () => {
  await app.evaluate(() =>
    (globalThis as { __flintE2E?: { showMini?: () => void } }).__flintE2E?.showMini?.(),
  );
  await expect.poll(() => app.windows().some((page) => page.url().includes('mini'))).toBe(true);
  const mini = app.windows().find((page) => page.url().includes('mini')) as Page;
  const rows = mini.locator('.mini-rows .row:not(.leaving)');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Ring the vet');
  await expect(rows.nth(0).locator('.reminder')).toHaveClass(/overdue/);
  await expect(rows.nth(1)).toContainText('Fetch the parcel');
  await rows.nth(0).locator('.check').click();
  await expect(rows).toHaveCount(1);
  await expect.poll(() => file('Errands')).toContain('- [x] Ring the vet');

  // Its Note tab opens any note, as its list tab opens any list (MINI-01, MINI-03).
  const tab = mini.locator('.mini-tab-note');
  await tab.click();
  await expect(mini.locator('.fl-picker')).toHaveCount(0);
  await tab.click();
  await mini.locator('.fl-picker .fl-picker-row', { hasText: 'Roadmap' }).click();
  await expect(mini.locator('.quick-title-input')).toHaveValue('Roadmap');
  await expect(mini.locator('.cm-content')).toContainText('Last line.');
  await mini.locator('.trash-tab', { hasText: 'Today' }).click();
  await tab.locator('.mini-tab-pick').click();
  await expect(mini.locator('.fl-picker')).toBeVisible();
  await mini.keyboard.press('Escape');
  await app.evaluate(() =>
    (globalThis as { __flintE2E?: { hideMini?: () => void } }).__flintE2E?.hideMini?.(),
  );
});

test('the capture popup’s Note mode: Ctrl+J, plain text, the latest quick note or the one picked (CAP-12, D-198)', async () => {
  const popup = app.windows().find((page) => page.url().includes('capture-popup')) as Page;
  const box = popup.locator('#capture');
  const target = popup.locator('.target');
  // The page alone (no window shows): what main sends when it opens.
  const shown = (extra: object = {}): Promise<void> =>
    app.evaluate(({ BrowserWindow }, more) => {
      BrowserWindow.getAllWindows()
        .find((window) => window.getTitle() === 'Flint capture')
        ?.webContents.send('popup:shown', {
          hotkeyAt: Date.now(),
          draft: { title: '', blocks: [] },
          previousDraft: false,
          attachments: [],
          notice: null,
          lists: [{ id: 'work', name: 'Work', mode: 'tasks' }],
          notes: ['Roadmap', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((label, index) => ({
            id: index === 0 ? 'plan' : `none${index}`,
            label,
            quick: false,
            made: 100 - index,
          })),
          latestNote: null,
          linkPatterns: [],
          builtInLinksOff: [],
          ...more,
        });
    }, extra);
  // It appears once: Chromium's own fade on showing a window (over Flint's) is off. Filmed frame by
  // frame when it was found; a test can only see that it stays off.
  expect(
    await app.evaluate(({ app: flintApp }) =>
      flintApp.commandLine.hasSwitch('wm-window-animations-disabled'),
    ),
  ).toBe(true);
  await shown();
  await expect(popup.getByRole('button', { name: 'Attach' })).toHaveCount(0);
  await box.fill('ask Sam !h ##Work');
  await expect(popup.locator('.chip')).toHaveText(['High', 'Work']);
  await expect(target).toBeDisabled();
  await box.press('Control+j');
  await expect(popup.locator('.note-mode')).toHaveAttribute('aria-pressed', 'true');
  await expect(popup.locator('.chip')).toHaveCount(0);
  await expect(target).toHaveText('New quick note');
  await expect(popup.locator('.tool[data-picker="list"]')).toBeDisabled();
  await box.press('Enter');
  const quick = async (): Promise<string> => {
    const name = (await readdir(flint)).find((each) => each.startsWith('Quick note'));
    return name ? readFile(join(flint, name), 'utf8') : '';
  };
  await expect.poll(quick).toMatch(/quick: true\n---\nask Sam !h ##Work$/);
  // The next capture is a task again.
  await expect(box).toHaveValue('');
  await expect(popup.locator('.note-mode')).toHaveAttribute('aria-pressed', 'false');
  // Another note, from its name.
  await popup.locator('.note-mode').click();
  await box.fill('one more thing');
  await target.click();
  // D-200: the picker is whole: the window grows as far as it needs, also when it was taller than
  // its page.
  const picker = popup.locator('.fl-picker');
  await expect(picker).toBeVisible();
  await expect
    .poll(() => picker.evaluate((each) => window.innerHeight - each.getBoundingClientRect().bottom))
    .toBeGreaterThanOrEqual(8);
  await popup.locator('.fl-picker .fl-picker-row', { hasText: 'Roadmap' }).click();
  await expect(target).toHaveText('Roadmap');
  await expect(box).toBeFocused();
  await box.press('Enter');
  await expect.poll(() => file('Roadmap')).toMatch(/Last line\.\n\none more thing$/);

  // Switched to Note mode, nothing typed, closed: the next one is a task again.
  await shown();
  await box.press('Control+j');
  await box.press('Escape');
  await shown();
  await expect(popup.locator('.note-mode')).toHaveAttribute('aria-pressed', 'false');

  // Into the note being typed in at that moment: the capture and the typing both stay, and the
  // editor shows both.
  await open('Roadmap');
  const editor = main.locator('.note-editor .cm-content');
  await editor.getByText('First line.').click();
  await main.keyboard.press('End');
  await main.keyboard.type(' Before.');
  await box.press('Control+j');
  await box.fill('from the popup');
  await target.click();
  await popup.locator('.fl-picker .fl-picker-row', { hasText: 'Roadmap' }).click();
  await box.press('Enter');
  await main.keyboard.type(' During. After.');
  await expect
    .poll(() => file('Roadmap'))
    .toMatch(/First line\. Before\. During\. After\.[^]*one more thing\n\nfrom the popup$/);
  await expect(editor).toContainText('from the popup');
  await main.keyboard.type(' Later.');
  await expect.poll(() => file('Roadmap')).toMatch(/After\. Later\.[^]*\n\nfrom the popup$/);
  expect((await file('Roadmap')).match(/from the popup/g)).toHaveLength(1);
});

test('a shared space: Add beside the address, a click outside keeps what was typed, long names stay in the card, which stays in the window (SPACE-05, SPACE-08, D-198)', async () => {
  const people = ['alexandra.papadopoulos-konstantinou', 'bo', 'chris', 'dana', 'eli', 'fay'].map(
    (name) => `${name}@a-rather-long-company-name.example`,
  );
  await app.evaluate((_electron, addresses) => {
    type Cloud = { person(address: string, name: string): void };
    const cloud = (globalThis as { __flintE2E?: { spaceCloud?: Cloud } }).__flintE2E?.spaceCloud;
    cloud?.person('you@gmail.com', 'You');
    for (const address of addresses) cloud?.person(address, address.split('@')[0] ?? '');
  }, people);
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const accounts = main.locator('#settings-sync');
  await accounts.scrollIntoViewIfNeeded();
  await accounts.locator('button', { hasText: 'Add Google…' }).click();
  await expect(accounts.locator('.sync-account-row', { hasText: 'you@gmail.com' })).toBeVisible();

  await main.keyboard.press('Control+Shift+S');
  await main.locator('.space-menu .space-menu-item', { hasText: 'New space' }).click();
  await main.locator('#space-name').fill('Trip crew');
  await main.locator('.space-kinds .sync-option', { hasText: 'With people' }).click();
  // The dialog scrolls in this window: its scroll bar stays clear of the rounded corners.
  const dialog = main.locator('.space-new');
  expect(await dialog.evaluate((each) => each.scrollHeight > each.clientHeight)).toBe(true);
  expect(
    await dialog.evaluate((each) => [
      getComputedStyle(each, '::-webkit-scrollbar-track').marginTop,
      getComputedStyle(each).borderTopRightRadius,
    ]),
  ).toEqual(['22px', '22px']);

  const field = main.locator('#space-people');
  const add = main.locator('.space-chips-add');
  await expect(add).not.toHaveClass(/ on/);
  await field.fill('not an address');
  await expect(add).toHaveClass(/ on/);
  await expect(add).toBeDisabled();
  for (const [index, address] of people.entries()) {
    await field.fill(address);
    await add.click();
    await expect(main.locator('.space-chip')).toHaveCount(index + 1);
    await expect(field).toBeFocused();
  }
  await expect(add).not.toHaveClass(/ on/);

  // A press beside it doesn't throw it away.
  await main.mouse.click(5, 300);
  await expect(dialog).toBeVisible();
  // Nor the people alone, already added, with no other field filled in.
  await main.locator('#space-name').fill('');
  await main.mouse.click(5, 300);
  await expect(dialog).toBeVisible();
  await expect(main.locator('.space-chip')).toHaveCount(people.length);
  await main.locator('#space-name').fill('Trip crew');
  await expect(main.locator('#space-name')).toHaveValue('Trip crew');
  await main.locator('.space-new .primary-button', { hasText: 'Create and invite' }).click();
  await main.locator('.space-sheet').waitFor();
  await main.keyboard.press('Escape');
  await expect(main.locator('.space-sheet')).toHaveCount(0);

  await app.evaluate(async () => {
    await (
      globalThis as { __flintE2E?: { spacesNow?: () => Promise<void> } }
    ).__flintE2E?.spacesNow?.();
  });
  // The people line is one line.
  const line = main.locator('.space-people');
  await expect(line).toBeVisible();
  expect((await line.boundingBox())?.height ?? 99).toBeLessThan(32);
  // Its card, opened with little room below: whole, inside the window, every row inside it.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.getTitle() === 'Flint');
    window?.setBounds({ x: -6000, y: 0, width: 1700, height: 560 });
  });
  await line.click();
  const card = main.locator('.space-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.space-member')).toHaveCount(people.length + 1);
  const fits = (): Promise<boolean> =>
    card.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const inside = [...element.querySelectorAll('.space-member > *, .space-card-foot > *')].every(
        (each) => each.getBoundingClientRect().right <= box.right - 8,
      );
      const foot = element.querySelector('.space-card-foot')?.getBoundingClientRect();
      return inside && box.top >= 0 && (foot?.bottom ?? 9999) <= window.innerHeight - 12;
    });
  await expect.poll(fits).toBe(true);
  // A short name is whole; a long one and the addresses give way.
  const cut = (name: string): Promise<boolean> =>
    card
      .locator('.space-member-name', { hasText: name })
      .evaluate((each) => each.scrollWidth > each.clientWidth);
  expect(await cut('eli')).toBe(false);
  expect(await cut('alexandra')).toBe(true);
  await main.keyboard.press('Escape');
});
