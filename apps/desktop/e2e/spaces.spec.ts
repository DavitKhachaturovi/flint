import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { typeInPalette } from './palette.js';

/**
 * SPACE-01 to SPACE-05 (D-189, D-190; mockup 18 concept 1): spaces on this PC. With only Personal
 * the sidebar is as it always was ("Lists"); New space makes `Spaces/<name>/` and the space line
 * with its switcher appears; a list made there lives in the space's folder; Ctrl+Shift+S and 1–9
 * switch; Today's chip of a space's list carries its letter, whose click switches the sidebar.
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

test.beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'flint-e2e-spaces-'));
  flint = join(dataDirectory, 'Flint');
  await mkdir(join(flint, '.flint'), { recursive: true });
  await writeFile(join(flint, 'Inbox.md'), '---\nflint: 1\nid: inbox\nmode: tasks\n---\n');
  await writeFile(
    join(flint, 'Errands.md'),
    '---\nflint: 1\nid: errands\nmode: tasks\n---\n- [ ] Post the letter [id:: er01]\n',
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
    window.setBounds({ x: -6000, y: 0, width: 1300, height: 760 });
    window.showInactive();
  });
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Errands' }),
  ).toBeVisible();
});

test.afterAll(async () => {
  await app?.close();
  await rm(dataDirectory, { recursive: true, force: true });
});

const switcherName = () => main.locator('.space-btn .space-name');

test('only Personal: the switcher shows anyway, so spaces are found (SPACE-01, D-190 Q21)', async () => {
  await expect(main.locator('.space-line')).toBeVisible();
  await expect(switcherName()).toHaveText('Personal');
  await expect(main.locator('.lists-label')).toHaveCount(0);
  await expect(main.locator('.space-head .add-list')).toBeVisible();
});

test('New space from Ctrl+Shift+S: its folder, the line and the switcher appear (SPACE-03, SPACE-05)', async () => {
  // Ctrl+Shift+letter: the letter in capitals (Playwright sends Shift with it).
  await main.keyboard.press('Control+Shift+S');
  const menu = main.locator('.space-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.sm-row')).toHaveCount(1);
  await menu.locator('.space-menu-item', { hasText: 'New space' }).click();
  const field = main.locator('#space-name');
  await expect(field).toBeFocused();
  await field.fill('Home');
  await field.press('Enter');
  await expect(main.locator('.space-line')).toBeVisible();
  await expect(switcherName()).toHaveText('Home');
  await expect(main.locator('.empty-space')).toBeVisible();
  const json = JSON.parse(
    await readFile(join(flint, 'Spaces', 'Home', '.flint', 'space.json'), 'utf8'),
  ) as { name: string; id: string };
  expect(json.name).toBe('Home');
  expect(json.id).toMatch(/^s-[a-z0-9]+$/);
  // Personal's lists are not under the line now.
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Errands' }),
  ).toHaveCount(0);
});

test('a list made in a space lives in its folder (SPACE-02)', async () => {
  await main.locator('.space-head .add-list').click();
  await main.locator('.fl-menu').getByText('New task list').click();
  const name = main.getByPlaceholder('List name');
  await expect(name).toBeFocused();
  await name.fill('Groceries');
  await name.press('Enter');
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Groceries' }),
  ).toBeVisible();
  await expect
    .poll(() => readFile(join(flint, 'Spaces', 'Home', 'Groceries.md'), 'utf8').catch(() => ''))
    .toContain('mode: tasks');
});

test('1–9 in the space menu switch the sidebar; Today and Inbox stay above the line (SPACE-03)', async () => {
  await main.keyboard.press('Control+Shift+S');
  await expect(main.locator('.space-menu .sm-row')).toHaveCount(2);
  await main.keyboard.press('1');
  await expect(main.locator('.space-menu')).toHaveCount(0);
  await expect(switcherName()).toHaveText('Personal');
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Errands' }),
  ).toBeVisible();
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Groceries' }),
  ).toHaveCount(0);
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Today' }),
  ).toBeVisible();
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Inbox' }),
  ).toBeVisible();
});

test('Today’s chip of a space’s list carries its letter; its click switches the sidebar (SPACE-03)', async () => {
  const groceries = join(flint, 'Spaces', 'Home', 'Groceries.md');
  const text = await readFile(groceries, 'utf8');
  await writeFile(groceries, `${text.trimEnd()}\n- [ ] Eggs [pinned:: true] [id:: eg01]\n`);
  await main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Today' }).click();
  const chip = main.locator('.chip.home-list', { hasText: 'Groceries' });
  await expect(chip).toBeVisible();
  const letter = chip.locator('.mm');
  await expect(letter).toHaveText('H');
  await letter.click();
  await expect(switcherName()).toHaveText('Home');
  // The page stays on Today: its chip is still there, the list didn't open.
  await expect(chip).toBeVisible();
  await expect(
    main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Groceries' }),
  ).toBeVisible();
});

test('a list of another space opened from Today switches the line to its space (SPACE-02)', async () => {
  await main.keyboard.press('Control+Shift+S');
  await main.keyboard.press('1');
  await expect(switcherName()).toHaveText('Personal');
  await main.locator('.space-body .nav, .sidebar > .nav', { hasText: 'Today' }).click();
  await main
    .locator('.chip.home-list', { hasText: 'Groceries' })
    .click({ position: { x: 40, y: 6 } });
  await expect(switcherName()).toHaveText('Home');
});

test('Move to space: the open list goes into another space, the line follows; Undo takes both back (SPACE-07, D-190 Q21)', async () => {
  await main.keyboard.press('Control+Shift+S');
  await main.keyboard.press('1');
  await expect(switcherName()).toHaveText('Personal');
  const errands = main.locator('.space-body .nav', { hasText: 'Errands' });
  await errands.click();
  await errands.click({ button: 'right' });
  await main.locator('.fl-menu').getByText('Move to space', { exact: true }).hover();
  // 09 §8: a copy of the row flies to the switcher's tile (recorded as it starts).
  await main.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __flights: string[] }).__flights = seen;
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      if (this.classList.contains('space-flight')) seen.push(this.textContent ?? '');
      return animate.apply(this, args);
    };
  });
  await main.locator('.fl-submenu').getByText('Home').click();
  await expect
    .poll(() => main.evaluate(() => (window as unknown as { __flights: string[] }).__flights))
    .toEqual([expect.stringContaining('Errands')]);
  // The flight's copy goes once it lands.
  await expect(main.locator('.space-flight')).toHaveCount(0);
  // The open list takes the line along to its new space.
  await expect(switcherName()).toHaveText('Home');
  await expect(errands).toBeVisible();
  await expect
    .poll(() => readFile(join(flint, 'Spaces', 'Home', 'Errands.md'), 'utf8').catch(() => ''))
    .toContain('Post the letter');
  // Undo (Ctrl+Z) moves it back into Personal, and the line follows it back.
  await main.keyboard.press('Control+Z');
  await expect(switcherName()).toHaveText('Personal');
  await expect(errands).toBeVisible();
  await expect
    .poll(() => readFile(join(flint, 'Errands.md'), 'utf8').catch(() => ''))
    .toContain('Post the letter');
});

test('`##` in the composer: a space’s list carries its letter, the highlighted row names the space, and the task lands there (SPACE-04)', async () => {
  // Personal has a Groceries too: by name alone, Personal's would win.
  await writeFile(join(flint, 'Groceries.md'), '---\nflint: 1\nid: gro9\nmode: tasks\n---\n');
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  const input = main.locator('.composer-input');
  await input.click();
  await input.pressSequentially('Butter ##Groc');
  const rows = main.locator('.composer-suggestion', { hasText: 'Groceries' });
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('.mm')).toHaveCount(1);
  await expect(rows.locator('.mm')).toHaveText('H');
  const all = main.locator('.composer-suggestion');
  const at = await all.evaluateAll((items) => items.findIndex((item) => item.querySelector('.mm')));
  for (let step = 0; step <= at; step++) await input.press('ArrowDown');
  const highlighted = main.locator('.composer-suggestion[aria-selected="true"]');
  await expect(highlighted.locator('.mm')).toHaveCount(1);
  await expect(highlighted.locator('.space-name-hint')).toHaveText('Home');
  await input.press('Enter');
  await expect(main.locator('.composer-suggestions')).toHaveCount(0);
  await input.press('Enter');
  await expect
    .poll(() => readFile(join(flint, 'Spaces', 'Home', 'Groceries.md'), 'utf8'))
    .toContain('Butter');
  expect(await readFile(join(flint, 'Groceries.md'), 'utf8')).not.toContain('Butter');
});

test('the letter on a Timeline event and on search results; the event’s letter switches without opening (SPACE-03)', async () => {
  const groceries = join(flint, 'Spaces', 'Home', 'Groceries.md');
  const text = await readFile(groceries, 'utf8');
  await writeFile(
    groceries,
    `${text.trimEnd()}\n- [ ] Pick up the parcel [reminder:: 2026-03-10T15:00] [id:: pp01]\n`,
  );
  await main.keyboard.press('Control+Shift+S');
  await main.keyboard.press('1');
  await expect(switcherName()).toHaveText('Personal');
  await main.locator('.sidebar > .nav', { hasText: 'Today' }).click();
  const event = main.locator('.timeline-event', { hasText: 'Pick up the parcel' });
  await expect(event.locator('.mm')).toHaveText('H');
  await expect(event.locator('.timeline-time')).toContainText('15:00');
  await event.locator('.mm').click();
  await expect(switcherName()).toHaveText('Home');
  // Still Today: the letter switched the sidebar, the task didn't open.
  await expect(event).toBeVisible();

  const palette = main.locator('.palette[aria-label="Search or run a command"]');
  await typeInPalette(main, 'parcel');
  const hit = palette.locator('.palette-item', { hasText: 'Pick up the parcel' });
  await expect(hit.locator('.mm')).toHaveText('H');
  // Personal's lists carry none.
  await palette.locator('.palette-field').fill('errands');
  await expect(palette.locator('.palette-item', { hasText: 'Errands' }).first()).toBeVisible();
  await expect(palette.locator('.palette-item', { hasText: 'Errands' }).locator('.mm')).toHaveCount(
    0,
  );
  await main.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
});

test('the letter’s and the chip’s tooltips: one short line each (D-190 Q21)', async () => {
  await main.locator('.sidebar > .nav', { hasText: 'Today' }).click();
  const chip = main.locator('.chip.home-list', { hasText: 'Groceries' });
  await chip.locator('.mm').hover();
  await expect(main.locator('.space-tip')).toHaveText('Switch to Home');
  await chip.hover({ position: { x: 60, y: 6 } });
  await expect(main.locator('.space-tip')).toHaveText('Open Groceries');
});

/** The test hooks this spec reads (FLINT_E2E): the fake provider and what was opened or copied. */
interface SpaceHooks {
  opened: string[];
  copied?: string[];
  spacesNow?: () => Promise<void>;
  spaceCloud?: {
    person(address: string, name: string): void;
    offline: boolean;
    readonly full: Set<string>;
  };
  microsoftSignIns?: string[];
  ownSpace?: (address: string, name: string, lists: Record<string, string>) => Promise<void>;
  seedSpace?: (
    owner: string,
    name: string,
    lists: Record<string, string>,
    microsoft?: string,
  ) => Promise<string>;
  endSpace?: (name: string) => Promise<void>;
  unshareList?: (name: string, listName: string) => Promise<void>;
  editList?: (name: string, listName: string, text: string) => Promise<void>;
}
const opened = (): Promise<string[]> =>
  app.evaluate(() => (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.opened);
const copied = (): Promise<string[]> =>
  app.evaluate(() => (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.copied ?? []);
const spacesNow = (): Promise<void> =>
  app.evaluate(async () => {
    await (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.spacesNow?.();
  });

test('S3a: an account added in Settings → Sync & accounts; New space With people shares it and offers the share sheet (SPACE-05, SPACE-10, D-190 Q18, Q19)', async () => {
  await app.evaluate(() => {
    const cloud = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.spaceCloud;
    cloud?.person('you@gmail.com', 'You');
    cloud?.person('sam@example.com', 'Sam');
  });
  // Settings → Sync & accounts: Add Google… (the test sign-in answers at once).
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const accounts = main.locator('#settings-sync');
  await accounts.scrollIntoViewIfNeeded();
  await accounts.locator('button', { hasText: 'Add Google…' }).click();
  await expect(accounts.locator('.sync-account-row', { hasText: 'you@gmail.com' })).toBeVisible();

  // New space… With people: where it lives (the account), people, then Create and invite.
  await typeInPalette(main, 'New space');
  await main.locator('.palette-item', { hasText: 'New space…' }).first().click();
  await main.locator('#space-name').fill('Trip crew');
  await main.locator('.space-kinds .sync-option', { hasText: 'With people' }).click();
  await expect(main.locator('.sync-option.on', { hasText: 'Google Drive' })).toContainText(
    'you@gmail.com',
  );
  const people = main.locator('#space-people');
  await people.fill('sam@example.com');
  await people.press('Enter');
  await expect(main.locator('.space-chip', { hasText: 'sam@example.com' })).toBeVisible();
  await main.locator('.space-new .primary-button', { hasText: 'Create and invite' }).click();

  // The share sheet: Gmail opens the ready e-mail (recorded in test runs, never opened).
  const sheet = main.locator('.space-sheet');
  await expect(sheet.locator('.space-dialog-title')).toHaveText(
    'Trip crew is shared with sam@example.com',
  );
  await expect(sheet.locator('.space-message')).toContainText('https://flintnotes.app/join#');
  // D-190 Q26: once shared, agents only read it unless Space settings allows changes.
  await expect(
    sheet.locator('.space-fact', { hasText: 'Agents can now only read Trip crew' }),
  ).toBeVisible();
  await sheet.locator('.space-way', { hasText: 'Gmail' }).click();
  await expect(main.locator('.toast', { hasText: 'Opened in Gmail' })).toBeVisible();
  expect((await opened()).some((url) => url.startsWith('https://mail.google.com/'))).toBe(true);
  await expect(switcherName()).toHaveText('Trip crew');
});

test('S3a: once synced, the people line says who is in it; its card shows the sync and the people; Invite copies the link (SPACE-02, SPACE-08)', async () => {
  await spacesNow();
  const line = main.locator('.space-people');
  await expect(line).toHaveText('SWith Sam');
  await line.click();
  const card = main.locator('.space-card');
  await expect(card.locator('.space-card-state')).toHaveText('Synced');
  await expect(card.locator('.space-member', { hasText: 'Sam' })).toContainText('sam@example.com');
  await card.locator('button', { hasText: 'Invite people…' }).click();
  await expect(card).toHaveCount(0);
  const field = main.locator('#invite-people');
  await field.fill('nino@example.com');
  await field.press('Enter');
  await main.locator('.space-dialog .primary-button', { hasText: 'Send invite' }).click();
  const sheet = main.locator('.space-sheet');
  await sheet.locator('.space-way', { hasText: 'Copy invite link' }).click();
  await expect(main.locator('.toast', { hasText: 'Invite link copied' })).toBeVisible();
  expect((await copied()).at(-1)).toContain('Click to join:');
  // Settings → Spaces says who it's with and where it lives.
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  await expect(
    main
      .locator('#settings-spaces .settings-row', { hasText: 'Trip crew' })
      .locator('.settings-note'),
  ).toContainText('Google Drive, in your Drive');
  // Settings → Sync & accounts names the spaces the account syncs.
  await expect(
    main.locator('#settings-sync .sync-account-row', { hasText: 'you@gmail.com' }),
  ).toContainText('Syncs the space Trip crew.');
});

test('S3a: an On this PC space synced to your devices from Ctrl+K; its own cloud in the switcher (D-190 Q14, SPACE-02)', async () => {
  await typeInPalette(main, 'Switch to “Home”');
  await main.locator('.palette-item', { hasText: 'Switch to “Home”' }).first().click();
  await expect(switcherName()).toHaveText('Home');
  await expect(main.locator('.space-cloud')).toHaveCount(0);
  await typeInPalette(main, 'to your devices');
  await main.locator('.palette-item', { hasText: 'Sync “Home” to your devices…' }).click();
  const dialog = main.locator('.space-dialog', { hasText: 'Sync Home to your devices' });
  await expect(dialog.locator('.sync-option.on')).toContainText('you@gmail.com');
  await dialog.locator('.primary-button', { hasText: 'Sync' }).click();
  await expect(main.locator('.toast', { hasText: 'Home syncs to your devices' })).toBeVisible();
  await spacesNow();
  await expect(main.locator('.space-cloud')).toHaveAttribute('aria-label', 'Home: Synced');
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  await expect(
    main.locator('#settings-spaces .settings-row', { hasText: 'Home' }).locator('.settings-note'),
  ).toContainText('Your devices · Google Drive');
});

test('S3b: Join with an invite link from Ctrl+K: a bad link is refused; Sam’s space is joined, synced down, the sidebar on it (SPACE-06)', async () => {
  const link = await app.evaluate(async () => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    return (
      (await hooks.seedSpace?.('sam@example.com', 'Book club', {
        Reading: '---\nflint: 1\nid: rea1\nmode: tasks\n---\n- [ ] Finish chapter 3 [id:: ch03]\n',
      })) ?? ''
    );
  });
  expect(link).toMatch(/^https:\/\/flintnotes\.app\/join#/);
  await typeInPalette(main, 'Join with');
  await main.locator('.palette-item', { hasText: 'Join with an invite link…' }).click();
  const field = main.locator('.space-link');
  await expect(field).toBeFocused();
  await field.fill('https://example.com/not-a-link');
  await field.press('Enter');
  await expect(main.locator('.space-problem')).toHaveText('That isn’t a Flint invite link');
  await field.fill(link);
  await field.press('Enter');
  const joined = main.locator('.toast', { hasText: 'Joined Book club' });
  await expect(joined).toContainText('with Sam');
  // S3c: the Joined toast offers Leave.
  await expect(joined.locator('button', { hasText: 'Leave' })).toBeVisible();
  await expect(switcherName()).toHaveText('Book club');
  await expect(main.locator('.space-body .nav', { hasText: 'Reading' })).toBeVisible();
});

test('S3c: Sam ends Book club: it stays here, not syncing, with the notice; kept as a space of your own, then its lists to Personal (SPACE-08, D-190 Q14, D-228)', async () => {
  await app.evaluate(async () => {
    await (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.endSpace?.('Book club');
  });
  await spacesNow();
  await expect(main.locator('.space-people')).toHaveText('No longer shared with you');
  await expect(main.locator('.space-cloud')).toHaveAttribute(
    'aria-label',
    'Book club: not syncing',
  );
  await main.locator('.space-body .nav', { hasText: 'Reading' }).click();
  const notice = main.locator('.space-ended');
  await expect(notice.locator('.space-ended-title')).toHaveText(
    'Sam stopped sharing Book club with you',
  );
  await expect(main.locator('.sync-line')).toHaveText('Not syncing · no longer shared with you');
  // Nothing was deleted: the task is still here.
  await expect(main.locator('.tasks .row .title', { hasText: 'Finish chapter 3' })).toBeVisible();
  // D-228: kept, it is a space of your own, the same one on screen, and nothing asks any more.
  await notice.locator('button', { hasText: 'Keep as my own space' }).click();
  await expect(
    main.locator('.toast', { hasText: 'Book club is a space of your own now' }),
  ).toBeVisible();
  await expect(main.locator('.space-ended')).toHaveCount(0);
  await expect(switcherName()).toHaveText('Book club');
  await expect(main.locator('.space-body .nav', { hasText: 'Reading' })).toBeVisible();
  // D-229: renamed from Ctrl+K, in Space settings.
  await typeInPalette(main, 'Rename “Book club”');
  await main.locator('.palette-item', { hasText: 'Rename “Book club”' }).first().click();
  const name = main.locator('#space-rename');
  await expect(name).toHaveValue('Book club');
  await name.fill('Personal');
  await name.press('Enter');
  await expect(main.locator('.space-problem')).toHaveText('A space with that name exists');
  await name.fill('Old books');
  await name.press('Enter');
  await expect(main.locator('.toast', { hasText: 'Renamed to Old books' })).toBeVisible();
  await expect(name).toHaveCount(0);
  await expect(switcherName()).toHaveText('Old books');
  await typeInPalette(main, 'Remove “Old books”');
  await main.locator('.palette-item', { hasText: 'Remove “Old books”' }).first().click();
  const remove = main.locator('.space-dialog', { hasText: 'Your copy on this PC' });
  await remove.locator('.space-leave-choice', { hasText: 'Move its lists to Personal' }).click();
  await expect(
    main.locator('.toast', { hasText: 'Old books’s lists are in Personal' }),
  ).toBeVisible();
  await expect(switcherName()).toHaveText('Personal');
  await expect(main.locator('.space-body .nav', { hasText: 'Reading' })).toBeVisible();
  await expect(main.locator('.space-ended')).toHaveCount(0);
});

test('S3c: Space settings from the card: Remove Nino from Trip crew; Leave ends it for everyone, its copy out of this PC (SPACE-05, SPACE-08, D-190 Q13)', async () => {
  await typeInPalette(main, 'Switch to “Trip crew”');
  await main.locator('.palette-item', { hasText: 'Switch to “Trip crew”' }).first().click();
  await expect(switcherName()).toHaveText('Trip crew');
  await spacesNow();
  await main.locator('.space-people').click();
  await main.locator('.space-card button', { hasText: 'Space settings…' }).click();
  const settings = main.locator('.space-dialog', { hasText: 'Remove from space' });
  // D-190 Q12: agents only read a shared space until it is allowed here.
  const agents = settings.getByRole('switch', { name: 'Agents can change Trip crew' });
  await expect(agents).toHaveAttribute('aria-checked', 'false');
  await agents.click();
  await expect(agents).toHaveAttribute('aria-checked', 'true');
  await expect(settings.locator('.space-agents-note')).toContainText('as in Personal');
  const nino = settings.locator('.space-member', { hasText: 'nino@example.com' });
  await nino.locator('button', { hasText: 'Remove' }).click();
  await nino.locator('button.asking').click();
  await expect(main.locator('.toast', { hasText: 'Removed' })).toContainText('from Trip crew');
  await spacesNow();
  await expect(settings.locator('.space-member', { hasText: 'nino@example.com' })).toHaveCount(0);

  await settings.locator('button', { hasText: 'Leave “Trip crew”…' }).click();
  const leave = main.locator('.space-dialog', { hasText: 'Your copy on this PC' });
  await expect(leave.locator('.space-dialog-title')).toHaveText(
    'Leave and end Trip crew for everyone?',
  );
  await expect(leave.locator('.space-dialog-sub')).toContainText('Sam keep their copies');
  await leave.locator('.space-leave-choice', { hasText: 'Remove from this PC' }).click();
  await expect(main.locator('.toast', { hasText: 'Removed Trip crew' })).toBeVisible();
  await expect(switcherName()).toHaveText('Personal');
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  await expect(
    main.locator('#settings-spaces .settings-row', { hasText: 'Trip crew' }),
  ).toHaveCount(0);
});

test('S3c: Sam takes Seeds out of Garden: my copy stays, not syncing, with its notice; taking Tools out asks first (SPACE-07, D-190 Q15)', async () => {
  const link = await app.evaluate(async () => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    return (
      (await hooks.seedSpace?.('sam@example.com', 'Garden', {
        Seeds: '---\nflint: 1\nid: see1\nmode: tasks\n---\n- [ ] Tomatoes [id:: to01]\n',
        Tools: '---\nflint: 1\nid: too1\nmode: tasks\n---\n- [ ] Rake [id:: ra01]\n',
      })) ?? ''
    );
  });
  await typeInPalette(main, 'Join with');
  await main.locator('.palette-item', { hasText: 'Join with an invite link…' }).click();
  await main.locator('.space-link').fill(link);
  await main.locator('.space-link').press('Enter');
  await expect(switcherName()).toHaveText('Garden');
  const seeds = main.locator('.space-body .nav', { hasText: 'Seeds' });
  await expect(seeds).toBeVisible();

  // Sam takes Seeds out: it stays here, its row with the crossed-out cloud, its line with the notice.
  await app.evaluate(async () => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    await hooks.unshareList?.('Garden', 'Seeds');
  });
  await spacesNow();
  await expect(seeds.locator('.nav-cloud')).toHaveAttribute(
    'title',
    /^No longer shared · Sam took it out of Garden/,
  );
  await seeds.click();
  const line = main.locator('.sync-line.space-detached');
  await expect(line).toContainText('Your copy stays here and no longer syncs.');
  await expect(main.locator('.tasks .row .title', { hasText: 'Tomatoes' })).toBeVisible();
  await line.locator('button', { hasText: 'Move to Personal' }).click();
  await expect(switcherName()).toHaveText('Personal');

  // Taking Tools out myself asks first; Cancel leaves it, Move out moves it.
  await typeInPalette(main, 'Switch to “Garden”');
  await main.locator('.palette-item', { hasText: 'Switch to “Garden”' }).first().click();
  await main.locator('.space-body .nav', { hasText: 'Tools' }).click();
  await typeInPalette(main, 'Move “Tools” to Personal');
  await main.locator('.palette-item', { hasText: 'Move “Tools” to Personal' }).click();
  const ask = main.locator('.space-dialog', { hasText: 'Take “Tools” out of Garden?' });
  await expect(ask.locator('.space-dialog-sub')).toHaveText(
    'Sam keeps their copy, which stops syncing.',
  );
  await ask.locator('.primary-button', { hasText: 'Move out' }).click();
  await expect(main.locator('.toast', { hasText: 'Moved to Personal' })).toBeVisible();
});

test('a change another member makes arrives by itself, through Drive’s change feed (the spaces preview’s speed-up)', async () => {
  const songs = (body: string) => `---\nflint: 1\nid: son1\nmode: tasks\n---\n${body}`;
  const link = await app.evaluate(async (_electron, text) => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    return (await hooks.seedSpace?.('sam@example.com', 'Choir', { Songs: text })) ?? '';
  }, songs('- [ ] Learn the alto part [id:: al01]\n'));
  await main.locator('.sidebar > .nav', { hasText: 'Inbox' }).click();
  await typeInPalette(main, 'Join with');
  await main.locator('.palette-item', { hasText: 'Join with an invite link…' }).click();
  await main.locator('.space-link').fill(link);
  await main.locator('.space-link').press('Enter');
  await expect(switcherName()).toHaveText('Choir');
  await main.locator('.space-body .nav', { hasText: 'Songs' }).click();
  await expect(
    main.locator('.tasks .row .title', { hasText: 'Learn the alto part' }),
  ).toBeVisible();
  // Sam adds a task; nothing here asks for a sync: the change feed brings it.
  await app.evaluate(async (_electron, text) => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    await hooks.editList?.('Choir', 'Songs', text);
  }, songs('- [ ] Learn the alto part [id:: al01]\n- [ ] Bring the folder [id:: bf01]\n'));
  await expect(main.locator('.tasks .row .title', { hasText: 'Bring the folder' })).toBeVisible({
    timeout: 10_000,
  });
});

/** S5: Alex's space on OneDrive, shared with `you@outlook.com`: its invite link. */
const oneDriveSpace = (name: string, list: string, id: string): Promise<string> =>
  app.evaluate(
    async (_electron, [space, title, text]) => {
      const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
      hooks.spaceCloud?.person('alex@example.com', 'Alex');
      return (
        (await hooks.seedSpace?.(
          'alex@example.com',
          space ?? '',
          { [title ?? '']: text ?? '' },
          'you@outlook.com',
        )) ?? ''
      );
    },
    [name, list, `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n- [ ] First step [id:: ${id}t]\n`],
  );
/** Who signs in to Microsoft next (the browser isn't opened in test runs). */
const signIns = (next: string[]): Promise<void> =>
  app.evaluate((_electron, list) => {
    (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.microsoftSignIns = list;
  }, next);
const joinWith = async (link: string): Promise<void> => {
  await typeInPalette(main, 'Join with');
  await main.locator('.palette-item', { hasText: 'Join with an invite link…' }).click();
  await main.locator('.space-link').fill(link);
  await main.locator('.space-link').press('Enter');
};
const joiningTitle = () => main.locator('.space-joining .space-dialog-title');

test('S5: joining on OneDrive: Microsoft’s sign-in waits and can be cancelled; a work account gets the approval link; an account without access another try; Join is asked before anything is made (SPACE-06, D-190 Q17)', async () => {
  const link = await oneDriveSpace('Unicorn', 'Launch', 'lau1');
  expect(link).toContain('m=');
  await signIns(['wait']);
  await joinWith(link);
  const dialog = main.locator('.space-joining');
  await expect(joiningTitle()).toHaveText('Joining Unicorn');
  await expect(dialog.locator('.space-joining-step')).toHaveText('Waiting for Microsoft…');
  await dialog.locator('button', { hasText: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  await signIns(['needs-admin', 'other@outlook.com', 'you@outlook.com']);
  // Each step comes in with motion (D-89).
  await main.evaluate(() => {
    const page = window as unknown as { joinSteps: string[] };
    page.joinSteps = [];
    document.addEventListener('animationstart', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('.space-joining')) page.joinSteps.push(target.className);
    });
  });
  await joinWith(link);
  await expect(joiningTitle()).toHaveText('Your organisation has to approve Flint');
  await expect(dialog.locator('.space-admin-link')).toContainText('adminconsent');
  await dialog.locator('button', { hasText: 'Copy link' }).click();
  await expect(main.locator('.toast', { hasText: 'Approval link copied' })).toBeVisible();
  expect((await opened()).at(-1)).toContain('adminconsent');

  await dialog.locator('button', { hasText: 'Try another account' }).click();
  await expect(joiningTitle()).toHaveText('This account can’t open Unicorn');
  await expect(dialog.locator('.space-dialog-sub')).toContainText('other@outlook.com');

  await dialog.locator('button', { hasText: 'Try another account' }).click();
  await expect(joiningTitle()).toHaveText('Join Unicorn?');
  await expect(dialog.locator('.space-dialog-sub')).toHaveText(
    'Microsoft OneDrive · Alex’s OneDrive · you@outlook.com',
  );
  await expect(dialog.locator('.space-dialog-text')).toContainText(
    'Alex shared it with you: 1 list',
  );
  await expect(dialog.locator('.space-well')).toContainText('Alex and you can both add');
  const steps = await main.evaluate(() => (window as unknown as { joinSteps: string[] }).joinSteps);
  expect(steps).toContain('space-dialog-titles');
  expect(steps).toContain('space-admin-link');
  // Nothing is made here before Join.
  await expect(switcherName()).not.toHaveText('Unicorn');
  expect(await readdir(join(flint, 'Spaces'))).not.toContain('Unicorn');
  await dialog.locator('.primary-button', { hasText: 'Join' }).click();
  await expect(main.locator('.toast', { hasText: 'Joined Unicorn' })).toContainText('with Alex');
  await expect(switcherName()).toHaveText('Unicorn');
  await expect(main.locator('.space-body .nav', { hasText: 'Launch' })).toBeVisible();
});

test('S5: a change Alex makes in the OneDrive space arrives by itself (SPACE-08)', async () => {
  await main.locator('.space-body .nav', { hasText: 'Launch' }).click();
  await expect(main.locator('.tasks .row .title', { hasText: 'First step' })).toBeVisible();
  await app.evaluate(async () => {
    const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
    await hooks.editList?.(
      'Unicorn',
      'Launch',
      '---\nflint: 1\nid: lau1\nmode: tasks\n---\n- [ ] First step [id:: lau1t]\n- [ ] Second step [id:: lau2t]\n',
    );
  });
  await expect(main.locator('.tasks .row .title', { hasText: 'Second step' })).toBeVisible({
    timeout: 10_000,
  });
});

test('a full drive in a space says whose it is, and goes on by itself once there is room (D-199)', async () => {
  const full = (on: boolean): Promise<void> =>
    app.evaluate((_electron, value) => {
      const accounts = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E.spaceCloud
        ?.full;
      if (value) accounts?.add('alex@example.com');
      else accounts?.delete('alex@example.com');
    }, on);
  const cloud = main.locator('.space-cloud');
  const path = join(flint, 'Spaces', 'Unicorn', 'Launch.md');
  await full(true);
  await writeFile(path, `${await readFile(path, 'utf8')}- [ ] Third step [id:: lau3t]\n`);
  await expect(cloud).toHaveAttribute('title', 'Needs attention · Alex’s OneDrive is full', {
    timeout: 10_000,
  });
  await expect(main.locator('.toast')).toContainText(
    'Alex’s OneDrive is full · Unicorn isn’t syncing all your changes',
  );
  await cloud.click();
  const card = main.locator('.space-card');
  await expect(card.locator('.space-card-full')).toHaveText(
    'Unicorn is stored there. Your changes are safe on this PC and will sync once Alex makes room.',
  );
  await expect(card.getByRole('button', { name: 'Free up space' })).toHaveCount(0);
  await main.keyboard.press('Escape');
  await full(false);
  await writeFile(path, `${await readFile(path, 'utf8')}- [ ] Fourth step [id:: lau4t]\n`);
  await expect(cloud).toHaveAttribute('title', 'Synced', { timeout: 10_000 });
});

test('S5: with an account that can open it, the link goes straight to the question; Cancel joins nothing (SPACE-06)', async () => {
  const link = await oneDriveSpace('Garden club', 'Beds', 'bed1');
  const before = (await opened()).length;
  await joinWith(link);
  await expect(joiningTitle()).toHaveText('Join Garden club?');
  expect((await opened()).slice(before)).toEqual([]);
  await main.locator('.space-joining button', { hasText: 'Cancel' }).click();
  await expect(main.locator('.space-joining')).toHaveCount(0);
  await expect(switcherName()).toHaveText('Unicorn');
});

test('S5: Settings names both providers’ accounts; a Microsoft one from Ctrl+K waits, can be cancelled, or needs approval; New space lives in OneDrive (SPACE-05, SPACE-10)', async () => {
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const accounts = main.locator('#settings-sync');
  await expect(
    accounts.locator('.sync-account-row', { hasText: 'Microsoft · you@outlook.com' }),
  ).toContainText('Unicorn');
  await expect(
    main
      .locator('#settings-spaces .settings-row', { hasText: 'Unicorn' })
      .locator('.settings-note'),
  ).toContainText('With Alex · Microsoft OneDrive, in another member’s OneDrive (you@outlook.com)');
  await signIns(['wait', 'needs-admin']);
  await accounts.locator('button', { hasText: 'Add Microsoft…' }).click();
  await expect(accounts.locator('.sync-waiting')).toContainText('Waiting for Microsoft.');
  await accounts.locator('button', { hasText: 'Cancel' }).click();
  await expect(accounts.locator('button', { hasText: 'Add Microsoft…' })).toBeVisible();
  await typeInPalette(main, 'Add a Microsoft');
  await main.locator('.palette-item', { hasText: 'Add a Microsoft account…' }).click();
  await expect(joiningTitle()).toHaveText('Your organisation has to approve Flint');
  await main.locator('.space-joining button', { hasText: 'Close' }).click();
  await expect(main.locator('.space-joining')).toHaveCount(0);

  await typeInPalette(main, 'New space');
  await main.locator('.palette-item', { hasText: 'New space…' }).first().click();
  // Create says what is missing, one thing at a time, and goes there.
  const create = main.locator('.space-new .primary-button');
  await create.click();
  await expect(main.locator('.space-new .space-problem')).toHaveText('Give the space a name first');
  await expect(main.locator('#space-name')).toBeFocused();
  await main.locator('#space-name').fill('Band');
  await main.locator('.space-kinds .sync-option', { hasText: 'With people' }).click();
  await main.locator('.space-new .sync-option', { hasText: 'you@outlook.com' }).click();
  await expect(main.locator('.space-new')).toContainText('two files in your Microsoft OneDrive');
  await expect(main.locator('.space-new')).toContainText('They need a Microsoft account');
  await create.click();
  await expect(main.locator('.space-new .space-problem')).toHaveText(
    'Add at least one person’s e-mail address',
  );
  await expect(main.locator('#space-people')).toBeFocused();
  await main.locator('#space-people').fill('alex@example.com');
  await main.locator('#space-people').press('Enter');
  await main.locator('.space-new .primary-button', { hasText: 'Create and invite' }).click();
  const sheet = main.locator('.space-sheet');
  await expect(sheet.locator('.space-dialog-title')).toContainText('Band is shared with');
  await expect(sheet.locator('.space-message')).toContainText('m=');
  await main.keyboard.press('Escape');
  await expect(switcherName()).toHaveText('Band');
});

test('S5: a sign-in or a join that fails says so where it was asked for, until it is tried again', async () => {
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const accounts = main.locator('#settings-sync');
  await signIns(['fails', 'you@outlook.com']);
  await accounts.locator('button', { hasText: 'Add Microsoft…' }).click();
  await expect(accounts.locator('.space-problem')).toContainText('Microsoft wasn’t connected');
  await expect(main.locator('.toast', { hasText: 'Microsoft' })).toHaveCount(0);
  await accounts.locator('button', { hasText: 'Try again' }).click();
  await expect(accounts.locator('.space-problem')).toHaveCount(0);

  const link = await oneDriveSpace('Picnic', 'Food', 'foo1');
  const offline = (on: boolean): Promise<void> =>
    app.evaluate((_electron, value) => {
      const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
      if (hooks.spaceCloud) hooks.spaceCloud.offline = value;
    }, on);
  await offline(true);
  await joinWith(link);
  await expect(joiningTitle()).toHaveText('Couldn’t join Picnic');
  await expect(main.locator('.space-joining .space-problem')).toHaveText('You seem to be offline');
  await offline(false);
  await main.locator('.space-joining button', { hasText: 'Try again' }).click();
  await expect(joiningTitle()).toHaveText('Join Picnic?');
  await main.locator('.space-joining button', { hasText: 'Cancel' }).click();
  await expect(main.locator('.space-joining')).toHaveCount(0);
});

test('S5: one address with Google and with Microsoft: both connected, each space with its own (SPACE-10)', async () => {
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const accounts = main.locator('#settings-sync');
  const google = accounts.locator('.sync-account-row', { hasText: 'Google · you@gmail.com' });
  const microsoft = accounts.locator('.sync-account-row', { hasText: 'Microsoft · you@gmail.com' });
  await signIns(['you@gmail.com']);
  await accounts.locator('button', { hasText: 'Add Microsoft…' }).click();
  await expect(microsoft).toBeVisible();
  // The Google one with that address again: still both.
  await accounts.locator('button', { hasText: 'Add Google…' }).click();
  await expect(google).toBeVisible();
  await expect(microsoft).toBeVisible();
  await expect(accounts.locator('.sync-same-address')).toContainText(
    'Two accounts with one address',
  );
  await typeInPalette(main, 'New space');
  await main.locator('.palette-item', { hasText: 'New space…' }).first().click();
  await main.locator('#space-name').fill('Archive');
  await main.locator('.space-kinds .sync-option', { hasText: 'Your devices' }).click();
  await main
    .locator('.space-new .sync-option', { hasText: 'Microsoft OneDrive' })
    .filter({ hasText: 'you@gmail.com' })
    .click();
  await main.locator('.space-new .primary-button', { hasText: 'Create' }).click();
  await expect(switcherName()).toHaveText('Archive');
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  await expect(microsoft).toContainText('Archive');
  await expect(google).not.toContainText('Archive');
});

test('D-195: a space for your devices, made on another one, comes by itself, on Google Drive and OneDrive; removed from this PC only, it can be added again (SPACE-06, SPACE-08)', async () => {
  await main.locator('.nav', { hasText: 'Today' }).first().click();
  const before = await switcherName().textContent();
  const elsewhere = (address: string, name: string): Promise<void> =>
    app.evaluate(
      async (_electron, [who, called]) => {
        const hooks = (globalThis as unknown as { __flintE2E: SpaceHooks }).__flintE2E;
        await hooks.ownSpace?.(who, called, {
          Seeds: `---\nflint: 1\nid: ${called.toLowerCase()}1\nmode: tasks\n---\n- [ ] Basil [id:: ${called.toLowerCase()}2]\n`,
        });
      },
      [address, name] as const,
    );
  // you@outlook.com is Microsoft's, you@gmail.com Google's (and Microsoft's, from the test above).
  for (const [address, name] of [
    ['you@outlook.com', 'Attic'],
    ['you@gmail.com', 'Shed'],
  ] as const) {
    await elsewhere(address, name);
    const toast = main.locator('.toast', { hasText: `${name} is here from your other devices` });
    await expect(toast).toBeVisible({ timeout: 10_000 });
    // What is on screen stays: nothing switches under you.
    await expect(switcherName()).toHaveText(before ?? '');
    await toast.locator('button', { hasText: 'Open' }).click();
    await expect(switcherName()).toHaveText(name);
    await expect(main.locator('.space-body .nav', { hasText: 'Seeds' })).toBeVisible();
    if (name === 'Attic') await main.keyboard.press('Control+Shift+S');
    if (name === 'Attic')
      await main
        .locator('.space-menu .sm-row', { hasText: before ?? '' })
        .first()
        .click();
  }

  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  const row = main.locator('#settings-spaces .settings-row', { hasText: 'Shed' });
  await expect(row).toHaveCount(1);
  await row.locator('button', { hasText: 'Leave…' }).click();
  const ask = main.locator('.space-dialog', { hasText: 'Leave Shed?' });
  await ask.locator('.space-leave-choice', { hasText: 'Remove from this PC only' }).click();
  await expect(main.locator('.toast', { hasText: 'Removed Shed from this PC' })).toBeVisible();
  // It doesn't come back by itself.
  await spacesNow();
  await main.locator('.nav', { hasText: 'Today' }).first().click();
  await main.locator('.sidebar-foot .nav', { hasText: 'Settings' }).click();
  // The space that leaves and the offer to add it again stand there together for a moment, in
  // either order: the offer is told by its words.
  const offer = row.filter({ hasText: 'you removed it from this PC' });
  await offer.locator('button', { hasText: 'Add to this PC' }).click();
  await expect(row.locator('button', { hasText: 'Leave…' })).toBeVisible();
});
