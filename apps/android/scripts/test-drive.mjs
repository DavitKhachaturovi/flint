/**
 * A stand-in for Google Drive on this PC, with a pretend PC that syncs through it (MOB-13), so the
 * phone's real Drive client runs on the emulator without a Google account or the internet. Only a
 * development build talks to it, and only when the bundler was started with FLINT_TEST_DRIVE.
 *
 *   npm run build -w @flint/core
 *   node apps/android/scripts/test-drive.mjs              (port 8791; adb reverse tcp:8791 tcp:8791)
 *   FLINT_TEST_DRIVE=http://localhost:8791/ expo start --dev-client …
 *
 * The pretend PC: GET /pc (its lists), POST /pc/sync, POST /pc/write?id=…&name=… (the text as the
 * body), POST /pc/delete?id=…. Trouble: POST /trouble?status=503 (0: none any more).
 */
/* global Response */
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { GoogleDrive } from '../../../packages/core/dist/google/index.js';
import { emptyState, SyncEngine } from '../../../packages/core/dist/sync/index.js';

const PORT = Number(process.env.PORT ?? 8791);
const files = new Map();
const changes = [];
let trouble = 0;
let asked = 0;

const md5 = (content) => createHash('md5').update(content).digest('hex');
const touched = (file) => {
  file.modifiedTime = new Date().toISOString();
  changes.push(file.id);
};
function put(file, content) {
  file.content = content;
  file.md5Checksum = md5(content);
  file.size = String(content.length);
  file.headRevisionId = randomUUID();
  file.revisions.push({
    id: file.headRevisionId,
    md5Checksum: file.md5Checksum,
    size: file.size,
    modifiedTime: new Date().toISOString(),
    content,
  });
}
function make(metadata, content) {
  const file = {
    id: randomUUID().replaceAll('-', ''),
    trashed: false,
    createdTime: new Date().toISOString(),
    revisions: [],
    ...metadata,
    parents: metadata.parents ?? ['root'],
  };
  if (content) put(file, content);
  files.set(file.id, file);
  touched(file);
  return file;
}
function change(file, metadata, content) {
  const { appProperties, ...rest } = metadata;
  Object.assign(file, rest);
  if (appProperties) file.appProperties = { ...file.appProperties, ...appProperties };
  if (content) put(file, content);
  touched(file);
  return file;
}
/** A file or revision as Google shows it: without what it holds. */
const shown = (file) =>
  Object.fromEntries(
    Object.entries(file).filter(([key]) => key !== 'content' && key !== 'revisions'),
  );

/** The queries Flint's client makes: what is in a folder, and its own folders by mark and name. */
function find(query) {
  const parent = /'([^']+)' in parents/.exec(query)?.[1];
  const mark = /has \{ key='([^']+)' and value='([^']+)' \}/.exec(query);
  const name = / name = '([^']+)'/.exec(query)?.[1];
  const type = /mimeType = '([^']+)'/.exec(query)?.[1];
  return [...files.values()].filter(
    (file) =>
      !file.trashed &&
      (!parent || file.parents.includes(parent)) &&
      (!mark || file.appProperties?.[mark[1]] === mark[2]) &&
      (!name || file.name === name) &&
      (!type || file.mimeType === type),
  );
}

/** @returns {Record<string, unknown>} */
const parsed = (text) => JSON.parse(text.toString('utf8'));

/** `multipart/related`: the metadata, then the bytes. */
function parts(type, body) {
  const boundary = Buffer.from(`--${/boundary=(.+)$/.exec(type)[1]}`);
  const first = body.indexOf('\r\n\r\n') + 4;
  const second = body.indexOf(boundary, first);
  const start = body.indexOf('\r\n\r\n', second) + 4;
  return {
    metadata: parsed(body.subarray(first, second - 2)),
    content: Buffer.from(body.subarray(start, body.lastIndexOf(boundary) - 2)),
  };
}

/** What Google would answer: `{ status, json | bytes }`. */
function google(method, url, type, body) {
  const upload = url.pathname.startsWith('/upload/');
  const path = url.pathname.replace(/^\/(upload\/)?drive\/v3/, '');
  const query = url.searchParams;
  const missing = { status: 404, json: { error: { message: 'File not found' } } };
  if (path === '/about') return { json: { user: { emailAddress: 'alex@example.com' } } };
  if (path === '/changes/startPageToken')
    return { json: { startPageToken: String(changes.length) } };
  if (path === '/changes')
    return {
      json: {
        newStartPageToken: String(changes.length),
        changes: changes.slice(Number(query.get('pageToken'))).map((fileId) => ({
          fileId,
          removed: !files.has(fileId),
          file: files.has(fileId) ? shown(files.get(fileId)) : undefined,
        })),
      },
    };
  const [, , id, inside, version] = path.split('/').map(decodeURIComponent);
  if (upload && query.get('uploadType') !== 'multipart')
    return { status: 501, json: { error: { message: 'large files: not in the stand-in' } } };
  if (!id) {
    if (method === 'GET') return { json: { files: find(query.get('q') ?? '').map(shown) } };
    const { metadata, content } = upload ? parts(type, body) : { metadata: parsed(body) };
    return { json: shown(make(metadata, content)) };
  }
  const file = files.get(id);
  if (!file) return missing;
  if (inside === 'revisions') {
    if (!version) return { json: { revisions: file.revisions.map(shown) } };
    const found = file.revisions.find((each) => each.id === version);
    return found ? { bytes: found.content } : missing;
  }
  if (method === 'PATCH') {
    const { metadata, content } = upload ? parts(type, body) : { metadata: parsed(body) };
    return { json: shown(change(file, metadata, content)) };
  }
  return query.get('alt') === 'media' ? { bytes: file.content } : { json: shown(file) };
}

// ── The pretend PC ──

const lists = new Map();
let groups = [];
const bases = new Map();
const state = { ...emptyState(), mode: 'everything' };
const local = {
  device: 'DESKTOP',
  now: () => Date.now(),
  items: async () =>
    [...lists].map(([listId, { name }]) => ({
      listId,
      name,
      group: groups.find((group) => group.lists.includes(listId))?.id ?? null,
      skip: false,
    })),
  read: async (id) => lists.get(id)?.text ?? null,
  write: async (id, text, name) => {
    lists.set(id, { name: lists.get(id)?.name ?? name, text });
    return lists.get(id).name;
  },
  rename: async (id, name) => {
    lists.get(id).name = name;
    return name;
  },
  trashList: async (id) => void lists.delete(id),
  trashTask: async () => undefined,
  groups: async () => groups,
  applyGroups: async (made, removed) => {
    const rest = groups.filter(({ id }) => !removed.includes(id) && !made.some((g) => g.id === id));
    groups = [...rest, ...made.map((group) => ({ ...group, lists: [...group.lists] }))];
  },
  taskTimes: async () => new Map(),
  applyTaskTimes: async () => undefined,
  renamedTasks: async () => undefined,
  readAttachment: async () => null,
  attachmentSize: async () => null,
  writeAttachment: async () => undefined,
  linkedFileSize: async () => null,
};
const engine = new SyncEngine({
  drive: new GoogleDrive({
    // In this very process: the same answers, no request of its own.
    fetch: async (address, init = {}) => {
      const url = new URL(address);
      const body = Buffer.from(init.body ?? '');
      const {
        status = 200,
        json,
        bytes,
      } = google(init.method ?? 'GET', url, init.headers?.['Content-Type'] ?? '', body);
      return new Response(bytes ?? JSON.stringify(json), { status });
    },
    token: async () => 'test',
    md5,
  }),
  local,
  bases: {
    get: async (id) => bases.get(id) ?? null,
    set: async (id, text) => void bases.set(id, text),
    delete: async (id) => void bases.delete(id),
  },
  state,
  folderName: 'Flint (development)',
  app: { name: 'Flint', version: '1.12.0' },
});

async function pc(action, query, body) {
  const id = query.get('id');
  if (action === 'write')
    lists.set(id, { name: query.get('name') ?? lists.get(id)?.name, text: body });
  if (action === 'group') groups = JSON.parse(body);
  if (action === 'delete') lists.delete(id);
  const report = action === '' ? null : await engine.run();
  return { status: report?.status, asked, groups, lists: Object.fromEntries(lists) };
}

createServer((request, response) => {
  const received = [];
  request.on('data', (chunk) => received.push(chunk));
  request.on('end', async () => {
    const url = new URL(request.url, 'http://localhost');
    const body = Buffer.concat(received);
    let answer;
    try {
      if (url.pathname.startsWith('/pc'))
        answer = {
          json: await pc(url.pathname.split('/')[2] ?? '', url.searchParams, body.toString('utf8')),
        };
      else if (url.pathname === '/trouble') {
        trouble = Number(url.searchParams.get('status'));
        answer = { json: { trouble } };
      } else {
        asked++;
        answer = trouble
          ? { status: trouble, json: { error: { message: 'trouble' } } }
          : google(request.method, url, request.headers['content-type'] ?? '', body);
      }
    } catch (error) {
      console.error(request.method, request.url, error);
      answer = { status: 500, json: { error: { message: String(error) } } };
    }
    const { status = 200, json, bytes } = answer;
    response.writeHead(status, {
      'content-type': bytes ? 'application/octet-stream' : 'application/json',
    });
    response.end(bytes ?? JSON.stringify(json));
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Drive's stand-in on http://localhost:${PORT}/`));
