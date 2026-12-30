import type { HttpRequest, HttpResponse } from '@flint/core/google';
import { NeedsAdmin, toBase64url } from '@flint/core/microsoft';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MicrosoftPlace } from './microsoft-account';

/** OneDrive's sign-in, its renewal and its downloads on the phone (D-223). */

const ADDRESS = 'alex@outlook.example';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const idToken = `x.${toBase64url(JSON.stringify({ email: ADDRESS }))}.x`;

const answer = (
  status: number,
  body: unknown = {},
  headers: Readonly<Record<string, string>> = {},
): HttpResponse => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: () => Promise.resolve(text),
    json: () => Promise.resolve(JSON.parse(text) as unknown),
    arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer),
  };
};

type Asked = HttpRequest & { readonly url: string; readonly redirect?: string };

function phone(how: (asked: Asked) => HttpResponse | Error) {
  const asked: Asked[] = [];
  const safe = { secret: null as string | null };
  let page = '';
  const next = {
    answer: (state: string): string | null => `app.flintnotes://auth?code=c1&state=${state}`,
  };
  const place = new MicrosoftPlace({
    fetch: (url, init) => {
      const request = { ...init, url };
      asked.push(request);
      const said = how(request);
      return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
    },
    open: (opened) => {
      page = opened;
      return Promise.resolve(next.answer(/[?&]state=([^&]*)/.exec(opened)?.[1] ?? ''));
    },
    secrets: () => ({ verifier: 'v1', challenge: 'h1', state: 's1' }),
    redirect: 'app.flintnotes://auth',
    safe: {
      keep: (secret) => {
        safe.secret = secret;
        return Promise.resolve();
      },
      kept: () => Promise.resolve(safe.secret),
      forget: () => {
        safe.secret = null;
        return Promise.resolve();
      },
    },
  });
  return { place, asked, safe, next, page: () => page };
}

let turn = 0;
/** Microsoft replaces the refresh token each time. */
const tokens = (): HttpResponse =>
  answer(200, {
    access_token: `a${++turn}`,
    refresh_token: `r${turn}`,
    id_token: idToken,
    expires_in: 3600,
    scope: 'openid email Files.ReadWrite.AppFolder',
  });
const isToken = ({ url }: Asked): boolean => url.endsWith('/oauth2/v2.0/token');
const signal = (): AbortSignal => new AbortController().signal;

beforeEach(() => {
  turn = 0;
  vi.useFakeTimers({ now: new Date(2026, 2, 10, 11, 20), toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('signing in with Microsoft on the phone (D-223)', () => {
  it('asks for Flint’s own folder only, and keeps the sign-in in the safe', async () => {
    const { place, asked, safe, page } = phone(tokens);
    expect(await place.signIn(null)).toBe(ADDRESS);
    const url = new URL(page());
    expect(url.origin).toBe('https://login.microsoftonline.com');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      redirect_uri: 'app.flintnotes://auth',
      scope: 'openid email offline_access Files.ReadWrite.AppFolder',
      code_challenge: 'h1',
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    expect(Object.fromEntries(new URLSearchParams(asked[0]?.body as string))).toMatchObject({
      grant_type: 'authorization_code',
      code: 'c1',
      code_verifier: 'v1',
      redirect_uri: 'app.flintnotes://auth',
    });
    expect(JSON.parse(safe.secret ?? '')).toEqual({
      accounts: [{ address: ADDRESS, refreshToken: 'r1', access: 'own' }],
    });
    expect(await place.has(ADDRESS)).toBe(true);
    expect(await place.has('sam@outlook.example')).toBe(false);
  });

  it('takes no answer that isn’t this sign-in’s', async () => {
    const { place, asked, next, safe } = phone(tokens);
    for (const wrong of [
      'app.flintnotes://auth?code=c1&state=other',
      'app.flintnotes://auth?code=c1',
    ]) {
      next.answer = () => wrong;
      await expect(place.signIn(null)).rejects.toThrow('Sign-in failed');
    }
    expect(asked).toEqual([]);
    expect(safe.secret).toBeNull();
  });

  it('is silent when the page is closed or cancelled, and says when an administrator is needed', async () => {
    const { place, next } = phone(tokens);
    next.answer = () => null;
    expect(await place.signIn(null)).toBeNull();
    next.answer = (state) =>
      `app.flintnotes://auth?error=access_denied&error_description=The+user+cancelled&state=${state}`;
    expect(await place.signIn(null)).toBeNull();
    next.answer = (state) =>
      `app.flintnotes://auth?error=access_denied&error_description=AADSTS90094%3a+x&state=${state}`;
    await expect(place.signIn(null)).rejects.toBeInstanceOf(NeedsAdmin);
  });
});

describe('several Microsoft accounts (D-224)', () => {
  const SAM = 'sam@outlook.example';
  const both = (): string =>
    JSON.stringify({
      accounts: [
        { address: ADDRESS, refreshToken: 'alex1', access: 'own' },
        { address: SAM, refreshToken: 'sam1', access: 'all' },
      ],
    });

  it('goes on with the sign-in 1.3.0 kept', async () => {
    const { place, safe } = phone(tokens);
    safe.secret = JSON.stringify({ address: ADDRESS, refreshToken: 'old' });
    expect(await place.has(ADDRESS)).toBe(true);
    expect(await place.access(ADDRESS)).toBe('own');
  });

  it('asks for all files only for spaces, and then remembers it', async () => {
    const { place, page } = phone(() =>
      answer(200, {
        access_token: 'a1',
        refresh_token: 'r1',
        id_token: idToken,
        scope: 'openid https://graph.microsoft.com/Files.ReadWrite',
      }),
    );
    await place.signIn(ADDRESS, 'all');
    expect(new URL(page()).searchParams.get('scope')).toMatch(/ Files\.ReadWrite$/);
    expect(await place.access(ADDRESS)).toBe('all');
  });

  it('renews each with its own sign-in, side by side, and loses neither', async () => {
    const { place, asked, safe } = phone((request) => {
      if (!isToken(request)) return answer(200, { value: [] });
      const who = /refresh_token=(\w+)1/.exec(String(request.body))?.[1] ?? '';
      return answer(200, {
        access_token: `${who}-token`,
        refresh_token: `${who}2`,
        scope: who === 'sam' ? 'Files.ReadWrite' : 'Files.ReadWrite.AppFolder',
      });
    });
    safe.secret = both();
    await Promise.all(
      [ADDRESS, SAM].map((who) =>
        place
          .drive(who, signal())
          .changes('/drives/d/items/f/delta')
          .catch(() => null),
      ),
    );
    expect(JSON.parse(safe.secret ?? '')).toEqual({
      accounts: [
        { address: ADDRESS, refreshToken: 'alex2', access: 'own' },
        { address: SAM, refreshToken: 'sam2', access: 'all' },
      ],
    });
    const scopes = asked
      .filter(isToken)
      .map(({ body }) => new URLSearchParams(String(body)).get('scope'));
    expect(scopes.map((scope) => scope?.split(' ').at(-1)).sort()).toEqual([
      'Files.ReadWrite',
      'Files.ReadWrite.AppFolder',
    ]);
    expect(
      asked
        .filter((each) => !isToken(each))
        .map(({ headers }) => headers?.['Authorization'])
        .sort(),
    ).toEqual(['Bearer alex-token', 'Bearer sam-token']);
  });

  it('forgets only what nothing needs, and all of it at the end', async () => {
    const { place, safe } = phone(tokens);
    safe.secret = both();
    await place.keepOnly([SAM.toUpperCase()]);
    expect(await place.has(ADDRESS)).toBe(false);
    expect(await place.access(SAM)).toBe('all');
    await place.keepOnly([]);
    expect(safe.secret).toBeNull();
  });
});

describe('OneDrive’s requests from the phone (D-223)', () => {
  it('renews once for all that wait, and keeps the new sign-in', async () => {
    const { place, asked, safe } = phone((request) =>
      isToken(request) ? tokens() : answer(200, { value: [] }),
    );
    await place.signIn(null);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    const drive = place.drive(ADDRESS, signal());
    await Promise.all(
      ['f1', 'f2', 'f3'].map((id) =>
        drive.changes(`/drives/d/items/${id}/delta`).catch(() => null),
      ),
    );
    expect(asked.filter(isToken)).toHaveLength(2);
    expect(JSON.parse(safe.secret ?? '')).toMatchObject({ accounts: [{ refreshToken: 'r2' }] });
    for (const { headers } of asked.filter((each) => !isToken(each)))
      expect(headers).toMatchObject({ Authorization: 'Bearer a2' });
  });

  it('tells a sign-in that was taken back from being offline', async () => {
    let refusal: HttpResponse | Error = answer(400, { error: 'invalid_grant' });
    const { place } = phone((request) =>
      request.body?.toString().includes('refresh_token') ? refusal : tokens(),
    );
    await place.signIn(null);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    const drive = place.drive(ADDRESS, signal());
    // (What goes wrong before a request is an answer about the sign-in.)
    await expect(drive.changesStart()).rejects.toMatchObject({ problem: 'auth' });
    refusal = new TypeError('Network request failed');
    await expect(drive.changesStart()).rejects.toMatchObject({ problem: 'offline' });
  });

  it('brings no sign-in back that was forgotten while it was renewed', async () => {
    const { place, safe } = phone((request) => {
      if (request.body?.toString().includes('refresh_token=')) safe.secret = null;
      return tokens();
    });
    await place.signIn(null);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    await expect(place.drive(ADDRESS, signal()).changesStart()).rejects.toMatchObject({
      problem: 'auth',
    });
    expect(safe.secret).toBeNull();
  });

  it('fetches a file where Graph sends it, without the sign-in, from Microsoft’s hosts only', async () => {
    let to = 'https://my.microsoftpersonalcontent.com/x?key=1';
    const { place, asked } = phone((request) => {
      if (isToken(request)) return tokens();
      if (request.url === to) return answer(200, 'the text');
      if (request.url.endsWith('/content')) return answer(302, '', { location: to });
      return answer(200, { id: 'd1' });
    });
    await place.signIn(null);
    const drive = place.drive(ADDRESS, signal());
    const file = {
      id: 'f1',
      name: 'Trip',
      kind: 'list' as const,
      flintId: 'trp1',
      revision: '"c:{1},1"',
      size: 8,
      modifiedTime: 0,
      device: null,
      version: '1.0',
    };
    expect(new TextDecoder().decode(await drive.read(file))).toBe('the text');
    const content = asked.find(({ url }) => url.startsWith(GRAPH) && url.endsWith('/content'));
    expect(content?.redirect).toBe('manual');
    expect(content?.headers).toMatchObject({ Authorization: 'Bearer a1' });
    const stored = asked.find(({ url }) => url === to);
    expect(stored?.headers).not.toHaveProperty('Authorization');
    expect(stored?.redirect).toBe('error');

    to = 'https://my.microsoftpersonalcontent.com.example/x';
    await expect(drive.read(file)).rejects.toMatchObject({ problem: 'offline' });
    expect(asked.some(({ url }) => url === to)).toBe(false);
  });
});
