/** SPACE-06 (S5): joining a space on OneDrive, each way it can go, without a window or a browser. */
import type { MicrosoftJoin } from '@flint/core/spaces';
import { describe, expect, it } from 'vitest';
import { NeedsAdmin, type MicrosoftTokens } from '../sync/microsoft.js';
import { SignInCancelled } from '../sync/oauth.js';
import { packRef } from '../sync/onedrive.js';
import type { SpaceLook } from './hub.js';
import { joinOneDrive, type OneDriveJoinAnswer, type OneDriveJoinStep } from './onedrive-join.js';

const request: MicrosoftJoin = {
  provider: 'microsoft',
  spaceFile: 'space-file-1',
  filesFile: 'files-file-1',
  name: 'Unicorn',
  development: false,
};
const open: SpaceLook = {
  ok: true,
  name: 'Unicorn',
  by: 'Alex',
  with: ['Nino'],
  lists: 3,
  notes: 2,
  groups: 1,
  size: 3_300_000,
};
const no = (reason: 'no-access' | 'signed-out' | 'other'): SpaceLook => ({
  ok: false,
  reason,
  problem: reason,
});
const tokens = (address: string): MicrosoftTokens => ({
  address,
  personal: true,
  access: 'all',
  refreshToken: 'r',
  accessToken: 'a',
  expires: 0,
});

/** A run with these connected accounts, sign-ins, looks (by address) and answers, in order. */
async function run(given: {
  accounts?: string[];
  signIns?: (string | Error)[];
  looks: Record<string, SpaceLook>;
  answers?: OneDriveJoinAnswer[];
  /** Cancel is pressed while the space is being looked at. */
  cancelInLook?: boolean;
  /** The drive the space is in (an organisation's begins with `b!`). */
  drive?: string;
  /** A work or school account signs in. */
  work?: boolean;
}) {
  let cancelled = false;
  const steps: OneDriveJoinStep[] = [];
  const connected: string[] = [];
  const joined: string[] = [];
  const signIns = [...(given.signIns ?? [])];
  const answers = [...(given.answers ?? [])];
  const outcome = await joinOneDrive(
    {
      accounts: () => Promise.resolve((given.accounts ?? []).map((each) => `microsoft:${each}`)),
      signIn: () => {
        const next = signIns.shift();
        if (next === undefined) throw new Error('no more sign-ins');
        return {
          result:
            next instanceof Error
              ? Promise.reject(next)
              : Promise.resolve({ ...tokens(next), personal: given.work !== true }),
          cancel: () => undefined,
        };
      },
      connect: (each) => Promise.resolve(void connected.push(each.address)),
      look: (_request, account) => {
        cancelled = given.cancelInLook === true;
        return Promise.resolve(given.looks[account.replace('microsoft:', '')] ?? no('no-access'));
      },
      cancelled: () => cancelled,
      join: (_request, account) => {
        joined.push(account);
        return Promise.resolve({ ok: true, space: 's-1' });
      },
      show: (step) => void steps.push(step),
      answer: () => Promise.resolve(answers.shift() ?? 'cancel'),
      signing: () => undefined,
    },
    given.drive === undefined
      ? request
      : { ...request, spaceFile: packRef({ drive: given.drive, item: '01ABC' }) },
  );
  return { outcome, steps, connected, joined, names: steps.map((step) => step.step) };
}

describe('joining on OneDrive', () => {
  it('a connected account that can open it: straight to the question, no browser', async () => {
    const { outcome, names, steps, joined } = await run({
      accounts: ['other@example.com', 'you@example.com'],
      looks: { 'you@example.com': open },
      answers: ['join'],
    });
    expect(names).toEqual(['checking', 'question', 'checking']);
    expect(steps[1]).toEqual({ step: 'question', account: 'you@example.com', look: open });
    expect(joined).toEqual(['microsoft:you@example.com']);
    expect(outcome).toEqual({ ok: true, space: 's-1' });
  });

  it('nothing is joined without Join', async () => {
    const { outcome, joined } = await run({
      accounts: ['you@example.com'],
      looks: { 'you@example.com': open },
      answers: ['cancel'],
    });
    expect(outcome).toBeNull();
    expect(joined).toEqual([]);
  });

  it('no account yet: Microsoft’s sign-in, the account kept, then the question', async () => {
    const { names, connected, joined } = await run({
      signIns: ['you@example.com'],
      looks: { 'you@example.com': open },
      answers: ['join'],
    });
    expect(names).toEqual(['browser', 'checking', 'question', 'checking']);
    expect(connected).toEqual(['you@example.com']);
    expect(joined).toEqual(['microsoft:you@example.com']);
  });

  it('personal and organisations’ OneDrives don’t mix: says so instead of blaming the address (D-222)', async () => {
    const last = async (drive: string, work: boolean): Promise<OneDriveJoinStep | undefined> =>
      (await run({ signIns: ['you@example.com'], looks: {}, drive, work })).steps.at(-1);
    const step = { step: 'no-access', account: 'you@example.com' };
    expect(await last('0123456789abcdef', true)).toEqual({ ...step, kind: 'work-for-personal' });
    expect(await last('b!Contoso_0123456789', false)).toEqual({
      ...step,
      kind: 'personal-for-work',
    });
    // The right kind of account, only not this one.
    expect(await last('0123456789abcdef', false)).toEqual(step);
    expect(await last('b!Contoso_0123456789', true)).toEqual(step);
  });

  it('an account without access says which it was, and another can be tried', async () => {
    const { names, steps, joined } = await run({
      signIns: ['wrong@example.com', 'you@example.com'],
      looks: { 'you@example.com': open },
      answers: ['again', 'join'],
    });
    expect(names).toEqual([
      'browser',
      'checking',
      'no-access',
      'browser',
      'checking',
      'question',
      'checking',
    ]);
    expect(steps[2]).toEqual({ step: 'no-access', account: 'wrong@example.com' });
    expect(joined).toEqual(['microsoft:you@example.com']);
  });

  it('a work account to be approved: Microsoft’s link, and another account can be tried', async () => {
    const needs = new NeedsAdmin();
    const { steps, joined } = await run({
      signIns: [needs, 'you@example.com'],
      looks: { 'you@example.com': open },
      answers: ['again', 'join'],
    });
    expect(steps[1]).toEqual({ step: 'needs-admin', link: needs.link });
    expect(joined).toHaveLength(1);
    expect((await run({ signIns: [needs], looks: {} })).outcome).toBeNull();
  });

  it('cancelled in the browser; an unreadable file or no network says so, with no sign-in', async () => {
    expect((await run({ signIns: [new SignInCancelled()], looks: {} })).outcome).toBeNull();
    const broken = await run({
      accounts: ['you@example.com'],
      looks: { 'you@example.com': no('other') },
    });
    expect(broken.outcome).toEqual({ ok: false, problem: 'other' });
    expect(broken.names).toEqual(['checking']);
    await expect(run({ signIns: [new Error('boom')], looks: {} })).rejects.toThrow('boom');
  });

  it('Cancel while the space is looked at: no question and no browser afterwards', async () => {
    const accounts = ['you@example.com'];
    const could = await run({ accounts, looks: { 'you@example.com': open }, cancelInLook: true });
    expect([could.outcome, could.names]).toEqual([null, ['checking']]);
    const couldNot = await run({ accounts, looks: {}, cancelInLook: true });
    expect([couldNot.outcome, couldNot.names]).toEqual([null, ['checking']]);
  });

  it('a connected account that is signed out: its sign-in is asked for again', async () => {
    const { names } = await run({
      accounts: ['you@example.com'],
      signIns: ['you@example.com'],
      looks: { 'you@example.com': no('signed-out') },
    });
    expect(names).toEqual(['checking', 'browser', 'checking', 'no-access']);
  });
});
