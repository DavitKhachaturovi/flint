// Re-renders docs/design/screenshots from the HTML mockups (docs/09 §10) with Playwright's Chromium,
// at 2x like the originals. Usage: node scripts/render-mockups.mjs [01 02 …] [--out <dir>]
// The mockups load their fonts from Google Fonts: that is docs tooling, not the app (APP-09 covers the app).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const mockups = join(root, 'docs', 'design', 'mockups');

/** CSS-pixel viewport per screen; the PNGs are 2x these sizes. */
const SCREENS = {
  '01': { file: '01-main-inbox', width: 1280, height: 1020 },
  '02': { file: '02-quick-capture', width: 1280, height: 760 },
  '03': { file: '03-today', width: 1280, height: 900 },
  '04': { file: '04-note-mode', width: 1280, height: 820 },
  '05': { file: '05-mini-mode', width: 440, height: 640 },
  '06': { file: '06-design-system', width: 1280, height: 1000 },
  '07': { file: '07-code-highlighting', width: 1280, height: 1040 },
  '09': { file: '09-expanded-task', width: 840, height: 520 },
  10: { file: '10-sidebar-groups', width: 1400, height: 940 },
  // D-83: three states, chosen with the mockup's own switch (`setMode`), one screenshot each.
  11: {
    file: '11-context-panel',
    width: 1920,
    height: 1140,
    states: ['details', 'upnext', 'note'],
  },
  // D-92: Davit's Today redesign, wide screen.
  12: { file: '12-today-redesign', width: 1920, height: 1140 },
  // D-170: Focus, one screenshot per state of the mockup's switch.
  15: {
    file: '15-focus',
    width: 1440,
    height: 960,
    states: [
      'ready',
      'running',
      'paused',
      'break',
      'settings',
      'empty',
      'mrun',
      'mbreak',
      'mlabel',
    ],
  },
  // D-189: spaces, concept 1's states; only the window (`selector`), not the mockup's switcher.
  18: {
    file: '18-spaces',
    width: 1600,
    height: 1300,
    selector: '#win',
    states: [
      'personal',
      'shared',
      'switch',
      'today',
      'capture',
      'movemenu',
      'share',
      'moved',
      'moveout',
      'unshared',
      'new',
      'invite',
      'sharesheet',
      'email',
      'joinok',
      'joinmswait',
      'joinnoaccess',
      'joinwork',
      'joingoogle',
      'joined',
      'join',
      'info',
      'conflict',
      'removed',
      'settings',
      'mini',
      'phone',
    ],
  },
  // Proposed: Settings → Sync & accounts, one section for two.
  19: {
    file: '19-sync-and-accounts',
    width: 1600,
    height: 1300,
    selector: '#win',
    states: [
      'none',
      'connected',
      'sameaddress',
      'notused',
      'start',
      'startonedrive',
      'waiting',
      'waitingadd',
      'failed',
      'signin',
      'disconnect',
      'stop',
      'switch',
      'switchback',
      'moving',
      'movefailed',
      'onedrive',
      'moved',
      'movedwait',
    ],
  },
  // MOB-22, MOB-23: home screen widgets and quick capture on the phone, one picture per part of the page.
  26: {
    file: '26-android-widgets',
    width: 1372,
    height: 900,
    selector: '.page',
    states: ['widgets', 'picks', 'button'],
  },
  // MOB-23: what the writing window shows, and how the write bar becomes it.
  27: {
    file: '27-android-quick-window',
    width: 1604,
    height: 900,
    selector: '.page',
    states: ['designs', 'motion'],
  },
  // MOB-23: Davit's choice from 27, a page that works; the pictures are some of its moments.
  28: {
    file: '28-android-quick-window-live',
    width: 940,
    height: 840,
    selector: '#phone',
    states: ['typed', 'priority', 'lists', 'reminder', 'time', 'note', 'locked'],
  },
  // APP-10: the walkthrough's page to choose from, and two of its steps.
  29: {
    file: '29-walkthrough',
    width: 1440,
    height: 1000,
    states: ['A-short', 'A-mini', 'A-hub'],
  },
  // MOB-12: Get started on the phone.
  30: { file: '30-android-get-started', width: 1440, height: 1000, fullPage: true },
};

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const out = outIndex >= 0 ? args[outIndex + 1] : join(root, 'docs', 'design', 'screenshots');
const wanted = args.filter(
  (arg, index) => !arg.startsWith('--') && (outIndex < 0 || index !== outIndex + 1),
);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  for (const key of wanted.length > 0 ? wanted : Object.keys(SCREENS)) {
    const screen = SCREENS[key];
    if (!screen) throw new Error(`unknown screen ${key}`);
    const page = await browser.newPage({
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: 2,
    });
    await page.goto(`file:///${join(mockups, `${screen.file}.html`).replace(/\\/g, '/')}`);
    await page.evaluate('document.fonts.ready');
    for (const state of screen.states ?? [null]) {
      if (state) await page.evaluate(`setMode(${JSON.stringify(state)})`);
      // Let entry animations (≤ 150 ms, docs/09 §9) finish.
      await page.waitForTimeout(400);
      const path = join(out, `${screen.file}${state ? `-${state}` : ''}.png`);
      await (screen.selector
        ? page.locator(screen.selector).screenshot({ path })
        : page.screenshot({ path, fullPage: screen.fullPage === true }));
      console.log(`rendered ${path}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
