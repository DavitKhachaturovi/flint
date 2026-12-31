import {
  NotASpace,
  OneFileOnly,
  readAccountKey,
  refusalOf,
  type InvitedSpace,
} from '@flint/core/space-sync';
import {
  parseJoinAppLink,
  parseJoinPageLink,
  SpaceArchiveError,
  SpaceStoreError,
  type JoinRequest,
  type SpaceProvider,
} from '@flint/core/spaces';
import { NeedsAdmin } from '@flint/core/microsoft';
import { COMPANY } from '../sync/words';
import { DRIVE_NAMES } from '../sync/service';

/** Joining a space from an invite link (SPACE-06, SPACE-11, D-227; mockup 25). */

/** Where a link leads: a space, or why nowhere. */
export type ReadLink =
  | { readonly ok: true; readonly request: JoinRequest }
  | { readonly ok: false; readonly problem: string };

/** A link that opened Flint, or one that was pasted, with whatever text is around it. */
export function readInvite(text: string, scheme: string): ReadLink {
  const found = /(?:https:\/\/flintnotes\.app\/join|flint(?:-dev)?:\/\/join)\S*/i.exec(text)?.[0];
  const request =
    found === undefined
      ? null
      : (parseJoinPageLink(found) ??
        parseJoinAppLink(found, 'flint') ??
        parseJoinAppLink(found, 'flint-dev'));
  if (!request) return { ok: false, problem: 'That isn’t a Flint invite link' };
  if (request.development !== (scheme === 'flint-dev'))
    return {
      ok: false,
      problem: request.development
        ? 'That link is from a test version of Flint'
        : 'That link is for the released Flint',
    };
  return { ok: true, request };
}

export type JoinStep =
  | { readonly kind: 'checking' }
  /** The provider's page comes next: what it shows, and what to do there. */
  | { readonly kind: 'ask' }
  /** An account can open it: which, what is in the space, and the question. */
  | { readonly kind: 'question'; readonly account: string; readonly inside: InvitedSpace }
  /** A copy of it is here that no longer syncs: what is in it goes to everyone. */
  | {
      readonly kind: 'copy';
      readonly account: string;
      readonly inside: InvitedSpace;
      /** What the copy is called here. */
      readonly name: string;
    }
  /** Google's page was left with only one of the two files picked. */
  | { readonly kind: 'one-file'; readonly account: string }
  /** Never invited with this address, or removed since: the provider doesn't tell which. */
  | { readonly kind: 'no-access'; readonly account: string }
  /** An organisation's administrator has to approve Flint first: Microsoft's page for it. */
  | { readonly kind: 'admin'; readonly link: string }
  | { readonly kind: 'joining' }
  | {
      readonly kind: 'done';
      readonly space: string;
      readonly name: string;
      readonly people: readonly string[];
      /** It was on this phone before. */
      readonly already: boolean;
    }
  | { readonly kind: 'failed'; readonly problem: string };

export interface Joined {
  readonly space: string;
  readonly name: string;
  readonly people: readonly string[];
  readonly already: boolean;
}

export interface SpaceJoinOptions {
  /** The accounts here whose spaces Flint may open, by `accountKey`. */
  readonly accounts: (provider: SpaceProvider) => readonly string[];
  readonly look: (account: string, request: JoinRequest) => Promise<InvitedSpace>;
  /**
   * The provider's page: Google's with the space's two files, Microsoft's sign-in. The account it
   * was done with, connected from then on (`accountKey`); null when it was closed.
   */
  readonly page: (request: JoinRequest) => Promise<string | null>;
  readonly join: (account: string, request: JoinRequest, inside: InvitedSpace) => Promise<Joined>;
  /** The name of a copy of that space here that no longer syncs; null: there is none. */
  readonly copy: (space: string) => Promise<string | null>;
  /** That copy goes to the Trash. */
  readonly drop: (space: string) => Promise<void>;
}

/** What went wrong with a space, for someone who can do something about it. */
export function spaceProblem(error: unknown, provider: SpaceProvider): string {
  if (error instanceof SpaceArchiveError) return 'The space’s file couldn’t be read safely.';
  if (error instanceof NotASpace) return `${error.message}.`;
  if (!(error instanceof SpaceStoreError))
    return error instanceof Error && error.message !== '' ? error.message : 'Something went wrong.';
  const drive = DRIVE_NAMES[provider];
  return {
    offline: 'No connection. Try again when you’re online.',
    auth: `Sign in to ${COMPANY[provider]} again.`,
    quota: `${drive} is full.`,
    gone: `The space’s files are gone from ${drive}.`,
    changed: `${drive} was busy. Try again.`,
    'no-account': `That address has no ${COMPANY[provider]} account.`,
    outside: 'That address isn’t in the organisation this space belongs to.',
    other: `${drive} didn’t answer as expected. Try again.`,
  }[error.problem];
}

/**
 * One invite, from the link to the space on this phone. Nothing is made here before the user said
 * so: with Google by picking the files on its page, with OneDrive (or an account that can open the
 * space already) by Join.
 */
export class SpaceJoin {
  readonly request: JoinRequest;
  step: JoinStep = { kind: 'checking' };
  private readonly options: SpaceJoinOptions;
  private readonly listeners = new Set<() => void>();
  private over = false;
  /** Something is under way: a second tap does nothing. */
  private busy = false;

  constructor(request: JoinRequest, options: SpaceJoinOptions) {
    this.request = request;
    this.options = options;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private show(step: JoinStep): void {
    if (this.over) return;
    this.step = step;
    for (const listener of this.listeners) listener();
  }

  /** Closed: nothing more is shown or asked (a join under way ends). */
  close = (): void => {
    this.over = true;
  };

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy || this.over) return;
    this.busy = true;
    try {
      await work();
    } catch (error) {
      if (error instanceof NeedsAdmin) this.show({ kind: 'admin', link: error.link });
      else this.show({ kind: 'failed', problem: spaceProblem(error, this.request.provider) });
    } finally {
      this.busy = false;
    }
  }

  /** Whether an account here can open it already: an invite to it, or another device's pick. */
  start = (): Promise<void> =>
    this.run(async () => {
      this.show({ kind: 'checking' });
      for (const account of this.options.accounts(this.request.provider)) {
        try {
          const inside = await this.options.look(account, this.request);
          this.show({ kind: 'question', account, inside });
          return;
        } catch (error) {
          // Not this account, or its sign-in is gone: the provider's page asks. Anything else
          // (offline, a file that can't be read) is no reason to sign in.
          if (!(error instanceof OneFileOnly) && refusalOf(error) === 'other') throw error;
        }
      }
      this.show({ kind: 'ask' });
    });

  /** The provider's page; again after a file too few, or with another account. */
  page = (): Promise<void> =>
    this.run(async () => {
      const before = this.step;
      const account = await this.options.page(this.request);
      if (account === null) {
        this.show(before);
        return;
      }
      this.show({ kind: 'checking' });
      let inside: InvitedSpace;
      try {
        inside = await this.options.look(account, this.request);
      } catch (error) {
        const { address } = readAccountKey(account);
        if (error instanceof OneFileOnly) this.show({ kind: 'one-file', account: address });
        else if (refusalOf(error) === 'no-access')
          this.show({ kind: 'no-access', account: address });
        else throw error;
        return;
      }
      // Picking the files was the answer; Microsoft's sign-in says nothing about the space.
      if (this.request.provider === 'google') await this.finish(account, inside);
      else this.show({ kind: 'question', account, inside });
    });

  /** The answer to the question. */
  join = (): Promise<void> =>
    this.run(async () => {
      if (this.step.kind === 'question') await this.finish(this.step.account, this.step.inside);
      else if (this.step.kind === 'copy') await this.make(this.step.account, this.step.inside);
    });

  /** The copy here goes to the Trash, and the space comes as it is now. */
  afresh = (): Promise<void> =>
    this.run(async () => {
      if (this.step.kind !== 'copy') return;
      const { account, inside } = this.step;
      this.show({ kind: 'joining' });
      await this.options.drop(inside.id);
      await this.make(account, inside);
    });

  private async finish(account: string, inside: InvitedSpace): Promise<void> {
    const name = await this.options.copy(inside.id);
    if (name !== null) this.show({ kind: 'copy', account, inside, name });
    else await this.make(account, inside);
  }

  private async make(account: string, inside: InvitedSpace): Promise<void> {
    // (Closed while the provider was asked: not joined.)
    if (this.over) return;
    this.show({ kind: 'joining' });
    this.show({ kind: 'done', ...(await this.options.join(account, this.request, inside)) });
  }
}
