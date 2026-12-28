/**
 * D-199 (SYNC-01): how fast Google Drive and OneDrive really are for Flint's sync, on your own
 * accounts. Run it, open the address it prints, and sign in twice: Google, then Microsoft.
 *
 *   node scripts/sync-speed-check.mjs [--google | --microsoft] [--out <results.json>]
 *
 * It answers: whether Google's cheap "did anything change?" question (5 quota units, not 100)
 * notices a change as soon as the list of changes does; how long files take one after the other
 * and side by side, and whether the provider then asks to slow down; what OneDrive's changes say
 * about a file; whether the storage left can be read with the permissions Flint has.
 *
 * Google: `drive.file`; Microsoft: `Files.ReadWrite.AppFolder` (what Flint asks for, nothing more).
 * It works only in a folder of its own ("Flint speed check"), which goes to the trash at the end.
 * Tokens stay in memory; no address, no ID and no amount of storage is printed. No dependencies.
 * Google's part needs `FLINT_GOOGLE_CLIENT_SECRET`, from the environment or apps/desktop/.env.local.
 */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers';
import { URL, URLSearchParams } from 'node:url';

const PORT = Number(process.env.FLINT_CHECK_PORT ?? 53682);
const HOME = `http://localhost:${PORT}`;
const GOOGLE_API = process.env.FLINT_CHECK_GOOGLE ?? 'https://www.googleapis.com';
const GOOGLE_TOKEN = process.env.FLINT_CHECK_GOOGLE_TOKEN ?? 'https://oauth2.googleapis.com/token';
const GOOGLE_LOGIN = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_ID = '432838445401-sco8s20ttj1080svf3ta4v2daomu547k.apps.googleusercontent.com';
const GRAPH = process.env.FLINT_CHECK_GRAPH ?? 'https://graph.microsoft.com/v1.0';
const LOGIN =
  process.env.FLINT_CHECK_LOGIN ?? 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const MICROSOFT_ID = '949e80d4-8f1f-4daf-a18b-4acd43bf2880';
const FOLDER = 'Flint speed check';
const FILES = 16;

const args = process.argv.slice(2);
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

const results = [];
function note(check, answer, detail = '') {
  results.push({ check, answer, detail });
  console.log(`  ${answer.padEnd(6)} ${check}${detail ? `\n         ${detail}` : ''}`);
}
/** One question: a failure is an answer too, and never stops the ones after it. */
async function ask(check, run) {
  try {
    note(check, ...(await run()));
  } catch (error) {
    note(check, 'ERROR', error instanceof Error ? error.message : String(error));
  }
}

// ── Signing in ─────────────────────────────────────────────────────────────────────────────────

let step = null;
let finished = false;
const page = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>Flint</title><style>body{background:#0D0E10;color:#E8E9EB;font:16px/1.5 system-ui;max-width:34rem;margin:18vh auto;padding:0 1rem}a{color:#fff;background:#2b2d31;border-radius:8px;display:inline-block;padding:.6rem 1rem;text-decoration:none}</style><h2>${title}</h2>${body}`;
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', HOME);
  if (url.pathname !== '/') return void response.writeHead(404).end();
  const { searchParams: said } = url;
  if ((said.has('code') || said.has('error')) && step && said.get('state') === step.state) {
    const { resolve, reject } = step;
    step = null;
    if (said.has('error')) reject(new Error(`not signed in: ${said.get('error')}`));
    else resolve(said.get('code'));
    return void response.writeHead(302, { Location: '/' }).end();
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (step) response.end(page(step.title, `<p><a href="${step.link}">Sign in</a></p>`));
  else if (finished) response.end(page('Done', '<p>You can close this tab.</p>'));
  else response.end(page('Working…', '<meta http-equiv="refresh" content="2">'));
});

async function signIn({ title, login, token, id, scope, more = {}, secret }) {
  const verifier = base64url(randomBytes(48));
  const state = base64url(randomBytes(24));
  const link = `${login}?${new URLSearchParams({
    client_id: id,
    response_type: 'code',
    redirect_uri: HOME,
    scope,
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    ...more,
  })}`;
  console.log(`\n→ ${title}: open ${HOME} in your browser`);
  const code = await new Promise((resolve, reject) => {
    step = { title, state, link: link.replace(/&/g, '&amp;'), resolve, reject };
  });
  const response = await fetch(token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: id,
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: HOME,
      ...(secret ? { client_secret: secret } : { scope }),
    }).toString(),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${title}: ${body.error}`);
  return body;
}

/** Requests with one sign-in: how often each was told to slow down is counted, never hidden. */
function client(accessToken) {
  const told = { slower: 0 };
  const call = async (method, url, { body, headers = {}, raw = false } = {}) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${accessToken}`, ...headers },
        ...(body !== undefined && { body }),
      });
      if (response.ok) {
        if (raw) return Buffer.from(await response.arrayBuffer());
        const text = await response.text();
        return text === '' ? null : JSON.parse(text);
      }
      const text = await response.text();
      const busy =
        response.status === 429 || response.status === 503 || /rateLimitExceeded/i.test(text);
      if (busy && attempt < 5) {
        told.slower++;
        await wait(1000 * (Number(response.headers.get('retry-after')) || 2 ** attempt));
        continue;
      }
      const code = /"(?:reason|code)":\s*"(\w+)"/.exec(text)?.[1] ?? '';
      throw Object.assign(new Error(`${response.status} ${code}`), { status: response.status });
    }
  };
  return { call, told };
}
const JSON_TYPE = { 'Content-Type': 'application/json' };

async function timed(work) {
  const start = performance.now();
  await work();
  return performance.now() - start;
}
async function atOnce(items, limit, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (queue.length > 0) await work(queue.shift());
    }),
  );
}
const names = (prefix, count = FILES) => Array.from({ length: count }, (_, i) => `${prefix}-${i}`);

/** Making files and reading them back, one after the other and side by side. */
async function speeds(told, make, read) {
  const made = [];
  for (const [limit, prefix] of [
    [1, 'one'],
    [4, 'four'],
  ])
    await ask(`${FILES} new files, ${limit} at a time`, async () => {
      told.slower = 0;
      const ms = await timed(() =>
        atOnce(names(prefix), limit, async (name) => made.push(await make(name))),
      );
      return ['INFO', `${seconds(ms)}, told to slow down ${told.slower} times`];
    });
  for (const limit of [1, 8])
    await ask(`${FILES} files read, ${limit} at a time`, async () => {
      told.slower = 0;
      const ms = await timed(() => atOnce(made.slice(0, FILES), limit, read));
      return ['INFO', `${seconds(ms)}, told to slow down ${told.slower} times`];
    });
}

// ── Google ─────────────────────────────────────────────────────────────────────────────────────

async function google() {
  let secret = process.env.FLINT_GOOGLE_CLIENT_SECRET ?? '';
  if (secret === '') {
    const env = await readFile(
      new URL('../apps/desktop/.env.local', import.meta.url),
      'utf8',
    ).catch(() => '');
    secret = /^FLINT_GOOGLE_CLIENT_SECRET=(.+)$/m.exec(env)?.[1]?.trim() ?? '';
  }
  if (secret === '') return note('Google', 'ERROR', 'no FLINT_GOOGLE_CLIENT_SECRET');
  const tokens = await signIn({
    title: 'Google',
    login: GOOGLE_LOGIN,
    token: GOOGLE_TOKEN,
    id: GOOGLE_ID,
    scope: 'https://www.googleapis.com/auth/drive.file',
    secret,
  });
  const { call, told } = client(tokens.access_token);
  const api = `${GOOGLE_API}/drive/v3`;
  const upload = `${GOOGLE_API}/upload/drive/v3`;
  const folder = await call('POST', `${api}/files?fields=id`, {
    headers: JSON_TYPE,
    body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
  });
  const made = performance.now();
  await ask('A new folder is found by a search (how far Google’s search lags)', async () => {
    const query = new URLSearchParams({
      q: `name = '${FOLDER}' and trashed = false and mimeType = 'application/vnd.google-apps.folder'`,
      fields: 'files(id)',
    });
    while (performance.now() - made < 30_000) {
      const { files = [] } = await call('GET', `${api}/files?${query}`);
      if (files.some((file) => file.id === folder.id))
        return ['INFO', `after ${seconds(performance.now() - made)}`];
      await wait(200);
    }
    return ['NO', 'not within 30 s'];
  });
  const send = (method, path, metadata, text) =>
    call(method, `${upload}/files${path}?uploadType=multipart&fields=id`, {
      headers: { 'Content-Type': 'multipart/related; boundary=flint' },
      body: `--flint\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--flint\r\nContent-Type: text/markdown\r\n\r\n${text}\r\n--flint--`,
    });
  const make = (name) =>
    send('POST', '', { name: `${name}.md`, parents: [folder.id] }, `- [ ] ${name}\n`);
  const start = async () =>
    (await call('GET', `${api}/changes/startPageToken?fields=startPageToken`)).startPageToken;
  const list = (token) =>
    call(
      'GET',
      `${api}/changes?pageToken=${encodeURIComponent(token)}&spaces=drive&includeRemoved=true&fields=newStartPageToken,nextPageToken,changes(fileId,file(mimeType,md5Checksum,parents))`,
    );
  try {
    const { id } = await make('watched');
    /** Until both agree that nothing changed (Drive may still be telling of the last write). */
    const quiet = async () => {
      for (let turn = 0; turn < 20; turn++) {
        const token = await start();
        await wait(1500);
        const answer = await list(token);
        if ((await start()) === token && (answer.changes ?? []).length === 0)
          return { token, next: answer.newStartPageToken };
      }
      throw new Error('it never came to rest');
    };
    await ask(
      'The cheap question names the same token as the list while nothing changes',
      async () => {
        const { token, next } = await quiet();
        return [token === next ? 'YES' : 'NO'];
      },
    );
    await ask('It notices a change as soon as the list does', async () => {
      const cheap = [];
      const full = [];
      const folders = new Set();
      for (let round = 0; round < 5; round++) {
        const { token } = await quiet();
        await send('PATCH', `/${id}`, {}, `- [ ] round ${round}\n`);
        const written = performance.now();
        const until = async (seen, into) => {
          while (performance.now() - written < 20_000) {
            if (await seen()) return void into.push(performance.now() - written);
            await wait(150);
          }
          into.push(Infinity);
        };
        await Promise.all([
          until(async () => (await start()) !== token, cheap),
          until(async () => {
            const { changes = [] } = await list(token);
            for (const change of changes)
              if (change.fileId !== id) folders.add(change.file?.mimeType ?? 'another file');
            return changes.some((change) => change.fileId === id);
          }, full),
        ]);
      }
      const late = cheap.some((ms, round) => ms > (full[round] ?? 0) + 1000);
      const show = (all) => all.map((ms) => seconds(ms)).join(', ');
      return [
        late ? 'NO' : 'YES',
        `cheap: ${show(cheap)}; list: ${show(full)}; named besides the file: ${[...folders].join(', ') || 'nothing'}`,
      ];
    });
    await speeds(told, make, ({ id: file }) =>
      call('GET', `${api}/files/${file}?alt=media`, { raw: true }),
    );
    await ask('The storage left can be read', async () => {
      const about = await call('GET', `${api}/about?fields=storageQuota`);
      return [about.storageQuota?.usage !== undefined ? 'YES' : 'NO'];
    });
  } finally {
    await call('PATCH', `${api}/files/${folder.id}?fields=id`, {
      headers: JSON_TYPE,
      body: JSON.stringify({ trashed: true }),
    }).then(
      () => note('Its folder is in the trash', 'YES'),
      (error) => note('Its folder is in the trash', 'NO', String(error)),
    );
  }
}

// ── Microsoft ──────────────────────────────────────────────────────────────────────────────────

async function microsoft() {
  const scope = 'openid email Files.ReadWrite.AppFolder';
  const tokens = await signIn({
    title: 'Microsoft',
    login: `${LOGIN}/authorize`,
    token: `${LOGIN}/token`,
    id: MICROSOFT_ID,
    scope,
    more: { response_mode: 'query', prompt: 'select_account' },
  });
  const wide = /files\.readwrite(\s|$)/i.test(tokens.scope ?? '');
  note('Only Flint’s own folder was granted', wide ? 'NO' : 'YES');
  const { call, told } = client(tokens.access_token);
  const root = await call('GET', `${GRAPH}/me/drive/special/approot`);
  const drive = `${GRAPH}/drives/${root.parentReference.driveId}/items`;
  const folder = await call('POST', `${drive}/${root.id}/children`, {
    headers: JSON_TYPE,
    body: JSON.stringify({
      name: FOLDER,
      folder: {},
      '@microsoft.graph.conflictBehavior': 'rename',
    }),
  });
  const put = (path, text) =>
    call('PUT', `${drive}/${path}/content`, {
      headers: { 'Content-Type': 'application/octet-stream' },
      body: text,
    });
  /** As Flint does it: the file, then its mark. */
  const make = async (name) => {
    const file = await put(`${folder.id}:/${name}.md:`, `- [ ] ${name}\n`);
    return call('PATCH', `${drive}/${file.id}`, {
      headers: JSON_TYPE,
      body: JSON.stringify({ description: `Flint list: ${name}` }),
    });
  };
  try {
    const { id } = await make('watched');
    await ask('A change shows in the folder’s changes', async () => {
      const times = [];
      const facts = new Set();
      for (let round = 0; round < 5; round++) {
        let link = (await call('GET', `${drive}/${folder.id}/delta?token=latest`))[
          '@odata.deltaLink'
        ];
        await wait(1500);
        link = (await call('GET', link))['@odata.deltaLink'];
        const written = await put(id, `- [ ] round ${round}\n`);
        const at = performance.now();
        for (let seen = false; !seen && performance.now() - at < 20_000; await wait(150)) {
          const answer = await call('GET', link);
          const item = (answer.value ?? []).find((each) => each.id === id);
          for (const each of answer.value ?? [])
            if (each.id !== id)
              facts.add(each.folder ? 'a folder named too' : 'another file named');
          if (!item) continue;
          seen = true;
          times.push(performance.now() - at);
          facts.add(item.cTag === undefined ? 'no cTag' : 'cTag given');
          if (item.cTag !== undefined)
            facts.add(item.cTag === written.cTag ? 'the write’s own' : 'another than the write’s');
        }
      }
      return ['INFO', `${times.map(seconds).join(', ')}; ${[...facts].join(', ')}`];
    });
    await speeds(told, make, ({ id: file }) =>
      call('GET', `${drive}/${file}/content`, { raw: true }),
    );
    await ask('The storage left can be read', async () => {
      const { quota } = await call('GET', `${GRAPH}/me/drive?$select=quota`);
      return [quota?.remaining !== undefined ? 'YES' : 'NO'];
    });
  } finally {
    await call('DELETE', `${drive}/${folder.id}`).then(
      () => note('Its folder is in the recycle bin', 'YES'),
      (error) => note('Its folder is in the recycle bin', 'NO', String(error)),
    );
  }
}

await new Promise((resolve) => server.listen(PORT, 'localhost', resolve));
for (const [name, run] of [
  ['google', google],
  ['microsoft', microsoft],
]) {
  const other = name === 'google' ? '--microsoft' : '--google';
  if (args.includes(other)) continue;
  await run().catch((error) => note(name, 'ERROR', String(error?.message ?? error)));
}
finished = true;
if (out) await writeFile(out, `${JSON.stringify(results, null, 2)}\n`);
console.log('\nDone.');
await wait(3000);
server.close();
server.closeAllConnections();
