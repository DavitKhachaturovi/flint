import { EventEmitter } from 'node:events';
import type { Session } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Electron's request, as far as a download uses it: what it was given, and a script to answer. */
class FakeRequest extends EventEmitter {
  readonly headers: Record<string, string> = {};
  aborted = false;
  setHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  abort(): void {
    this.aborted = true;
    // As Electron may: stopping at the redirect counts as an error.
    this.emit('error', new Error('net::ERR_ABORTED'));
  }
  end(): void {
    queueMicrotask(() => electron.play(this));
  }
}
const electron = {
  play: (() => undefined) as (request: FakeRequest) => void,
  made: [] as FakeRequest[],
  asked: [] as unknown[],
};
vi.mock('electron', () => ({
  net: {
    request: (options: unknown) => {
      const request = new FakeRequest();
      electron.asked.push(options);
      electron.made.push(request);
      return request;
    },
  },
}));

const { fetchWithoutPassingAuth } = await import('./download.js');

const CONTENT = 'https://graph.microsoft.com/v1.0/drives/d/items/i/content';
const signedIn = { Authorization: 'Bearer secret' };

/** Sync's session, which writes down what it is asked for. */
function syncSession(answer: string): {
  session: Session;
  asked: [string, RequestInit | undefined][];
} {
  const asked: [string, RequestInit | undefined][] = [];
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    asked.push([url, init]);
    return Promise.resolve(new Response(answer));
  };
  return { session: { fetch } as unknown as Session, asked };
}

beforeEach(() => {
  electron.made = [];
  electron.asked = [];
});

describe('fetchWithoutPassingAuth (S5)', () => {
  it.each([
    'https://my.microsoftpersonalcontent.com/file?key=1',
    'https://contoso-my.sharepoint.com/personal/x/download.aspx?key=1',
  ])('stops at the redirect and asks %s without the sign-in', async (storage) => {
    const { session, asked } = syncSession('the content');
    electron.play = (request) => request.emit('redirect', 302, 'GET', storage, {});
    const answer = await fetchWithoutPassingAuth(session, CONTENT, signedIn);
    expect(await answer.text()).toBe('the content');
    expect(electron.asked[0]).toMatchObject({
      url: CONTENT,
      redirect: 'manual',
      credentials: 'omit',
    });
    expect(electron.made[0]?.headers).toEqual(signedIn);
    expect(electron.made[0]?.aborted).toBe(true);
    expect(asked).toEqual([[storage, { credentials: 'omit' }]]);
  });

  it('takes content that Graph answers with itself (organisations from April 2027)', async () => {
    const { session, asked } = syncSession('not asked');
    electron.play = (request) => {
      const response = Object.assign(new EventEmitter(), {
        statusCode: 200,
        headers: { 'content-type': 'text/markdown' },
      });
      request.emit('response', response);
      response.emit('data', Buffer.from('the '));
      response.emit('data', Buffer.from('content'));
      response.emit('end');
    };
    const answer = await fetchWithoutPassingAuth(session, CONTENT, signedIn);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe('the content');
    expect(asked).toEqual([]);
  });

  it('fails when the request itself does', async () => {
    electron.play = (request) => request.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
    await expect(
      fetchWithoutPassingAuth(syncSession('').session, CONTENT, signedIn),
    ).rejects.toThrow('ERR_INTERNET_DISCONNECTED');
  });
});
