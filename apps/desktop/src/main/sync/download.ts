/**
 * Reading a file from OneDrive (S5; found in Davit's test of 23 Dec 2026). Graph answers a content
 * request with a redirect to an address that is already authorised, on another host, and that host
 * refuses a request that carries the sign-in as well (401). Electron's own `fetch` takes the
 * `Authorization` header along to it, and has no way to stop at a redirect: here the first request
 * stops there, and the address is asked for without the sign-in.
 */
import { net, type Session } from 'electron';

export function fetchWithoutPassingAuth(
  session: Session,
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, session, redirect: 'manual', credentials: 'omit' });
    for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
    let redirected = false;
    request.on('redirect', (_status, _method, to) => {
      redirected = true;
      request.abort();
      session.fetch(to, { credentials: 'omit' }).then(resolve, reject);
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const kept = new Headers();
        for (const [name, value] of Object.entries(response.headers))
          for (const each of [value].flat()) kept.append(name, each);
        const { statusCode: status } = response;
        const empty = status === 204 || status === 304;
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers: kept }));
      });
    });
    // Stopping at the redirect may count as an error of the first request: the second one answers.
    request.on('error', (error) => {
      if (!redirected) reject(error);
    });
    request.end();
  });
}
