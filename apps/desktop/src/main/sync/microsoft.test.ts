/** S5 (D-190 Q17, Q27): Microsoft's sign-in through the loopback listener, and its renewal. */
import { describe, expect, it } from 'vitest';
import {
  MICROSOFT_CLIENT_ID,
  NeedsAdmin,
  adminLink,
  isMicrosoftRequest,
  refreshMicrosoft,
  signInMicrosoft,
} from './microsoft.js';
import { AuthExpired, type Fetch } from './oauth.js';

const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad';
const idToken = (claims: object): string =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

function endpoint(answer: object, status = 200): { fetch: Fetch; bodies: URLSearchParams[] } {
  const bodies: URLSearchParams[] = [];
  return {
    bodies,
    fetch: (url, init) => {
      expect(url).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
      bodies.push(new URLSearchParams(typeof init?.body === 'string' ? init.body : ''));
      return Promise.resolve(new Response(JSON.stringify(answer), { status }));
    },
  };
}

/** The browser after Microsoft's page: back to the redirect address with this answer. */
function answers(params: (state: string) => Record<string, string>, seen?: (url: URL) => void) {
  return (authorize: string): void => {
    const url = new URL(authorize);
    seen?.(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    // Flint listens on 127.0.0.1; the browser finds it under `localhost`.
    redirect.hostname = '127.0.0.1';
    const state = url.searchParams.get('state') ?? '';
    void fetch(`${redirect.href}?${new URLSearchParams(params(state)).toString()}`);
  };
}

const tokens = {
  access_token: 'access',
  refresh_token: 'refresh-1',
  expires_in: 3600,
  id_token: idToken({ email: 'Alex@example.com', tid: PERSONAL }),
};

describe('signInMicrosoft', () => {
  it('asks which account, only for its own files, and never sends a secret', async () => {
    const { fetch, bodies } = endpoint(tokens);
    let asked: URL | null = null;
    const pending = signInMicrosoft(
      answers(
        (state) => ({ code: 'the-code', state }),
        (url) => (asked = url),
      ),
      fetch,
      'alex@example.com',
    );
    const result = await pending.result;
    expect(result).toMatchObject({
      address: 'Alex@example.com',
      personal: true,
      refreshToken: 'refresh-1',
      accessToken: 'access',
    });
    const params = (asked as unknown as URL).searchParams;
    expect(params.get('client_id')).toBe(MICROSOFT_CLIENT_ID);
    expect(params.get('scope')).toBe('openid email offline_access Files.ReadWrite');
    // Signing in again: that account, without asking which.
    expect(params.get('prompt')).toBeNull();
    expect(params.get('login_hint')).toBe('alex@example.com');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/);
    expect(bodies[0]?.get('redirect_uri')).toBe(params.get('redirect_uri'));
    expect(bodies[0]?.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(bodies[0]?.has('client_secret')).toBe(false);
  });

  it('knows an organisation’s account, and takes its user name when there is no e-mail', async () => {
    const { fetch } = endpoint({
      ...tokens,
      id_token: idToken({ preferred_username: 'sam@contoso.example', tid: 'an-organisation' }),
    });
    const pending = signInMicrosoft(
      answers((state) => ({ code: 'c', state })),
      fetch,
    );
    expect(await pending.result).toMatchObject({ address: 'sam@contoso.example', personal: false });
  });

  it('says when an organisation has to approve Flint, with the link for its administrator', async () => {
    const needs = 'AADSTS90094: The grant requires admin permission.';
    const { fetch, bodies } = endpoint(tokens);
    const refused = signInMicrosoft(
      answers((state) => ({ error: 'access_denied', error_description: needs, state })),
      fetch,
    );
    await expect(refused.result).rejects.toBeInstanceOf(NeedsAdmin);
    expect(bodies).toEqual([]);
    const later = signInMicrosoft(
      answers((state) => ({ code: 'c', state })),
      endpoint({ error: 'invalid_grant', error_description: 'AADSTS90095: ask your admin' }, 400)
        .fetch,
    );
    await expect(later.result).rejects.toMatchObject({ link: adminLink() });
    expect(adminLink()).toBe(
      `https://login.microsoftonline.com/organizations/adminconsent?client_id=${MICROSOFT_CLIENT_ID}`,
    );
  });

  it('knows each of Microsoft’s refusals that only an administrator can lift (D-190 Q17)', async () => {
    const refusal = (said: string): Promise<unknown> =>
      signInMicrosoft(
        answers((state) => ({ error: 'access_denied', error_description: said, state })),
        endpoint(tokens).fetch,
      ).result;
    for (const code of ['90093', '90094', '90095', '900941', '900981'])
      await expect(refusal(`AADSTS${code}: said by Microsoft.`)).rejects.toBeInstanceOf(NeedsAdmin);
    // Declined by the person, or another code that only begins like one of them.
    for (const code of ['65004', '900942'])
      await expect(refusal(`AADSTS${code}: said by Microsoft.`)).rejects.not.toBeInstanceOf(
        NeedsAdmin,
      );
  });

  it('for your own lists asks for Flint’s own folder only, and says what was given (D-197)', async () => {
    const signedIn = async (scope: string | undefined): Promise<string> => {
      const { fetch, bodies } = endpoint({ ...tokens, ...(scope !== undefined && { scope }) });
      let asked: URL | null = null;
      const result = await signInMicrosoft(
        answers(
          (state) => ({ code: 'the-code', state }),
          (url) => (asked = url),
        ),
        fetch,
        undefined,
        'own',
      ).result;
      const wanted = 'openid email offline_access Files.ReadWrite.AppFolder';
      expect((asked as URL | null)?.searchParams.get('scope')).toBe(wanted);
      expect(bodies[0]?.get('scope')).toBe(wanted);
      return result.access;
    };
    expect(await signedIn('Files.ReadWrite.AppFolder')).toBe('own');
    // It gave Flint all of its files before: Microsoft answers with both.
    expect(await signedIn('Files.ReadWrite.AppFolder Files.ReadWrite')).toBe('all');
    expect(await signedIn('https://graph.microsoft.com/Files.ReadWrite openid')).toBe('all');
    expect(await signedIn(undefined)).toBe('own');
  });

  it('refuses a forged state, a declined consent, and an answer that names nobody', async () => {
    const { fetch, bodies } = endpoint(tokens);
    await expect(
      signInMicrosoft(
        answers(() => ({ code: 'c', state: 'forged' })),
        fetch,
      ).result,
    ).rejects.toThrow('Sign-in failed');
    await expect(
      signInMicrosoft(
        answers((state) => ({ error: 'access_denied', state })),
        fetch,
      ).result,
    ).rejects.toThrow('OneDrive access was declined');
    expect(bodies).toEqual([]);
    await expect(
      signInMicrosoft(
        answers((state) => ({ code: 'c', state })),
        endpoint({ ...tokens, id_token: 'nonsense' }).fetch,
      ).result,
    ).rejects.toThrow('which account');
  });
});

describe('refreshMicrosoft', () => {
  it('answers with the new refresh token, which replaces the old one', async () => {
    const { fetch, bodies } = endpoint({ ...tokens, refresh_token: 'refresh-2' });
    expect(await refreshMicrosoft('refresh-1', fetch)).toMatchObject({ refreshToken: 'refresh-2' });
    expect(bodies[0]?.get('refresh_token')).toBe('refresh-1');
    const without = endpoint({ access_token: 'a' });
    expect(await refreshMicrosoft('refresh-1', without.fetch)).toMatchObject({
      refreshToken: 'refresh-1',
    });
  });

  it('is renewed with the access it has, and learns when it was given more elsewhere (D-197)', async () => {
    const own = endpoint({ ...tokens, scope: 'Files.ReadWrite.AppFolder' });
    expect((await refreshMicrosoft('r', own.fetch, 'own')).access).toBe('own');
    expect(own.bodies[0]?.get('scope')).toContain('Files.ReadWrite.AppFolder');
    const more = endpoint({ ...tokens, scope: 'Files.ReadWrite.AppFolder Files.ReadWrite' });
    expect((await refreshMicrosoft('r', more.fetch, 'own')).access).toBe('all');
    const all = endpoint({ ...tokens, scope: 'Files.ReadWrite' });
    expect((await refreshMicrosoft('r', all.fetch)).access).toBe('all');
    expect(all.bodies[0]?.get('scope')).toBe('openid email offline_access Files.ReadWrite');
  });

  it('a refused token means signing in again; a server’s trouble doesn’t', async () => {
    const gone = endpoint({ error: 'invalid_grant' }, 400);
    await expect(refreshMicrosoft('r', gone.fetch)).rejects.toBeInstanceOf(AuthExpired);
    const busy = endpoint({}, 503);
    await expect(refreshMicrosoft('r', busy.fetch)).rejects.not.toBeInstanceOf(AuthExpired);
  });
});

describe('isMicrosoftRequest', () => {
  it('only Microsoft’s hosts, over HTTPS', () => {
    expect(isMicrosoftRequest('https://graph.microsoft.com/v1.0/me/drive')).toBe(true);
    expect(isMicrosoftRequest('https://login.microsoftonline.com/common/oauth2')).toBe(true);
    // Downloads: Microsoft's storage for personal accounts.
    expect(isMicrosoftRequest('https://my.microsoftpersonalcontent.com/x')).toBe(true);
    expect(isMicrosoftRequest('https://b0mpua-by3301.files.1drv.com/x')).toBe(true);
    // And for an organisation's: its people's OneDrives, no other site of it.
    expect(isMicrosoftRequest('https://contoso-my.sharepoint.com/personal/x')).toBe(true);
    for (const url of [
      'http://graph.microsoft.com/',
      'https://graph.microsoft.com:8443/',
      'https://graph.microsoft.com.evil.example/',
      'https://evilfiles.1drv.com.example/',
      'https://notmicrosoftpersonalcontent.com/',
      'https://contoso.sharepoint.com/sites/x',
      'https://contoso-my.sharepoint.com.example/',
      'http://contoso-my.sharepoint.com/',
      'https://user@graph.microsoft.com/',
      'https://example.com/',
      'nonsense',
    ])
      expect(isMicrosoftRequest(url)).toBe(false);
  });
});
