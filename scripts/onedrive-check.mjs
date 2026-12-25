/**
 * R-S4 (docs/06 §8, D-190 Q17, Q27): what OneDrive really does, checked with two personal Microsoft
 * accounts before the space store for it is built (S5). Run it, open the address it prints in the
 * browser profile with the personal accounts, and sign in twice: the owner, then the member.
 *
 *   node scripts/onedrive-check.mjs [--gap | --own [--outside | --names]] [--out <results.json>]
 *
 * `--gap`: only the write gap, closer: many races between the two accounts, and whether a write that
 * was accepted and then replaced can still be read back from the file's versions.
 *
 * `--own` (D-197): one account and one sign-in, asking only for Flint's own folder
 * (`Files.ReadWrite.AppFolder`): whether that is enough for personal sync; `--outside`: only what
 * it reaches outside that folder; `--names`: names, version numbers and marks, as the client needs them.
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
const OWN = 'openid email offline_access Files.ReadWrite.AppFolder';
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

// ── The write gap (--gap) ──────────────────────────────────────────────────────────────────────

const GAP_FILES = 5;
const GAP_ROUNDS = 14;

/** An ID's shape, without the ID: `h` a hex digit, `a` another letter or digit. */
const shape = (id) =>
  String(id)
    .replace(/[0-9a-f]/gi, 'h')
    .replace(/[g-z]/gi, (letter) => (letter === 'h' ? 'h' : 'a'))
    .replace(/(.)\1{2,}/g, (run, one) => `${one}{${run.length}}`);

/** Every version still stored, newest first: its ID and content (the newest is the file itself). */
async function history(who, base, most) {
  const listed = (await must(graph(who, 'GET', `${base}/versions`), 'listing')).value ?? [];
  return Promise.all(
    listed.slice(0, most).map(async (version, index) => {
      if (index === 0) return { id: version.id, content: await readText(who, base) };
      const path = `${base}/versions/${encodeURIComponent(version.id)}/content`;
      const answer = await graph(who, 'GET', path, { raw: true });
      return {
        id: version.id,
        content: answer.status < 300 ? Buffer.from(answer.body).toString() : `(${answer.status})`,
      };
    }),
  );
}

async function gapCheck(owner, member, drive, folder) {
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
  const bases = [];
  for (let index = 0; index < GAP_FILES; index++) {
    const file = await must(
      put(owner, `/me/drive/items/${folder.id}:/Race ${index + 1}.flintspace:`, text('start')),
      'making a file',
    );
    bases.push(`/drives/${drive.id}/items/${file.id}`);
    if (index === 0)
      note('The IDs a join link would carry', 'INFO', `${shape(drive.id)} and ${shape(file.id)}`);
  }
  await Promise.all(bases.map(invite));

  await ask('A version’s ID follows the eTag or the cTag', async () => {
    const base = bases[0];
    const seen = [];
    const look = async (what) => {
      const now = await must(graph(owner, 'GET', base), 'reading');
      const versions = (await must(graph(owner, 'GET', `${base}/versions`), 'listing')).value;
      const number = (tag) => /,(\d+)"?$/.exec(tag)?.[1] ?? short(tag);
      seen.push(
        `${what}: version ${versions?.[0]?.id} of ${versions?.length}, eTag ${number(now.eTag)}, cTag ${number(now.cTag)}`,
      );
    };
    await look('new');
    await must(put(owner, base, text('second')), 'writing');
    await look('written');
    await must(graph(owner, 'PATCH', base, { body: { description: 'mark' } }), 'marking');
    await look('marked');
    await must(put(member, base, text('third')), 'writing');
    await look('written by the member');
    return ['INFO', seen.join('; ')];
  });

  const doubles = [];
  let rounds = 0;
  const statuses = {};
  await ask('Accepted writes that were replaced are still among the versions', async () => {
    await Promise.all(
      bases.map(async (base, index) => {
        for (let round = 0; round < GAP_ROUNDS; round++) {
          const before = await must(graph(owner, 'GET', base), 'reading');
          const contents = ['owner', 'member'].map(
            (name) => `${name} ${index}.${round} ${randomBytes(4).toString('hex')}`,
          );
          const answers = await Promise.all([
            put(owner, base, text(contents[0]), before.eTag),
            put(member, base, text(contents[1]), before.eTag),
          ]);
          rounds++;
          for (const answer of answers) statuses[said(answer)] = (statuses[said(answer)] ?? 0) + 1;
          if (!answers.every((answer) => answer.status < 300)) continue;
          const versions = await history(owner, base, 5);
          const found = contents.map((content) => versions.findIndex((v) => v.content === content));
          doubles.push({ found, tags: answers.map((answer) => answer.body.eTag), versions });
        }
      }),
    );
    const kept = doubles.filter((each) => each.found.every((at) => at >= 0)).length;
    return [
      doubles.length === 0 ? 'UNSEEN' : kept === doubles.length ? 'YES' : 'NO',
      `${rounds} races, both accepted in ${doubles.length}, both contents readable afterwards in ${kept} (${Object.entries(
        statuses,
      )
        .map(([status, count]) => `${status} ×${count}`)
        .join(', ')})`,
    ];
  });
  for (const { found, tags, versions } of doubles.slice(0, 6))
    note(
      'A race with both accepted',
      'INFO',
      `owner at ${found[0]}, member at ${found[1]} (0 is the file now); tags ${tags.map((tag) => String(tag).split(',').pop().replace('"', '')).join(' and ')}; versions ${versions.map((v) => `${v.id} "${v.content.slice(0, 11)}"`).join(', ')}`,
    );

  for (const [what, path] of [
    ["the owner's whole drive", `/drives/${drive.id}/root/delta`],
    ['one shared file', `${bases[0]}/delta`],
  ])
    await ask(`The member's change feed for ${what} shows a write of the owner`, async () => {
      const start = await must(graph(member, 'GET', `${path}?token=latest`), 'starting the feed');
      await must(put(owner, bases[0], text(`feed ${Date.now()}`)), 'writing');
      const from = Date.now();
      const id = bases[0].split('/').pop();
      while (Date.now() - from < 20_000) {
        const changes = await must(graph(member, 'GET', start['@odata.deltaLink']), 'the feed');
        const items = changes.value ?? [];
        if (items.some((each) => each.id === id))
          return [
            'YES',
            `after ${((Date.now() - from) / 1000).toFixed(1)} s, ${items.length} item(s) in the answer`,
          ];
        await wait(1000);
      }
      return ['NO', 'not within 20 s'];
    });
  await ask('The member sees the description, and addresses sit in the permission', async () => {
    const item = await must(graph(member, 'GET', bases[0]), 'reading');
    const people = await must(graph(member, 'GET', `${bases[0]}/permissions`), 'listing');
    const user = people.value?.[0]?.grantedToV2?.siteUser ?? {};
    return [item.description === 'mark' ? 'YES' : 'NO', `siteUser has ${Object.keys(user)}`];
  });
  await ask('The owner’s recycle bin closes the file to the member', async () => {
    const last = bases[bases.length - 1];
    await graph(owner, 'DELETE', last);
    const answer = await graph(member, 'GET', last);
    return [answer.status >= 400 ? 'YES' : 'NO', said(answer)];
  });
}

// ── The check ──────────────────────────────────────────────────────────────────────────────────

// ── Only Flint's own folder (--own) ────────────────────────────────────────────────────────────

/**
 * What the client for personal sync is built on and Microsoft doesn't document (`--own --names`):
 * what a rename does to the tags and versions, names that are taken or unusual, a mark set while a
 * file is made, bringing a file back when its name is taken. Works with the wider access too.
 */
async function names(who, own) {
  const number = (tag) => /,(\d+)"?$/.exec(tag ?? '')?.[1] ?? '?';
  const folder = await must(
    graph(who, 'POST', `/me/drive/items/${own.id}/children`, {
      body: {
        name: `Flint check ${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      },
    }),
    'making the test folder',
  );
  const inside = `/me/drive/items/${folder.id}`;
  const at = (item) => `/me/drive/items/${item.id}`;
  const create = (name, content, behavior, parent = inside) =>
    graph(
      who,
      'PUT',
      `${parent}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=${behavior}`,
      { body: text(content), headers: { 'Content-Type': 'application/octet-stream' } },
    );
  const state = async (item) => {
    const now = await must(graph(who, 'GET', at(item)), 'reading');
    const versions = (await must(graph(who, 'GET', `${at(item)}/versions`), 'listing')).value ?? [];
    return `eTag ${number(now.eTag)}, cTag ${number(now.cTag)}, versions ${versions.map((each) => each.id).join(' ')}`;
  };
  try {
    console.log('\nNumbers');
    const list = await must(create('Groceries.md', 'one', 'fail'), 'making a file');
    await ask('What each change does to the tags and versions', async () => {
      const seen = [`made: ${await state(list)}`];
      await must(graph(who, 'PATCH', at(list), { body: { description: 'list l-1' } }), 'marking');
      seen.push(`marked: ${await state(list)}`);
      await must(graph(who, 'PATCH', at(list), { body: { name: 'Shopping.md' } }), 'renaming');
      seen.push(`renamed: ${await state(list)}`);
      await must(put(who, at(list), text('two')), 'writing');
      seen.push(`written: ${await state(list)}`);
      return ['INFO', seen.join('; ')];
    });
    await ask('A new version is listed right after its write (10 writes)', async () => {
      let late = 0;
      for (let index = 0; index < 10; index++) {
        const written = await must(put(who, at(list), text(`write ${index}`)), 'writing');
        const listed = await must(graph(who, 'GET', `${at(list)}/versions`), 'listing');
        if (listed.value?.[0]?.id !== `${number(written.eTag)}.0`) late++;
      }
      return [late === 0 ? 'YES' : 'NO', `${late} of 10 late`];
    });

    console.log('\nNames');
    const other = await must(create('Trip.md', 'trip', 'fail'), 'making another');
    await ask('Making a file with a taken name, told to fail', async () => [
      'INFO',
      said(await create('trip.md', 'x', 'fail')),
    ]);
    await ask('Making a file with a taken name, told to rename', async () => {
      const answer = await create('Trip.md', 'x', 'rename');
      return ['INFO', `${said(answer)}: “${answer.body?.name}”`];
    });
    await ask('Two files made with one name at once, told to fail', async () => {
      const both = await Promise.all(
        ['a', 'b'].map((content) => create('groups.json', content, 'fail')),
      );
      const same = both[0].body?.id !== undefined && both[0].body.id === both[1].body?.id;
      return ['INFO', `${both.map(said).join(' and ')}${same ? ', the same file' : ''}`];
    });
    await ask('Renaming to a taken name', async () => {
      const answer = await graph(who, 'PATCH', at(other), { body: { name: 'shopping.md' } });
      return ['INFO', `${said(answer)}${answer.body?.name ? `: “${answer.body.name}”` : ''}`];
    });
    await ask('Changing only the case of a name', async () => {
      const answer = await graph(who, 'PATCH', at(other), { body: { name: 'TRIP.md' } });
      return [answer.body?.name === 'TRIP.md' ? 'YES' : 'NO', said(answer)];
    });
    for (const name of [
      'A#1 100% + & (x), it’s ქართული.md',
      'Ends with a dot..md',
      '.starts with a dot.md',
      `${'long '.repeat(40)}name.md`,
    ])
      await ask(`The name “${name.slice(0, 40)}” is kept`, async () => {
        const answer = await create(name, 'x', 'fail');
        return [
          answer.body?.name === name ? 'YES' : 'NO',
          `${said(answer)}: “${String(answer.body?.name).slice(0, 60)}”`,
        ];
      });
    await ask('A folder “.flint-sync”, and a file in it', async () => {
      const made = await graph(who, 'POST', `${inside}/children`, {
        body: { name: '.flint-sync', folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
      });
      if (made.status >= 300) return ['NO', said(made)];
      const again = await graph(who, 'POST', `${inside}/children`, {
        body: { name: '.flint-sync', folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
      });
      const file = await create('items.json', '{}', 'fail', at(made.body));
      return [
        made.body.name === '.flint-sync' && file.status < 300 ? 'YES' : 'NO',
        `${said(made)}, its file ${said(file)}, made again ${said(again)}`,
      ];
    });

    console.log('\nMade with its mark');
    await ask('An upload session takes the mark with the content', async () => {
      const begun = await graph(
        who,
        'POST',
        `${inside}:/${encodeURIComponent('Marked.md')}:/createUploadSession`,
        {
          body: {
            item: { '@microsoft.graph.conflictBehavior': 'rename', description: 'list l-2' },
          },
        },
      );
      if (!begun.body?.uploadUrl)
        return ['NO', `${said(begun)} ${begun.body?.error?.message ?? ''}`];
      const content = text('- [ ] marked\n');
      // The upload address carries its own permission: never the account's token to another host.
      const sent = await fetch(begun.body.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Range': `bytes 0-${content.length - 1}/${content.length}` },
        body: content,
      });
      const made = await sent.json().catch(() => null);
      if (!made?.id) return ['NO', `begun ${said(begun)}, sent ${sent.status}`];
      const now = await must(graph(who, 'GET', at(made)), 'reading');
      return [
        now.description === 'list l-2' ? 'YES' : 'NO',
        `${sent.status}; ${await state(made)}; host ${new URL(begun.body.uploadUrl).host.replace(/^[^.]+/, '…')}`,
      ];
    });

    console.log('\nBack from the recycle bin');
    await ask('Its name taken meanwhile by another file', async () => {
      const first = await graph(who, 'GET', `${inside}/delta?token=latest`);
      await must(graph(who, 'DELETE', at(list)), 'deleting');
      const seen = await graph(who, 'GET', first.body?.['@odata.deltaLink']);
      const entry = (seen.body?.value ?? []).find((each) => each.id === list.id);
      await must(create('Shopping.md', 'another', 'fail'), 'taking the name');
      const back = await graph(who, 'POST', `${at(list)}/restore`, { body: {} });
      const now = await graph(who, 'GET', at(list));
      return [
        'INFO',
        `${said(back)}, now “${now.body?.name ?? said(now)}”, mark ${now.body?.description === 'list l-1' ? 'kept' : 'lost'}, ${now.status < 300 ? await state(list) : ''}; the delete in the feed: ${entry ? (entry.deleted ? 'told' : 'without its mark') : 'not at once'}`,
      ];
    });
    await ask('Restoring a file that isn’t deleted', async () => [
      'INFO',
      said(await graph(who, 'POST', `${at(other)}/restore`, { body: {} })),
    ]);
  } finally {
    const gone = await graph(who, 'DELETE', inside).catch(() => null);
    console.log(
      gone?.status === 204
        ? `\nThe test folder “${folder.name}” is in the recycle bin.`
        : `\nThe test folder “${folder.name}” could NOT be removed (${gone ? said(gone) : 'no answer'}): delete it by hand.`,
    );
  }
}

/**
 * What the narrow access reaches outside the app's folder. Nothing of the account's own is
 * downloaded, changed or shown: items are only counted, a file's content is asked for without
 * following the download link, and the one file written there is the check's own, removed at once.
 */
async function outside(who, own) {
  let others = [];
  await ask('The top of the OneDrive lists nothing of the account’s own', async () => {
    const root = await graph(who, 'GET', '/me/drive/root?$select=id,folder');
    const listed = await graph(
      who,
      'GET',
      '/me/drive/root/children?$select=id,folder,file,specialFolder&$top=200',
    );
    const all = listed.body?.value ?? [];
    others = all.filter((each) => each.id !== own.id && each.id !== own.parentReference?.id);
    return [
      others.length === 0 ? 'YES' : 'NO',
      `${said(listed)}; ${all.length} listed, ${others.length} besides the app’s own; the folder says it holds ${root.body?.folder?.childCount ?? '?'}`,
    ];
  });
  await ask('The content of a file outside is refused', async () => {
    const file = others.find((each) => each.file);
    if (!file) return ['INFO', 'no file outside was listed, so none could be asked for'];
    const response = await fetch(`${GRAPH}/me/drive/items/${file.id}/content`, {
      headers: { Authorization: `Bearer ${who.tokens.access_token}` },
      redirect: 'manual',
    });
    await response.body?.cancel();
    return [response.status >= 400 ? 'YES' : 'NO', String(response.status)];
  });
  await ask('Writing outside is refused', async () => {
    const name = `flint-check-${randomBytes(6).toString('hex')}.txt`;
    const answer = await put(who, `/me/drive/root:/${name}:`, text('Flint check: safe to delete'));
    if (answer.status >= 300) return ['YES', said(answer)];
    const gone = await graph(who, 'DELETE', `/me/drive/items/${answer.body.id}`);
    return [
      'NO',
      `${said(answer)}; removed again: ${said(gone)}${gone.status === 204 ? '' : `, delete ${name} by hand`}`,
    ];
  });
}

/**
 * D-197 Q3: whether `Files.ReadWrite.AppFolder` is enough for personal sync (your own lists): one
 * account, everything a provider has to do for it (`packages/core/src/sync/drive.ts`), in a folder
 * of its own inside the app's folder.
 */
async function ownCheck() {
  const who = await signIn(
    'Sign in: Flint’s own folder',
    'Sign in with the account to check. Microsoft asks for access to one folder of Flint’s only.',
    OWN,
  );
  const files = (scope) =>
    String(scope ?? '')
      .split(' ')
      .filter((one) => /files/i.test(one))
      .join(' ') || 'nothing for files';
  note('What Microsoft granted', 'INFO', files(who.granted));
  // An account that gave Flint the wider access before gets both back: it would prove nothing.
  const naming = process.argv.includes('--names');
  if (!naming && /files\.readwrite(?!\.appfolder)/i.test(who.granted ?? ''))
    throw new Error(
      'this account already gave Flint the wider access, so the narrow one can’t be checked with it. Remove Flint at https://account.live.com/consent/Manage and run this again.',
    );

  console.log('\nThe folder, and nothing else');
  const own = await must(graph(who, 'GET', '/me/drive/special/approot'), 'opening the app folder');
  note('The app’s folder opens', 'YES', `“${own.name}”, in “${own.parentReference?.name ?? '?'}”`);
  if (naming) return names(who, own);
  await outside(who, own);
  if (process.argv.includes('--outside')) return;

  const folder = await must(
    graph(who, 'POST', `/me/drive/items/${own.id}/children`, {
      body: {
        name: `Flint check ${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      },
    }),
    'making the test folder',
  );
  const inside = `/me/drive/items/${folder.id}`;
  const at = (item) => `/me/drive/items/${item.id}`;
  const make = (name, content) =>
    must(put(who, `${inside}:/${encodeURIComponent(name)}:`, content), `making ${name}`);
  try {
    console.log('\nFiles');
    const list = await make('Groceries.md', text('- [ ] milk\n'));
    const drive = list.parentReference?.driveId;
    note(
      'A new file, and what identifies its content',
      'INFO',
      `hashes: ${Object.keys(list.file?.hashes ?? {}).join(', ') || 'none'}; drive ID ${drive ? 'given' : 'missing'}`,
    );
    await ask('A file is reachable by its drive and ID', async () => {
      const answer = await graph(who, 'GET', `/drives/${drive}/items/${list.id}`);
      return [answer.status === 200 ? 'YES' : 'NO', said(answer)];
    });
    await ask('A 6 MB file goes up in one request and comes back whole', async () => {
      const big = randomBytes(6 * 1024 * 1024);
      const made = await make('photo.jpg', big);
      const back = await graph(who, 'GET', `${at(made)}/content`, { raw: true });
      return [
        Buffer.from(back.body).equals(big) ? 'YES' : 'NO',
        `${said(back)}, ${back.body.length} bytes`,
      ];
    });
    await ask('A description (which list a file is) is kept', async () => {
      const answer = await graph(who, 'PATCH', at(list), { body: { description: 'list l-1' } });
      const now = await must(graph(who, 'GET', at(list)), 'reading');
      return [now.description === 'list l-1' ? 'YES' : 'NO', said(answer)];
    });
    await ask('The folder lists its files with their descriptions', async () => {
      const answer = await graph(
        who,
        'GET',
        `${inside}/children?$select=id,name,description,eTag,file&$top=200`,
      );
      const found = (answer.body?.value ?? []).find((each) => each.id === list.id);
      return [found?.description === 'list l-1' ? 'YES' : 'NO', said(answer)];
    });
    await ask('Renaming', async () => {
      const answer = await graph(who, 'PATCH', at(list), { body: { name: 'Shopping.md' } });
      return [answer.body?.name === 'Shopping.md' ? 'YES' : 'NO', said(answer)];
    });

    console.log('\nVersions');
    const old = (await must(graph(who, 'GET', at(list)), 'reading')).eTag;
    await must(put(who, at(list), text('- [x] milk\n'), old), 'writing over a known version');
    await ask('A write over an outdated version is refused', async () => {
      const answer = await put(who, at(list), text('- [ ] lost\n'), old);
      return [answer.status === 412 ? 'YES' : 'NO', said(answer)];
    });
    await ask('Earlier versions are listed and can be read', async () => {
      const versions = await history(who, at(list), 5);
      return [
        versions.some((each) => each.content === '- [ ] milk\n') ? 'YES' : 'NO',
        `${versions.length} versions`,
      ];
    });

    console.log('\nNoticing changes');
    for (const [name, from] of [
      ['the whole drive', '/me/drive/root'],
      ['the app’s folder', '/me/drive/special/approot'],
      ['a folder inside it', inside],
    ])
      await ask(`A change is noticed by asking about ${name}`, async () => {
        const first = await graph(who, 'GET', `${from}/delta?token=latest`);
        const link = first.body?.['@odata.deltaLink'];
        if (!link) return ['NO', said(first)];
        const start = Date.now();
        await must(put(who, at(list), text(`- [x] milk ${start}\n`)), 'writing');
        for (;;) {
          const next = await graph(who, 'GET', link);
          if ((next.body?.value ?? []).some((each) => each.id === list.id))
            return ['YES', `after ${((Date.now() - start) / 1000).toFixed(1)} s`];
          if (next.status >= 400 || Date.now() - start > 12_000)
            return ['NO', `${said(next)} after ${((Date.now() - start) / 1000).toFixed(1)} s`];
          await wait(1000);
        }
      });

    console.log('\nThe recycle bin');
    const last = await readText(who, at(list));
    await ask('Deleting moves a file to the recycle bin', async () => {
      const answer = await graph(who, 'DELETE', at(list));
      return [answer.status === 204 ? 'YES' : 'NO', said(answer)];
    });
    await ask('A deleted file can still be read by its ID', async () => {
      const facts = await graph(who, 'GET', at(list));
      const content = await graph(who, 'GET', `${at(list)}/content`, { raw: true });
      return [content.status === 200 ? 'YES' : 'NO', `${said(facts)}; content ${content.status}`];
    });
    await ask('Its versions can still be listed', async () => {
      const answer = await graph(who, 'GET', `${at(list)}/versions`);
      return [answer.status === 200 ? 'YES' : 'NO', said(answer)];
    });
    await ask('It can be brought back, with its content and versions', async () => {
      const answer = await graph(who, 'POST', `${at(list)}/restore`, { body: {} });
      if (answer.status >= 300) return ['NO', said(answer)];
      const back = answer.body?.id ? answer.body : list;
      const same = (await readText(who, at(back))) === last;
      const versions = await graph(who, 'GET', `${at(back)}/versions`);
      return [
        same ? 'YES' : 'NO',
        `${said(answer)}; ID ${back.id === list.id ? 'the same' : 'new'}; ${versions.body?.value?.length ?? 0} versions`,
      ];
    });

    console.log('\nStaying signed in');
    const renew = (scope) =>
      tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: who.tokens.refresh_token,
        scope,
      });
    await ask('Renewing the sign-in keeps the narrow access', async () => {
      const next = await renew(OWN);
      return [/files\.readwrite\.appfolder/i.test(next.scope) ? 'YES' : 'NO', files(next.scope)];
    });
    await ask(
      'The wider access without asking again (an account that gave it before)',
      async () => {
        try {
          return ['INFO', `given: ${files((await renew(NARROW)).scope)}`];
        } catch (error) {
          return ['INFO', `refused: ${error instanceof Error ? error.message.slice(0, 120) : ''}`];
        }
      },
    );
  } finally {
    const gone = await graph(who, 'DELETE', inside).catch(() => null);
    console.log(
      gone?.status === 204
        ? `\nThe test folder “${folder.name}” is in the recycle bin; the empty app folder “${own.name}” stays.`
        : `\nThe test folder “${folder.name}” could NOT be removed (${gone ? said(gone) : 'no answer'}): delete it by hand.`,
    );
  }
}

async function run() {
  if (process.argv.includes('--own')) return ownCheck();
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
    if (process.argv.includes('--gap')) {
      console.log('\nThe write gap');
      await gapCheck(owner, member, drive, folder);
      return;
    }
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
