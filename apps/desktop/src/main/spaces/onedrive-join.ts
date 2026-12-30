/**
 * Joining a space on OneDrive (SPACE-06, S5, D-190 Q17; mockup 18: Join · OneDrive, Microsoft
 * sign-in, no access, work account). No picker as with Google: the invited account opens the space's
 * files by itself. A connected account that can is used at once; else Microsoft's sign-in opens in
 * the browser. What the space holds is shown before the one question; nothing is made here before
 * Join (a link from an e-mail never joins by itself).
 */
import type { MicrosoftJoin } from '@flint/core/spaces';
import { NeedsAdmin, type MicrosoftTokens } from '../sync/microsoft.js';
import { inOrganisation, unpackRef } from '../sync/onedrive.js';
import { SignInCancelled, type SignIn } from '../sync/oauth.js';
import { accountKey, readAccountKey } from './accounts.js';
import type { CreateOutcome, SpaceLook } from './hub.js';

/** What the Joining window shows. */
export type OneDriveJoinStep =
  | { readonly step: 'browser' }
  | { readonly step: 'checking' }
  /** This account can't open the space: never invited, or removed since (OneDrive says the same). */
  | {
      readonly step: 'no-access';
      readonly account: string;
      /** An account of the other kind than the space's OneDrive can never open it (D-222). */
      readonly kind?: 'work-for-personal' | 'personal-for-work';
    }
  /** An organisation's administrator has to approve Flint: Microsoft's page for it. */
  | { readonly step: 'needs-admin'; readonly link: string }
  | {
      readonly step: 'question';
      readonly account: string;
      readonly look: Extract<SpaceLook, { readonly ok: true }>;
    };

export type OneDriveJoinAnswer = 'join' | 'again' | 'cancel';

export interface OneDriveJoinDeps {
  /** The connected Microsoft accounts, by key. */
  readonly accounts: () => Promise<readonly string[]>;
  readonly signIn: () => SignIn<MicrosoftTokens>;
  /** Keeps a signed-in account (connected from then on, also when it can't open this space). */
  readonly connect: (tokens: MicrosoftTokens) => Promise<void>;
  readonly look: (request: MicrosoftJoin, account: string) => Promise<SpaceLook>;
  readonly join: (request: MicrosoftJoin, account: string) => Promise<CreateOutcome>;
  readonly show: (step: OneDriveJoinStep) => void;
  /** The window's answer to a step with buttons. */
  readonly answer: () => Promise<OneDriveJoinAnswer>;
  /** Cancel was pressed: nothing more is asked, opened or shown (a join already under way ends). */
  readonly cancelled: () => boolean;
  /** The sign-in under way, for Cancel (null once it ended). */
  readonly signing: (pending: SignIn<MicrosoftTokens> | null) => void;
}

const CANCELLED: CreateOutcome = { ok: false, problem: '' };

/** Microsoft keeps personal OneDrives and organisations' apart: which of the two was mixed up. */
function mixedUp(
  request: MicrosoftJoin,
  { personal }: MicrosoftTokens,
): 'work-for-personal' | 'personal-for-work' | null {
  const ref = unpackRef(request.spaceFile);
  if (!ref || inOrganisation(ref) !== personal) return null;
  return personal ? 'personal-for-work' : 'work-for-personal';
}

/** The outcome; `null` when the user stopped it. */
export async function joinOneDrive(
  deps: OneDriveJoinDeps,
  request: MicrosoftJoin,
): Promise<CreateOutcome | null> {
  /** The question for an account that can open the space, and the join. */
  const ask = async (
    account: string,
    look: Extract<SpaceLook, { readonly ok: true }>,
  ): Promise<CreateOutcome> => {
    if (deps.cancelled()) return CANCELLED;
    deps.show({ step: 'question', account: readAccountKey(account).address, look });
    if ((await deps.answer()) !== 'join') return CANCELLED;
    deps.show({ step: 'checking' });
    return deps.join(request, account);
  };
  const done = (outcome: CreateOutcome): CreateOutcome | null =>
    outcome === CANCELLED ? null : outcome;

  const connected = await deps.accounts();
  if (connected.length > 0) deps.show({ step: 'checking' });
  for (const account of connected) {
    const look = await deps.look(request, account);
    if (deps.cancelled()) return null;
    if (look.ok) return done(await ask(account, look));
    // Anything but "not for this account" (offline, a file that can't be read) is no reason to
    // sign in again; an account signed out is asked for by the sign-in below.
    if (look.reason === 'other') return { ok: false, problem: look.problem };
  }
  for (;;) {
    if (deps.cancelled()) return null;
    deps.show({ step: 'browser' });
    let tokens: MicrosoftTokens;
    const pending = deps.signIn();
    deps.signing(pending);
    try {
      tokens = await pending.result;
    } catch (error) {
      if (error instanceof SignInCancelled) return null;
      if (!(error instanceof NeedsAdmin)) throw error;
      deps.show({ step: 'needs-admin', link: error.link });
      if ((await deps.answer()) === 'again') continue;
      return null;
    } finally {
      deps.signing(null);
    }
    deps.show({ step: 'checking' });
    await deps.connect(tokens);
    const account = accountKey('microsoft', tokens.address);
    const look = await deps.look(request, account);
    if (deps.cancelled()) return null;
    if (look.ok) return done(await ask(account, look));
    if (look.reason === 'other') return { ok: false, problem: look.problem };
    const kind = mixedUp(request, tokens);
    deps.show({ step: 'no-access', account: tokens.address, ...(kind && { kind }) });
    if ((await deps.answer()) !== 'again') return null;
  }
}
