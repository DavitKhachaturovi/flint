import { execFileSync } from 'node:child_process';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

/**
 * S5 (found in Davit's test, 23 Dec 2026): reading a OneDrive file, Graph redirects to a host that
 * refuses the sign-in, and Electron's `fetch` takes it along. Two servers on this machine stand in
 * for the two hosts; `download.ts` runs in a real Electron, the only place this shows.
 */
const appDirectory = join(import.meta.dirname, '..');
const listen = (listener: RequestListener): Promise<Server> =>
  new Promise((resolve) => {
    const server = createServer(listener).listen(0, '127.0.0.1', () => resolve(server));
  });
const port = (server: Server): number => (server.address() as AddressInfo).port;

test('a OneDrive file is read without passing the sign-in on to the download host', async () => {
  const electronPath = execFileSync(process.execPath, ['-p', "require('electron')"], {
    cwd: appDirectory,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  }).trim();
  const files = await listen((request, answer) => {
    // As the real one: 401 when the sign-in comes along.
    answer.statusCode = request.headers.authorization === undefined ? 200 : 401;
    answer.end('the file');
  });
  const graph = await listen((request, answer) => {
    if (request.headers.authorization !== 'Bearer token') answer.writeHead(401);
    else if (request.url === '/content')
      answer.writeHead(302, { location: `http://localhost:${port(files)}/ready-made` });
    else answer.writeHead(404, { 'content-type': 'application/json', 'retry-after': '3' });
    answer.end('{"error":{"code":"itemNotFound"}}');
  });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE',
    ),
  );
  const app = await electron.launch({
    executablePath: electronPath,
    args: [join(import.meta.dirname, 'fixtures', 'download')],
    env,
  });
  try {
    const read = (path: string): Promise<{ status: number; text: string; retry: string | null }> =>
      app.evaluate(
        async (_electron, url) => {
          type Get = (url: string, headers: Record<string, string>) => Promise<Response>;
          const get = await (globalThis as unknown as { load: () => Promise<Get> }).load();
          const response = await get(url, { Authorization: 'Bearer token' });
          return {
            status: response.status,
            text: await response.text(),
            retry: response.headers.get('retry-after'),
          };
        },
        `http://127.0.0.1:${port(graph)}${path}`,
      );
    expect(await read('/content')).toEqual({ status: 200, text: 'the file', retry: null });
    // An answer without a redirect comes back as it is (gone, busy).
    expect(await read('/gone')).toEqual({
      status: 404,
      text: '{"error":{"code":"itemNotFound"}}',
      retry: '3',
    });
  } finally {
    // Nothing to save in the bare app, and open connections would hold the servers.
    const gone = app.waitForEvent('close');
    await app.evaluate(({ app: bare }) => setImmediate(() => bare.exit(0))).catch(() => undefined);
    await gone;
    for (const server of [files, graph]) {
      server.closeAllConnections();
      server.close();
    }
  }
});
