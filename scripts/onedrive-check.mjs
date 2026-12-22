/**
 * R-S4 (docs/06 §8, D-190 Q17, Q27): what OneDrive really does, checked with two personal Microsoft
 * accounts before the space store for it is built (S5). Run it, open the address it prints in the
 * browser profile with the personal accounts, and sign in twice: the owner, then the member.
 *
 *   node scripts/onedrive-check.mjs [--out <results.json>]
 *
 * It makes one folder of its own in the owner's OneDrive, works only on the files in it, shares them
 * with the member (no e-mail is sent) and moves the folder to the recycle bin at the end. Tokens
 * stay in memory; addresses are masked in everything it prints. No dependencies.
 */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers';
import { URL, URLSearchParams } from 'node:url';
import { TextEncoder } from 'node:util';

/** Flint's app registration (D-190 Q27): public by design, like Google's client ID. */
const CLIENT_ID = '949e80d4-8f1f-4daf-a18b-4acd43bf2880';
const LOGIN =
  process.env.FLINT_CHECK_LOGIN ?? 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = process.env.FLINT_CHECK_GRAPH ?? 'https://graph.microsoft.com/v1.0';
const PORT = Number(process.env.FLINT_CHECK_PORT ?? 53682);
const REDIRECT = `http://localhost:${PORT}`;
const NARROW = 'openid email offline_access Files.ReadWrite';
const WIDE = 'openid email offline_access Files.ReadWrite.All';
const RACES = 10;

const outAt = process.argv.indexOf('--out');
const out = outAt === -1 ? null : process.argv[outAt + 1];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const mask = (address) => String(address).replace(/^(.).*(@.*)$/, '$1***$2');
const short = (tag) => (tag ? `…${String(tag).replace(/"/g, '').slice(-14)}` : 'none');

// ── Results ────────────────────────────────────────────────────────────────────────────────────

const results = [];
function note(check, answer, found = '') {
  // Whatever OneDrive answered: no address in the results.
  const detail = found.replace(/[^\s@"']+@[^\s@"']+\.[a-z]+/gi, mask);
  results.push({ check, answer, detail });
  console.log(`  ${answer.padEnd(8)} ${check}${detail ? `\n           ${detail}` : ''}`);
}

/** One question: a failure is an answer too, and never stops the ones after it. */
async function ask(check, run) {
  try {
    const [answer, detail] = await run();
    note(check, answer, detail);
  } catch (error) {
    note(check, 'ERROR', error instanceof Error ? error.message : String(error));
  }
}

// ── Signing in: one page, one step after the other ─────────────────────────────────────────────

let step = null;
let finished = false;

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>Flint</title>
<style>body{background:#0D0E10;color:#E8E9EB;font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:18vh auto;padding:0 1rem}a{color:#fff;background:#2b2d31;border-radius:8px;display:inline-block;padding:.6rem 1rem;text-decoration:none}</style>
</head><body><h2>${title}</h2>${body}</body></html>`;

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', REDIRECT);
  const send = (html) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
  };
  if (url.pathname !== '/') {
    response.writeHead(404).end();
    return;
  }
  const answered = url.searchParams.has('code') || url.searchParams.has('error');
  if (answered && step && url.searchParams.get('state') === step.state) {
    const current = step;
    step = null;
    const error = url.searchParams.get('error');
    if (error) current.reject(new Error(`${error}: ${url.searchParams.get('error_description')}`));
    else current.resolve(url.searchParams.get('code'));
    response.writeHead(302, { Location: '/' }).end();
    return;
  }
  if (step) {
    send(page(step.title, `<p>${step.text}</p><p><a href="${step.link}">Sign in</a></p>`));
    return;
  }
  send(
    page(
      finished ? 'Done' : 'Working…',
      finished
        ? '<p>You can close this tab. The results are in the terminal.</p>'
        : '<p>This page moves on by itself.</p><meta http-equiv="refresh" content="2">',
    ),
  );
});

async function tokenRequest(fields) {
  const response = await fetch(`${LOGIN}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...fields }).toString(),
  });
  const body = await response.json();
  if (!response.ok)
    throw new Error(`${body.error}: ${String(body.error_description).split('\n')[0]}`);
  return body;
}

async function signIn(title, text, scope) {
  const verifier = base64url(randomBytes(48));
  const state = base64url(randomBytes(24));
  const link = `${LOGIN}/authorize?${new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT,
    response_mode: 'query',
    scope,
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  })}`;
  console.log(`\n→ ${title}: open ${REDIRECT} in the browser profile with your personal accounts`);
  const code = await new Promise((resolve, reject) => {
    step = { title, text, state, link: link.replace(/&/g, '&amp;'), resolve, reject };
  });
  const tokens = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    scope,
  });
  const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());
  const address = claims.email ?? claims.preferred_username ?? '';
  console.log(`  signed in as ${mask(address)}`);
  return { address, scope, granted: tokens.scope, tokens, sub: claims.sub };
}

// ── Graph ──────────────────────────────────────────────────────────────────────────────────────

/** A request as `who`; answers `{ status, body, headers }` and throws only when nothing answered. */
async function graph(who, method, path, { body, headers = {}, raw = false } = {}) {
  const url = path.startsWith('http') ? path : `${GRAPH}${path}`;
  const json = body !== undefined && !(body instanceof Uint8Array);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${who.tokens.access_token}`,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: json ? JSON.stringify(body) : body }),
    });
    if ((response.status === 429 || response.status === 503) && attempt < 4) {
      await response.arrayBuffer();
      const seconds = Number(response.headers.get('retry-after') ?? 2 ** attempt);
      console.log(`           (OneDrive asks to wait ${seconds} s)`);
      await wait(seconds * 1000);
      continue;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (raw) return { status: response.status, body: bytes, headers: response.headers };
    const text = Buffer.from(bytes).toString();
    let parsed = null;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      // Not JSON: the status says enough.
    }
    return { status: response.status, body: parsed, headers: response.headers };
  }
}

const said = ({ status, body }) => `${status}${body?.error ? ` ${body.error.code}` : ''}`;

async function must(promise, what) {
  const answer = await promise;
  if (answer.status >= 300) {
    const message = answer.body?.error?.message ?? '';
    throw new Error(`${what}: ${said(answer)} ${message}`.trim());
  }
  return answer.body;
}

const text = (value) => new TextEncoder().encode(value);
const put = (who, base, content, tag) =>
  graph(who, 'PUT', `${base}/content`, {
    body: content,
    headers: { 'Content-Type': 'application/octet-stream', ...(tag ? { 'If-Match': tag } : {}) },
  });
/** The stable content of a file (the download address is another host, reached by a redirect). */
const readText = async (who, base) =>
  Buffer.from((await graph(who, 'GET', `${base}/content`, { raw: true })).body).toString();

/** Two writes against the same tag at once, `RACES` times: how often both were accepted. */
async function race(first, second, base, tagName) {
  let both = 0;
  let one = 0;
  let none = 0;
  const statuses = new Set();
  for (let round = 0; round < RACES; round++) {
    const now = await must(graph(first, 'GET', base), 'reading the file');
    const answers = await Promise.all([
      put(first, base, text(`race ${round} first ${randomBytes(4).toString('hex')}`), now[tagName]),
      put(
        second,
        base,
        text(`race ${round} other ${randomBytes(4).toString('hex')}`),
        now[tagName],
      ),
    ]);
    const accepted = answers.filter((answer) => answer.status < 300).length;
    for (const answer of answers) statuses.add(said(answer));
    if (accepted === 2) both++;
    else if (accepted === 1) one++;
    else none++;
  }
  return [
    one === RACES ? 'YES' : 'NO',
    `${RACES} races: one accepted ${one}, BOTH accepted ${both}, none ${none} (${[...statuses].join(', ')})`,
  ];
}

// ── The check ──────────────────────────────────────────────────────────────────────────────────

async function run() {
  const owner = await signIn(
    'Step 1 of 2: the owner',
    'Sign in with the personal Microsoft account that will own the test space.',
    NARROW,
  );
  let member = await signIn(
    'Step 2 of 2: the member',
    'Now the second personal account (choose “Use another account”).',
    NARROW,
  );
  if (member.sub === owner.sub)
    throw new Error('Both sign-ins used the same account: run it again with two accounts.');

  console.log('\nSign-in');
  note('Permissions granted to the owner', 'INFO', owner.granted);
  await ask('A refresh token renews the sign-in, and is replaced each time', async () => {
    const next = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: owner.tokens.refresh_token,
      scope: NARROW,
    });
    const replaced = next.refresh_token && next.refresh_token !== owner.tokens.refresh_token;
    owner.tokens = { ...owner.tokens, ...next };
    return [replaced ? 'YES' : 'NO', `the new access token lasts ${next.expires_in} s`];
  });

  const drive = await must(graph(owner, 'GET', '/me/drive'), "the owner's OneDrive");
  note('The owner has a personal OneDrive', drive.driveType === 'personal' ? 'YES' : 'NO');
  const folder = await must(
    graph(owner, 'POST', '/me/drive/root/children', {
      body: {
        name: `Flint check ${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      },
    }),
    'making the test folder',
  );

  try {
    const make = (name, type) =>
      must(
        graph(owner, 'PUT', `/me/drive/items/${folder.id}:/${name}:/content`, {
          body: text('version 1'),
          headers: { 'Content-Type': type },
        }),
        `making ${name}`,
      );
    const space = await make('Unicorn.flintspace', 'application/vnd.flintnotes.space');
    const files = await make('Unicorn.flintfiles', 'application/vnd.flintnotes.space-files');
    const spaceBase = `/drives/${drive.id}/items/${space.id}`;
    const filesBase = `/drives/${drive.id}/items/${files.id}`;

    console.log('\nWriting (1: If-Match)');
    note(
      "The file keeps Flint's type",
      space.file?.mimeType === 'application/vnd.flintnotes.space' ? 'YES' : 'NO',
      `mimeType ${space.file?.mimeType}; hashes ${Object.keys(space.file?.hashes ?? {}).join(', ')}`,
    );
    for (const tagName of ['eTag', 'cTag'])
      await ask(`A write with an old ${tagName} is refused`, async () => {
        const before = await must(graph(owner, 'GET', spaceBase), 'reading');
        const good = await put(owner, spaceBase, text(`good ${tagName}`), before[tagName]);
        const stale = await put(owner, spaceBase, text(`STALE ${tagName}`), before[tagName]);
        const kept = (await readText(owner, spaceBase)) === `good ${tagName}`;
        return [
          good.status < 300 && stale.status === 412 && kept ? 'YES' : 'NO',
          `current tag: ${said(good)}; old tag: ${said(stale)}; the good content ${kept ? 'stayed' : 'was REPLACED'}`,
        ];
      });
    // Side by side, each on its own file.
    await Promise.all(
      [
        ['eTag', spaceBase],
        ['cTag', filesBase],
      ].map(([tagName, base]) =>
        ask(`Two writes at once from one account: only one wins (${tagName})`, () =>
          race(owner, owner, base, tagName),
        ),
      ),
    );
    await ask('A 12 MB file goes up in one request', async () => {
      const answer = await put(owner, filesBase, new Uint8Array(randomBytes(12 * 1024 * 1024)));
      return [answer.status < 300 ? 'YES' : 'NO', said(answer)];
    });

    console.log('\nVersions (1: the check after writing)');
    await ask('Old versions can be listed and read back', async () => {
      const contents = ['one', 'two', 'three'].map((word) => `history ${word}`);
      for (const content of contents) await must(put(owner, spaceBase, text(content)), 'writing');
      const versions =
        (await must(graph(owner, 'GET', `${spaceBase}/versions`), 'listing')).value ?? [];
      const newest = versions[0] ?? {};
      const read = [];
      for (const version of versions.slice(0, 3)) {
        const answer = await graph(
          owner,
          'GET',
          `${spaceBase}/versions/${encodeURIComponent(version.id)}/content`,
          { raw: true },
        );
        read.push(
          answer.status < 300 ? Buffer.from(answer.body).toString().slice(0, 24) : answer.status,
        );
      }
      const now = await must(graph(owner, 'GET', spaceBase), 'reading');
      return [
        read[1] === 'history two' ? 'YES' : 'NO',
        `${versions.length} listed; newest first: ${read.join(' | ')}; a version has ${Object.keys(newest).join(', ')}; newest id ${newest.id}, the file's eTag ${now.eTag}, cTag ${now.cTag}`,
      ];
    });

    console.log('\nSharing (2: tags, 5: the join link)');
    let permission = null;
    await ask('Sharing a file leaves its eTag and cTag alone', async () => {
      const before = await must(graph(owner, 'GET', spaceBase), 'reading');
      const invite = (base) =>
        must(
          graph(owner, 'POST', `${base}/invite`, {
            body: {
              recipients: [{ email: member.address }],
              requireSignIn: true,
              sendInvitation: false,
              roles: ['write'],
            },
          }),
          'inviting',
        );
      permission = (await invite(spaceBase)).value?.[0] ?? null;
      await invite(filesBase);
      const after = await must(graph(owner, 'GET', spaceBase), 'reading');
      const same = (tag) => (before[tag] === after[tag] ? 'same' : 'CHANGED');
      return [
        same('eTag') === 'same' && same('cTag') === 'same' ? 'YES' : 'NO',
        `eTag ${same('eTag')}, cTag ${same('cTag')}`,
      ];
    });
    await ask('The invite answers with a sharing link', () => [
      permission?.link?.webUrl ? 'YES' : 'NO',
      `the permission has: ${Object.keys(permission ?? {}).join(', ')}; roles ${permission?.roles}; link ${permission?.link?.webUrl ? new URL(permission.link.webUrl).host : 'none'}`,
    ]);

    // The first file by its address alone, the second through its link: which one opens it?
    const asMember = async (label) => {
      await ask(`${label}: the member opens the file by drive and item ID, no link`, async () => {
        const answer = await graph(member, 'GET', spaceBase);
        return [answer.status === 200 ? 'YES' : 'NO', said(answer)];
      });
      await ask(`${label}: the member opens the other file through its web address`, async () => {
        const item = await must(graph(owner, 'GET', filesBase), 'reading');
        const granted = await must(graph(owner, 'GET', `${filesBase}/permissions`), 'listing');
        const link =
          granted.value?.find((each) => each.link?.webUrl)?.link.webUrl ?? item.webUrl ?? '';
        const answer = await graph(member, 'GET', `/shares/u!${base64url(link)}/driveItem`, {
          headers: { Prefer: 'redeemSharingLink' },
        });
        const then = await graph(member, 'GET', filesBase);
        return [
          answer.status === 200 ? 'YES' : 'NO',
          `${new URL(link).host}, ${link.length} characters: ${said(answer)}; by ID afterwards: ${said(then)}`,
        ];
      });
    };
    await asMember('Files.ReadWrite');
    let opened = (await graph(member, 'GET', spaceBase)).status === 200;
    note('4: Files.ReadWrite is enough to open a shared file', opened ? 'YES' : 'NO');
    if (!opened) {
      member = await signIn(
        'One more: the member again',
        'The narrow permission wasn’t enough. Sign in with the second account once more, with the wider one.',
        WIDE,
      );
      await asMember('Files.ReadWrite.All');
      opened = (await graph(member, 'GET', spaceBase)).status === 200;
    }

    if (opened) {
      console.log('\nThe member (1 and 3)');
      await ask('The member reads and writes; an old tag is refused', async () => {
        const before = await must(graph(member, 'GET', spaceBase), 'reading');
        const content = await readText(member, spaceBase);
        const good = await put(member, spaceBase, text('from the member'), before.eTag);
        const stale = await put(member, spaceBase, text('STALE from the member'), before.eTag);
        return [
          content !== '' && good.status < 300 && stale.status === 412 ? 'YES' : 'NO',
          `read ${content.length} characters; write ${said(good)}; old tag ${said(stale)}`,
        ];
      });
      await ask('Owner and member write at once: only one wins (eTag)', () =>
        race(owner, member, spaceBase, 'eTag'),
      );
      await ask('Both accounts see the same tags', async () => {
        const mine = await must(graph(owner, 'GET', spaceBase), 'reading');
        const theirs = await must(graph(member, 'GET', spaceBase), 'reading');
        const same = mine.eTag === theirs.eTag && mine.cTag === theirs.cTag;
        return [same ? 'YES' : 'NO', `${short(mine.eTag)} and ${short(theirs.eTag)}`];
      });
      await ask('The member lists and reads old versions', async () => {
        const answer = await graph(member, 'GET', `${spaceBase}/versions`);
        const older = answer.body?.value?.[1];
        const read = older
          ? await graph(member, 'GET', `${spaceBase}/versions/${older.id}/content`, { raw: true })
          : null;
        return [
          read && read.status < 300 ? 'YES' : 'NO',
          `list ${said(answer)}, read ${read?.status ?? 'nothing to read'}`,
        ];
      });
      for (const [what, path] of [
        ["the owner's whole drive", `/drives/${drive.id}/root/delta?token=latest`],
        ['the shared file', `${spaceBase}/delta?token=latest`],
      ])
        await ask(`3: the member gets a change feed for ${what}`, async () => {
          const answer = await graph(member, 'GET', path);
          return [answer.status === 200 ? 'YES' : 'NO', said(answer)];
        });
      await ask('3: asking with If-None-Match answers 304 when nothing changed', async () => {
        const now = await must(graph(member, 'GET', spaceBase), 'reading');
        const answer = await graph(member, 'GET', spaceBase, {
          headers: { 'If-None-Match': now.eTag },
        });
        return [answer.status === 304 ? 'YES' : 'NO', said(answer)];
      });
      await ask("The owner's change feed shows the member's write", async () => {
        const start = await must(
          graph(owner, 'GET', '/me/drive/root/delta?token=latest'),
          'starting the feed',
        );
        await must(put(member, spaceBase, text(`feed ${Date.now()}`)), 'writing');
        const wrote = Date.now();
        while (Date.now() - wrote < 30_000) {
          const changes = await must(graph(owner, 'GET', start['@odata.deltaLink']), 'the feed');
          if (changes.value?.some((each) => each.id === space.id))
            return ['YES', `after ${((Date.now() - wrote) / 1000).toFixed(1)} s`];
          await wait(1000);
        }
        return ['NO', 'not within 30 s'];
      });
      await ask("The member sees the owner's write", async () => {
        const wrote = await must(put(owner, spaceBase, text(`seen ${Date.now()}`)), 'writing');
        const from = Date.now();
        while (Date.now() - from < 30_000) {
          const now = await must(graph(member, 'GET', spaceBase), 'reading');
          if (now.cTag === wrote.cTag)
            return ['YES', `after ${((Date.now() - from) / 1000).toFixed(1)} s`];
          await wait(1000);
        }
        return ['NO', 'not within 30 s'];
      });
    }

    console.log('\nPeople and marks');
    for (const [name, who] of [
      ['owner', owner],
      ['member', member],
    ])
      await ask(`The ${name} can list who has the file, with addresses`, async () => {
        const answer = await graph(who, 'GET', `${spaceBase}/permissions`);
        const people = answer.body?.value ?? [];
        const seen = JSON.stringify(people).toLowerCase();
        const both = [owner, member].filter((each) => seen.includes(each.address.toLowerCase()));
        const shapes = people.map(
          (each) =>
            `${each.roles}: ${Object.keys(each.grantedToV2 ?? {}).join('+') || '-'}${each.invitation ? '+invitation' : ''}${each.link ? '+link' : ''}`,
        );
        return [
          both.length === 2 ? 'YES' : 'NO',
          `${said(answer)}; ${both.length} of 2 addresses; ${shapes.join('; ')}`,
        ];
      });
    await ask('A description (to mark a file as Flint’s) is kept, and moves the tags', async () => {
      const before = await must(graph(owner, 'GET', filesBase), 'reading');
      await must(
        graph(owner, 'PATCH', filesBase, { body: { description: 'flint space s-1' } }),
        'marking',
      );
      const after = await must(graph(owner, 'GET', filesBase), 'reading');
      return [
        after.description === 'flint space s-1' ? 'YES' : 'NO',
        `eTag ${before.eTag === after.eTag ? 'same' : 'changed'}, cTag ${before.cTag === after.cTag ? 'same' : 'changed'}`,
      ];
    });
    await ask('Inviting an address with no Microsoft account is refused', async () => {
      const nobody = `flint-check-${randomBytes(10).toString('hex')}@outlook.com`;
      const answer = await graph(owner, 'POST', `${filesBase}/invite`, {
        body: {
          recipients: [{ email: nobody }],
          requireSignIn: true,
          sendInvitation: false,
          roles: ['write'],
        },
      });
      return [answer.status >= 400 ? 'YES' : 'NO', said(answer)];
    });
    await ask('Removing the member closes the file to them', async () => {
      if (!permission) return ['NO', 'the invite never worked'];
      const removed = await graph(owner, 'DELETE', `${spaceBase}/permissions/${permission.id}`);
      const from = Date.now();
      let answer = await graph(member, 'GET', spaceBase);
      while (answer.status === 200 && Date.now() - from < 30_000) {
        await wait(1000);
        answer = await graph(member, 'GET', spaceBase);
      }
      return [
        answer.status >= 400 ? 'YES' : 'NO',
        `removing ${said(removed)}; the member then gets ${said(answer)} after ${((Date.now() - from) / 1000).toFixed(1)} s`,
      ];
    });
  } finally {
    const gone = await graph(owner, 'DELETE', `/me/drive/items/${folder.id}`).catch(() => null);
    console.log(
      gone?.status === 204
        ? `\nThe test folder “${folder.name}” is in the owner's recycle bin.`
        : `\nThe test folder “${folder.name}” could NOT be removed (${gone ? said(gone) : 'no answer'}): delete it by hand.`,
    );
  }
}

server.on('error', (error) => {
  console.error(`Can't listen on ${REDIRECT}: ${error.message}`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', async () => {
  try {
    await run();
  } catch (error) {
    console.error(`\nStopped: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
  finished = true;
  if (out) await writeFile(out, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\nFinished: ${results.length} answers${out ? `, also in ${out}` : ''}.`);
  // The browser's page asks once more, says Done, and the check ends.
  setTimeout(() => {
    server.close();
    server.closeAllConnections();
  }, 5000);
});
