/**
 * The phone view (development only, D-165): the Android emulator's live screen in a phone frame, in
 * a browser, for watching and trying Flint for Android while the emulator itself has no window.
 * Clicks, drags and typing go to the emulator; "Keep this screen" adds a picture to the gallery.
 *
 *   node apps/android/scripts/phone-view.mjs          the page, on http://localhost:8790
 *   node apps/android/scripts/phone-view.mjs shot <name>   one picture into the gallery
 *
 * It talks to an emulator only, never to a phone connected by USB, and listens on this PC only.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = fileURLToPath(new URL('.', import.meta.url));
const SHOTS = join(here, '..', '.phone-view');
const TOKENS = join(here, '..', '..', '..', 'docs', 'design', 'tokens.css');
const PORT = Number(process.env.PORT ?? 8790);
const SDK = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
const ADB = join(SDK, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const KEYS = {
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  enter: 'KEYCODE_ENTER',
  delete: 'KEYCODE_DEL',
};

const adbRaw = (args, options = {}) =>
  run(ADB, args, { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 * 1024, ...options });

let found = { serial: '', at: 0 };

/** The running emulator's serial, looked up now and then; a phone on USB is never used. */
async function emulator() {
  if (Date.now() - found.at < 10_000) return found.serial;
  const { stdout } = await adbRaw(['devices']);
  const serial = /^(emulator-\d+)\s+device\s*$/m.exec(stdout)?.[1];
  if (!serial) throw new Error('No emulator is running');
  found = { serial, at: Date.now() };
  return serial;
}

async function screen() {
  const { stdout } = await adbRaw(['-s', await emulator(), 'exec-out', 'screencap', '-p'], {
    encoding: 'buffer',
  });
  // Not a picture yet while Android is starting.
  if (stdout.length < 24 || stdout.readUInt32BE(0) !== 0x89504e47)
    throw new Error('The emulator is starting');
  return stdout;
}

const input = async (...args) => adbRaw(['-s', await emulator(), 'shell', 'input', ...args]);
const whole = (value) => {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number) || number < 0 || number > 10_000) throw new Error('Bad position');
  return String(number);
};

const shotName = (name) => {
  const clean = String(name ?? '')
    .replace(/[^\w -]/g, '')
    .trim()
    .slice(0, 60);
  if (clean === '') throw new Error('A picture needs a name');
  return clean;
};

async function keepShot(name) {
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, `${shotName(name)}.png`), await screen());
}

async function shots() {
  const names = (await readdir(SHOTS).catch(() => [])).filter((name) => name.endsWith('.png'));
  const all = await Promise.all(
    names.map(async (name) => ({
      name: name.slice(0, -4),
      at: Math.round((await stat(join(SHOTS, name))).mtimeMs),
    })),
  );
  return all.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const ACTIONS = {
  tap: ({ x, y }) => input('tap', whole(x), whole(y)),
  swipe: ({ x, y, toX, toY, ms }) =>
    input('swipe', whole(x), whole(y), whole(toX), whole(toY), whole(ms)),
  key: ({ key }) => {
    if (!Object.hasOwn(KEYS, key)) throw new Error('Unknown key');
    return input('keyevent', KEYS[key]);
  },
  // `input text` runs in the emulator's shell: quoted, and only what it can type (plain ASCII).
  text: ({ text }) => {
    const plain = String(text ?? '')
      .replace(/[^\x20-\x7e]/g, '')
      .slice(0, 200);
    if (plain === '') throw new Error('Only plain Latin text can be typed here');
    return input('text', `'${plain.replaceAll("'", "'\\''").replaceAll(' ', '%s')}'`);
  },
  shot: ({ name }) => keepShot(name),
};

async function body(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 10_000) throw new Error('Too long');
  }
  return JSON.parse(text);
}

async function answer(request, response) {
  // Only this PC's own page: another site can't reach it by name or send it actions.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(request.headers.host ?? '')) {
    response.writeHead(403).end();
    return;
  }
  const url = new URL(request.url ?? '/', `http://localhost:${PORT}`);
  const send = (type, content, headers = {}) =>
    response
      .writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers })
      .end(content);
  if (request.method === 'POST') {
    const action = ACTIONS[url.pathname.slice(1)];
    if (
      !action ||
      !Object.hasOwn(ACTIONS, url.pathname.slice(1)) ||
      request.headers['x-flint'] !== 'phone-view'
    ) {
      response.writeHead(403).end();
      return;
    }
    await action(await body(request));
    send('application/json', '{}');
  } else if (url.pathname === '/') send('text/html; charset=utf-8', PAGE);
  else if (url.pathname === '/tokens.css') send('text/css', await readFile(TOKENS));
  else if (url.pathname === '/shots') send('application/json', JSON.stringify(await shots()));
  else if (url.pathname === '/shot')
    send('image/png', await readFile(join(SHOTS, `${shotName(url.searchParams.get('name'))}.png`)));
  else if (url.pathname === '/screen') {
    const picture = await screen();
    const tag = `"${createHash('sha1').update(picture).digest('hex')}"`;
    if (request.headers['if-none-match'] === tag) response.writeHead(304).end();
    else send('image/png', picture, { etag: tag });
  } else response.writeHead(404).end();
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Flint for Android: phone view</title><link rel="stylesheet" href="/tokens.css">
<style>
* { box-sizing: border-box; }
body { margin: 0; background: var(--fl-ground-sidebar); color: var(--fl-text-body); font: 14px/1.45 system-ui, sans-serif; }
main { display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-start; gap: 28px; padding: 20px; }
.live { display: flex; flex-direction: column; align-items: center; gap: 12px; }
.phone { padding: 9px; border-radius: 42px; background: var(--fl-ground-window); border: 1px solid var(--fl-edge-float); }
#screen { display: block; height: min(calc(100vh - 170px), 800px); aspect-ratio: 9 / 20; border-radius: 33px; background: var(--fl-ground-card); cursor: pointer; touch-action: none; user-select: none; }
.bar { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
button, input { font: inherit; color: var(--fl-text-primary); background: var(--fl-ground-tile); border: 1px solid var(--fl-edge-chip); border-radius: 10px; padding: 7px 12px; }
button { cursor: pointer; }
button:focus-visible, input:focus-visible, .shot:focus-visible { outline: 2px solid var(--fl-accent); outline-offset: 2px; }
#state { min-height: 20px; margin: 0; color: var(--fl-text-muted); }
section { flex: 1 1 260px; min-width: 0; max-width: 900px; }
h2 { margin: 6px 0 12px; font-size: 15px; font-weight: 600; color: var(--fl-text-primary); }
#shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 16px; }
.shot { display: block; color: inherit; text-decoration: none; border-radius: 14px; }
.shot img { display: block; width: 100%; border-radius: 14px; border: 1px solid var(--fl-edge-card); }
.shot span { display: block; margin-top: 6px; color: var(--fl-text-secondary); font-size: 13px; }
</style></head><body><main>
<div class="live"><div class="phone"><img id="screen" alt="The emulator's screen" draggable="false"></div>
<div class="bar"><button data-key="back">Back</button><button data-key="home">Home</button>
<input id="text" aria-label="Type on the phone" placeholder="Type, then Enter" size="18"><button id="keep">Keep this screen</button></div>
<p id="state" role="status">Connecting…</p></div>
<section><h2>Screens so far</h2><div id="shots"></div></section>
</main><script>
const screenImage = document.getElementById('screen'), state = document.getElementById('state');
const act = async (action, detail) => {
  const answer = await fetch('/' + action, { method: 'POST', headers: { 'x-flint': 'phone-view' }, body: JSON.stringify(detail) });
  if (!answer.ok) state.textContent = await answer.text();
  quiet = 0;
};
let tag = '', quiet = 0, shown = '';
async function look() {
  if (document.hidden) return setTimeout(look, 1000);
  try {
    const answer = await fetch('/screen', { headers: tag ? { 'if-none-match': tag } : {} });
    if (answer.status === 200) {
      tag = answer.headers.get('etag') || ''; quiet = 0;
      const next = URL.createObjectURL(await answer.blob());
      screenImage.src = next; await screenImage.decode().catch(() => {});
      if (shown) URL.revokeObjectURL(shown);
      shown = next; state.textContent = 'Live';
    } else if (answer.status === 304) { quiet++; state.textContent = 'Live'; }
    else state.textContent = await answer.text();
  } catch { state.textContent = 'The phone view has stopped'; quiet = 20; }
  setTimeout(look, quiet > 8 ? 900 : 120);
}
look();
const at = (event) => {
  const box = screenImage.getBoundingClientRect();
  return { x: (event.clientX - box.left) / box.width * screenImage.naturalWidth, y: (event.clientY - box.top) / box.height * screenImage.naturalHeight };
};
let down = null;
screenImage.addEventListener('pointerdown', (event) => { down = { ...at(event), when: performance.now() }; screenImage.setPointerCapture(event.pointerId); });
screenImage.addEventListener('pointerup', (event) => {
  if (!down || !screenImage.naturalWidth) return;
  const up = at(event), ms = performance.now() - down.when, far = Math.hypot(up.x - down.x, up.y - down.y);
  if (far < 20 && ms < 400) act('tap', down);
  else act('swipe', { x: down.x, y: down.y, toX: Math.max(0, up.x), toY: Math.max(0, up.y), ms: Math.max(80, Math.min(3000, ms)) });
  down = null;
});
for (const button of document.querySelectorAll('[data-key]')) button.onclick = () => act('key', { key: button.dataset.key });
document.getElementById('text').addEventListener('keydown', async (event) => {
  if (event.key !== 'Enter') return;
  const field = event.target;
  if (field.value === '') return act('key', { key: 'enter' });
  await act('text', { text: field.value }); field.value = '';
});
document.getElementById('keep').onclick = async () => {
  await act('shot', { name: 'Kept ' + new Date().toTimeString().slice(0, 8).replaceAll(':', '-') }); gallery();
};
let last = '';
async function gallery() {
  const list = await fetch('/shots').then((answer) => answer.text()).catch(() => last);
  if (list === last || !list) return;
  last = list;
  document.getElementById('shots').replaceChildren(...JSON.parse(list).map(({ name, at }) => {
    const link = document.createElement('a'), image = document.createElement('img'), label = document.createElement('span');
    link.className = 'shot'; link.target = '_blank'; link.href = image.src = '/shot?name=' + encodeURIComponent(name) + '&at=' + at;
    image.alt = ''; label.textContent = name; link.append(image, label); return link;
  }));
}
gallery(); setInterval(() => { if (!document.hidden) gallery(); }, 4000);
</script></body></html>`;

if (process.argv[2] === 'shot') await keepShot(process.argv[3]);
else
  createServer((request, response) => {
    answer(request, response).catch((error) => {
      if (!response.headersSent)
        response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(error instanceof Error ? error.message.split('\n')[0] : 'Something went wrong');
    });
  }).listen(PORT, '127.0.0.1', () => console.log(`Phone view: http://localhost:${PORT}`));
