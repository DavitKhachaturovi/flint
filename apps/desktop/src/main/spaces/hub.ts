/**
 * SPACE-05, SPACE-06, SPACE-08, SPACE-10 (D-189, D-190; S3a): the spaces of this PC as the app
 * sees them. Makes a space of each kind (On this PC: only its folder; Your devices and With
 * people: also its two files in the account's Drive, D-190 Q8, then its sync), invites people
 * (silent shares, D-190 Q18, and the invite to send yourself, Q19), offers the spaces your other
 * devices have (found through your own `.flintmine` files, Q23; never added by itself) and runs
 * their sync (`SpaceSyncService`). Nothing here deletes anything.
 */
import {
  FILES_MIME_TYPE,
  SPACE_MIME_TYPE,
  SpaceStoreError,
  gmailComposeUrl,
  inviteEmail,
  joinPageLink,
  listIdOf,
  PERSONAL_SPACE,
  readSpaceArchive,
  sharedHash,
  wholeHash,
  readSpaceFile,
  readSpaceGroups,
  currentPeople,
  readSpacePeople,
  readSpaceRemoved,
  withMembers,
  SpaceArchiveError,
  writeFilesArchive,
  writeSpaceArchive,
  writeSpaceFile,
  type JoinRequest,
  type SpaceProvider,
  type InviteEmail,
  type SpaceDevice,
  type SpaceStore,
  type ZipCodec,
} from '@flint/core/spaces';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { conflictTime, isTaskList } from '@flint/core/sync';
import { writeFileAtomic } from '../storage/atomic.js';
import type { Workspace } from '../capture/workspace.js';
import { FolderSpace, SpaceAttachments } from './local-space.js';
import {
  SpaceData,
  linkedSpaces,
  spaceDataFolder,
  unsharingTurn,
  type SpaceLink,
} from './space-data.js';
import { delivered, spaceOffer, type SpaceOffer } from '@flint/core/space-sync';

export type { SpaceOffer };
import { SpaceSyncService, type SpaceStatus, type SpaceTimers } from './service.js';
import { GraphError } from '../sync/onedrive.js';
import { PROVIDER_NAMES, accountKey, readAccountKey } from './accounts.js';

const keyOf = (link: Pick<SpaceLink, 'provider' | 'account'>): string =>
  accountKey(link.provider, link.account);

/** A link's provider and address for an account. */
const linkedTo = (key: string): Pick<SpaceLink, 'provider' | 'account'> => {
  const { provider, address } = readAccountKey(key);
  return { provider, account: address };
};

export type SpaceKind = 'local' | 'devices' | 'people';

export interface SpacePerson {
  readonly name: string;
  readonly address: string;
  /** Whose account holds the space's files. */
  readonly owner: boolean;
}

/** A space as the windows see it in S3 (Personal isn't one of these). */
export interface SpaceDetails {
  readonly id: string;
  readonly name: string;
  readonly kind: SpaceKind;
  /** SPACE-08: it ended or you were removed: when, and who held its files (On this PC since). */
  readonly ended?: { readonly at: string; readonly by: string | null };
  /** The address of the account it syncs with; null for On this PC. */
  readonly account: string | null;
  /** Where it lives. */
  readonly provider?: SpaceProvider;
  /** Its files are in your Drive (you made it). */
  readonly owned: boolean;
  readonly people: readonly SpacePerson[];
  readonly status: SpaceStatus | null;
  /** D-199: a drive is full: yours, or that of `by` (null: their name isn't known). */
  readonly full?: { readonly yours: boolean; readonly by: string | null };
  /** D-190 Q15: its lists another member took out, kept here (who, by name, and when, ISO). */
  readonly detached?: readonly {
    readonly listId: string;
    readonly by: string;
    readonly at: string;
  }[];
}

/** A look for your other devices' spaces that takes longer than this is logged (s). */
const SLOW_LOOK_S = 5;

/** What Leave does with your copy; `here`: from this PC only (`-anyway`: also unsynced, D-195). */
export type LeaveKeep = 'personal' | 'remove' | 'here' | 'here-anyway';

export type InviteOutcome =
  | {
      readonly ok: true;
      readonly shared: readonly string[];
      /** Addresses with no account at the provider: nothing was shared with them. */
      readonly noAccount: readonly string[];
      /** Addresses an organisation's OneDrive didn't share with (D-222): nothing was shared. */
      readonly outside: readonly string[];
      readonly email: InviteEmail;
      readonly link: string;
      /** Gmail's compose page with the invite filled in (the share sheet's Gmail). */
      readonly gmail: string;
    }
  | { readonly ok: false; readonly problem: string };

export type CreateOutcome =
  | { readonly ok: true; readonly space: string; readonly invite?: InviteOutcome }
  | { readonly ok: false; readonly problem: string };

/** What an invited space holds, looked at before joining (SPACE-06): nothing is made here yet. */
export type SpaceLook =
  | {
      readonly ok: true;
      readonly name: string;
      /** Whose account holds its files; null when the provider doesn't say. */
      readonly by: string | null;
      /** The others in it, without this account and the holder, by name. */
      readonly with: readonly string[];
      readonly lists: number;
      readonly notes: number;
      readonly groups: number;
      /** Both files together, in bytes. */
      readonly size: number;
    }
  | {
      readonly ok: false;
      /** `no-access`: not shared with this account (or gone); `signed-out`: sign in again. */
      readonly reason: 'no-access' | 'signed-out' | 'other';
      readonly problem: string;
    };

export interface SpaceHubOptions {
  readonly userData: string;
  readonly workspace: () => Workspace;
  /** The connected accounts, by `accountKey` (as every `account` this hub is given). */
  readonly accounts: () => Promise<readonly string[]>;
  /** The provider for an account; null when it isn't connected. */
  readonly storeFor: (account: string) => SpaceStore | null;
  readonly codec: ZipCodec;
  readonly hash: (data: Uint8Array) => string;
  readonly device: SpaceDevice;
  /** A development build's invite links open `flint-dev://`. */
  readonly development: boolean;
  /** A note being typed in with nothing saved yet (an open editor). */
  readonly busy: (listId: string) => boolean;
  readonly log: (message: string) => void;
  /** Something the windows show changed (a space made, a status, people). */
  readonly onChange: () => void;
  /** D-224 Q5: whether your own drive has that list and brings it here next. */
  readonly offered?: (listId: string) => boolean;
  /** Its copy in a space went: your own drive's comes now. */
  readonly bring?: () => void;
  readonly timers?: SpaceTimers;
  readonly now?: () => number;
}

const problemText = (error: unknown, account: string): string => {
  const names = PROVIDER_NAMES[readAccountKey(account).provider];
  return error instanceof SpaceStoreError
    ? {
        offline: 'You seem to be offline',
        auth: `Sign in to ${names.account} again`,
        quota: `${names.drive} is full`,
        gone: `The space’s files are gone from ${names.drive}`,
        changed: `${names.drive} was busy; try again`,
        'no-account': `That address has no ${names.account} account`,
        outside: 'That address isn’t in the organisation this space belongs to',
        other: `${names.drive} didn’t answer as expected`,
      }[error.problem]
    : 'Something went wrong';
};

/** "Alex’s", or "The owner’s" when their name isn't known. */
const possessive = (name: string | undefined): string =>
  name === undefined || name === '' ? 'The owner’s' : `${name}’s`;

/** OneDrive's answers to an account that can never open the file. */
const refusedAccount = (error: unknown): boolean =>
  error instanceof SpaceStoreError &&
  error.cause instanceof GraphError &&
  (error.cause.status === 400 || error.cause.status === 403);

export class SpaceHub {
  private readonly options: SpaceHubOptions;
  readonly service: SpaceSyncService;

  constructor(options: SpaceHubOptions) {
    this.options = options;
    this.service = new SpaceSyncService({
      // An ended space (its files gone) syncs no more (SPACE-08).
      links: async () =>
        (await linkedSpaces(options.userData)).filter((link) => !link.extra?.['ended']),
      onGone: (space) => this.ended(space),
      storeFor: (link) => options.storeFor(keyOf(link)),
      local: (space) => this.folderSpace(space),
      attachments: (space) => new SpaceAttachments(() => this.folderOf(space)),
      hash: options.hash,
      data: (space) => this.data(space),
      name: (space) => this.nameOf(space),
      codec: options.codec,
      device: options.device,
      context: () => ({
        mineDevice: options.device.device,
        theirsDevice: () => 'another PC',
        when: () => conflictTime(new Date(this.now())),
        touched: () => null,
        isTaken: (id) => options.workspace().isTaken(id),
      }),
      ...(options.timers && { timers: options.timers }),
      ...(options.now && { now: options.now }),
      log: options.log,
      onStatus: () => options.onChange(),
    });
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private data(space: string): SpaceData {
    return new SpaceData(spaceDataFolder(this.options.userData, space));
  }

  /**
   * S3c (Proposed): the spaces left on this PC, never offered here again from your other devices
   * (D-190 Q23); joining one by its link takes it off the list.
   */
  private leftPath(): string {
    return join(this.options.userData, 'spaces-left.json');
  }

  private async leftSpaces(): Promise<Set<string>> {
    try {
      const value: unknown = JSON.parse(await readFile(this.leftPath(), 'utf8'));
      const left =
        typeof value === 'object' && value !== null ? (value as { left?: unknown }).left : [];
      return new Set(Array.isArray(left) ? left.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private async markLeft(space: string, left: boolean): Promise<void> {
    const all = await this.leftSpaces();
    if (all.has(space) === left) return;
    if (left) all.add(space);
    else all.delete(space);
    await writeFileAtomic(
      this.leftPath(),
      `${JSON.stringify({ left: [...all].sort() }, null, 2)}\n`,
      {
        tempDirectory: join(this.options.userData, 'tmp'),
      },
    );
  }

  private nameOf(space: string): string | null {
    return (
      this.options
        .workspace()
        .spaces()
        .find((each) => each.id === space)?.name ?? null
    );
  }

  private folderOf(space: string): string {
    const found = this.options
      .workspace()
      .spaces()
      .find((each) => each.id === space);
    if (!found) throw new Error(`space ${space} isn't on this PC`);
    return found.folder;
  }

  private folderSpace(space: string): FolderSpace {
    return new FolderSpace({
      workspace: this.options.workspace,
      space,
      busy: this.options.busy,
      meta: this.data(space),
      member: async () => (await this.data(space).readLink())?.account.toLowerCase() ?? null,
      ...(this.options.offered && { offered: this.options.offered }),
      ...(this.options.bring && { bring: this.options.bring }),
      ownOf: (other) => this.data(other).readOwn(),
    });
  }

  start(): Promise<void> {
    return this.service.start();
  }

  stop(): Promise<void> {
    return this.service.stop();
  }

  /** Every space but Personal, with its kind, people and sync state. */
  async details(): Promise<SpaceDetails[]> {
    const links = new Map((await linkedSpaces(this.options.userData)).map((l) => [l.space, l]));
    const statuses = new Map(this.service.statuses().map((status) => [status.space, status]));
    const out: SpaceDetails[] = [];
    for (const space of this.options.workspace().spaces()) {
      if (space.id === 'personal') continue;
      const link = links.get(space.id);
      if (!link) {
        out.push({ ...this.base(space), kind: 'local', account: null, owned: true, people: [] });
        continue;
      }
      const people = [
        ...currentPeople(
          readSpacePeople((await this.data(space.id).readMeta('people.json')) ?? undefined),
        ),
      ]
        .map(([address, person]) => ({ name: person.name, address, owner: person.owner }))
        .sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name));
      const others = people.filter((person) => person.address !== link.account.toLowerCase());
      const owner = people.find((person) => person.owner);
      // Names for who took a list out, members who left too (their names stay in people.json).
      const everyone = readSpacePeople(
        (await this.data(space.id).readMeta('people.json')) ?? undefined,
      );
      const detached = [...(await this.data(space.id).readDetached())].map(([listId, record]) => ({
        listId,
        by:
          record.by === link.account.toLowerCase()
            ? 'You'
            : (everyone.get(record.by)?.name ?? record.by),
        at: new Date(record.at).toISOString(),
      }));
      const ended = link.extra?.['ended'];
      if (typeof ended === 'string') {
        out.push({
          ...this.base(space),
          kind: 'local',
          account: link.account,
          provider: readAccountKey(keyOf(link)).provider,
          owned: true,
          people,
          ended: {
            at: ended,
            by: owner && owner.address !== link.account.toLowerCase() ? owner.name : null,
          },
          ...(detached.length > 0 && { detached }),
        });
        continue;
      }
      const status = statuses.get(space.id) ?? null;
      const isYours = owner
        ? owner.address === link.account.toLowerCase()
        : link.extra?.['owned'] === true;
      // D-199: whose drive is full. A space's files count for whoever made it.
      const theirs = status?.full === 'space' && !isYours;
      out.push({
        ...this.base(space),
        kind: others.length > 0 ? 'people' : 'devices',
        account: link.account,
        provider: readAccountKey(keyOf(link)).provider,
        owned: isYours,
        people,
        status:
          status && theirs
            ? { ...status, problem: `${possessive(owner?.name)} ${status.problem ?? ''}` }
            : status,
        ...(status?.full && {
          full: { yours: !theirs, by: theirs ? (owner?.name ?? null) : null },
        }),
        ...(detached.length > 0 && { detached }),
      });
    }
    return out;
  }

  /**
   * D-190 Q15: a list leaving a space that syncs: recorded as taken out at the next round (the
   * others keep their copies, detached), unless an Undo brings it back first. The upload waits
   * until the move's Undo is gone.
   */
  async markUnshared(space: string, listId: string, holdMs: number): Promise<void> {
    const data = this.data(space);
    const link = await data.readLink();
    if (!link || link.extra?.['ended']) return;
    // Recorded only once the move's Undo is gone (a round already running included: the S3 review).
    await unsharingTurn(space, async () => {
      const unsharing = await data.readUnsharing();
      unsharing.set(listId, this.now() + holdMs);
      await data.writeUnsharing(unsharing);
    });
    this.service.hold(space, holdMs);
  }

  /** D-224 Q5: whether that space's provider has the list by now. */
  delivered(space: string, listId: string, since: number): Promise<boolean> {
    const status = this.service.statuses().find((each) => each.space === space);
    return delivered(this.data(space), this.options.codec, listId, status?.lastSync, since);
  }

  /**
   * D-224 Q5: a list went from one space into another: for your other devices only, so that their
   * copies go; or it came back.
   */
  async noteMove(id: string, from: string, to: string, as: string): Promise<void> {
    if (to !== PERSONAL_SPACE && (await this.syncs(to))) {
      await this.data(to).noteMoved(as, null);
      this.service.sendOwn(to);
    }
    if (from === PERSONAL_SPACE || !(await this.syncs(from))) return;
    const base = await this.data(from)
      .read()
      .catch(() => null);
    let was: string | undefined;
    try {
      for (const [name, text] of base ? readSpaceArchive(base, this.options.codec).lists : [])
        if (listIdOf(name, text) === id) was = sharedHash(text);
    } catch {
      // (Without it, the list itself has to show that nothing is missing.)
    }
    const whole = as === id ? this.options.workspace().textElsewhere(id, to, from) : null;
    await this.data(from).noteMoved(id, {
      to,
      at: new Date(this.now()).toISOString(),
      ...(as !== id && { as }),
      ...(was !== undefined && { was }),
      ...(whole !== null && { all: wholeHash(whole) }),
    });
    this.service.sendOwn(from);
  }

  /** Whether that space syncs: your other devices have it, or can. */
  async syncs(space: string): Promise<boolean> {
    const link = await this.data(space).readLink();
    return link !== null && !link.extra?.['ended'];
  }

  /** D-190 Q15: whether a list was taken out of this space (it comes back in as a fresh copy). */
  async wasUnshared(space: string, listId: string): Promise<boolean> {
    const data = this.data(space);
    if (!(await data.readLink())) return false;
    // Only a take-out already recorded: one still waiting is undone by moving the list back.
    return readSpaceRemoved((await data.readMeta('removed.json')) ?? undefined).has(listId);
  }

  private base(space: { id: string; name: string }): { id: string; name: string; status: null } {
    return { id: space.id, name: space.name, status: null };
  }

  /**
   * New space… (SPACE-05, D-190 Q14): its folder, and for Your devices and With people its two
   * files in the account's Drive and its sync; With people then invites (Q18). A failure at the
   * provider leaves the space on this PC (said plainly), never half made at the provider.
   */
  async createSpace(input: {
    readonly name: string;
    readonly kind: SpaceKind;
    readonly account?: string;
    readonly people?: readonly string[];
    readonly note?: string;
  }): Promise<CreateOutcome> {
    const store = input.kind === 'local' ? null : this.storeOf(input.account);
    if (input.kind !== 'local' && !store) return { ok: false, problem: 'Connect an account first' };
    const made = await this.options.workspace().createSpace(input.name);
    if (!made.ok) return made;
    this.options.onChange();
    if (input.kind === 'local' || !store || input.account === undefined)
      return { ok: true, space: made.space.id };
    const shared = await this.share(made.space.id, made.space.name, input.account, store);
    if (!shared.ok) return { ok: false, problem: shared.problem };
    const people = (input.people ?? []).filter((address) => address.trim() !== '');
    if (input.kind === 'people' && people.length > 0)
      return {
        ok: true,
        space: made.space.id,
        invite: await this.invite(made.space.id, people, input.note ?? ''),
      };
    return { ok: true, space: made.space.id };
  }

  private storeOf(account: string | undefined): SpaceStore | null {
    return account === undefined ? null : this.options.storeFor(account);
  }

  /**
   * An On this PC space to Your devices (D-190 Q14): its two files made in the account's Drive,
   * empty but for `space.json`; its first round then uploads what the folder holds.
   */
  async syncSpace(
    space: string,
    account: string,
  ): Promise<{ ok: true } | { ok: false; problem: string }> {
    const store = this.storeOf(account);
    const name = this.nameOf(space);
    if (!store || name === null) return { ok: false, problem: 'Connect an account first' };
    if ((await this.data(space).readLink()) !== null) return { ok: true };
    return this.share(space, name, account, store);
  }

  private async share(
    space: string,
    name: string,
    account: string,
    store: SpaceStore,
  ): Promise<{ ok: true } | { ok: false; problem: string }> {
    try {
      const files = await store.create(
        `${name}.flintfiles`,
        FILES_MIME_TYPE,
        writeFilesArchive({ index: new Map(), data: new Map() }, this.options.codec),
      );
      const text = await store.create(
        `${name}.flintspace`,
        SPACE_MIME_TYPE,
        writeSpaceArchive(
          {
            lists: new Map(),
            meta: new Map([['space.json', writeSpaceFile({ id: space, name, extra: {} })]]),
          },
          this.options.codec,
        ),
      );
      const link: SpaceLink = {
        space,
        ...linkedTo(account),
        fileId: text.id,
        filesId: files.id,
        extra: { owned: true },
      };
      await this.data(space).writeLink(link);
    } catch (error) {
      this.options.log(`spaces: making ${space}'s files failed: ${String(error)}`);
      return {
        ok: false,
        problem: `Couldn’t make ${name}’s files: ${problemText(error, account)}`,
      };
    }
    await this.service.reload();
    void this.service.request(space);
    this.options.onChange();
    return { ok: true };
  }

  /**
   * Invite people… (SPACE-05, D-190 Q18, Q19): the space's files shared silently with each
   * address (one without an account at the provider is refused before anything is shared), then
   * the invite to send yourself: the e-mail, its link, and Gmail's compose page.
   */
  async invite(space: string, addresses: readonly string[], note: string): Promise<InviteOutcome> {
    const link = await this.data(space).readLink();
    const name = this.nameOf(space);
    if (!link || name === null) return { ok: false, problem: 'This space doesn’t sync yet' };
    const store = this.storeOf(keyOf(link));
    if (!store)
      return {
        ok: false,
        problem: `Sign in to ${PROVIDER_NAMES[readAccountKey(keyOf(link)).provider].account} again`,
      };
    const shared: string[] = [];
    const noAccount: string[] = [];
    const outside: string[] = [];
    try {
      for (const address of addresses) {
        try {
          await store.share([link.fileId], address);
        } catch (error) {
          if (error instanceof SpaceStoreError && error.problem === 'no-account') {
            noAccount.push(address);
            continue;
          }
          if (error instanceof SpaceStoreError && error.problem === 'outside') {
            outside.push(address);
            continue;
          }
          throw error;
        }
        if (link.filesId !== undefined) await store.share([link.filesId], address);
        shared.push(address);
      }
    } catch (error) {
      this.options.log(`spaces: inviting to ${space} failed: ${String(error)}`);
      return { ok: false, problem: problemText(error, keyOf(link)) };
    }
    const request: JoinRequest = {
      provider: readAccountKey(keyOf(link)).provider,
      spaceFile: link.fileId,
      filesFile: link.filesId ?? link.fileId,
      name,
      development: this.options.development,
    };
    const email = inviteEmail(note, request);
    // The people line and the card show them once the provider says so.
    this.service.askPeopleSoon(space);
    void this.service.request(space);
    this.options.onChange();
    return {
      ok: true,
      shared,
      noAccount,
      outside,
      email,
      link: joinPageLink(request),
      gmail: gmailComposeUrl(shared, email),
    };
  }

  /**
   * D-190 Q23: the spaces your other devices have and this PC doesn't, from your own `.flintmine`
   * files in each connected account (each names its space and the space's files).
   */
  async offers(): Promise<SpaceOffer[]> {
    const here = new Set(
      this.options
        .workspace()
        .spaces()
        .map((space) => space.id),
    );
    const left = await this.leftSpaces();
    const began = performance.now();
    // Every account and every space at the same time: each takes several slow requests.
    const looks = (await this.options.accounts()).map(async (account): Promise<SpaceOffer[]> => {
      const store = this.storeOf(account);
      if (!store) return [];
      try {
        const mines = (await store.mines()).filter((mine) => !here.has(mine.space));
        const found = await Promise.all(
          mines.map((mine) =>
            spaceOffer(store, account, mine, left.has(mine.space), new Date(this.now())).catch(
              (error: unknown) => {
                // One that can't be asked hides no other; the network or the sign-in stops them all.
                if (
                  !(error instanceof SpaceStoreError) ||
                  !['other', 'gone'].includes(error.problem)
                )
                  throw error;
                this.options.log(
                  `spaces: your space ${mine.space} couldn't be read: ${String(error)}`,
                );
                return null;
              },
            ),
          ),
        );
        return found.filter((offer) => offer !== null);
      } catch (error) {
        this.options.log(`spaces: looking for your other devices' spaces failed: ${String(error)}`);
        return [];
      }
    });
    const out: SpaceOffer[] = [];
    for (const offer of (await Promise.all(looks)).flat())
      // (Two of your accounts may both be in it: offered once.)
      if (!out.some((each) => each.space === offer.space)) out.push(offer);
    const seconds = (performance.now() - began) / 1000;
    if (seconds > SLOW_LOOK_S)
      this.options.log(
        `spaces: looking for your other devices' spaces took ${seconds.toFixed(1)} s (${out.length} found)`,
      );
    return out;
  }

  /** Looking for them: one at a time, so that nothing is added twice. */
  private bringing: Promise<unknown> = Promise.resolve();

  /**
   * D-195 (Davit, 24 Dec 2026; changes D-190 Q23): a Your devices space comes to your other devices
   * by itself; one shared with people is only offered, and so is one removed from this PC.
   */
  bringOwn(): Promise<{ readonly space: string; readonly name: string }[]> {
    const run = this.bringing.then(async () => {
      const added: { space: string; name: string }[] = [];
      for (const offer of await this.offers()) {
        if (!offer.own || offer.removed) continue;
        // (Removed from this PC while this look was asking the provider.)
        if ((await this.leftSpaces()).has(offer.space)) continue;
        const outcome = await this.addOffer(offer);
        if (outcome.ok) added.push({ space: offer.space, name: outcome.name });
        else this.options.log(`spaces: your space wasn't added here: ${outcome.problem}`);
      }
      return added;
    });
    this.bringing = run.catch(() => undefined);
    return run;
  }

  /** What a space holds, for the question before joining it (S5): read and checked, nothing made. */
  async look(request: {
    readonly spaceFile: string;
    readonly filesFile: string;
    readonly account: string;
  }): Promise<SpaceLook> {
    const store = this.storeOf(request.account);
    if (!store) return { ok: false, reason: 'signed-out', problem: 'Connect an account first' };
    try {
      const read = await store.read(request.spaceFile);
      const archive = readSpaceArchive(read.content, this.options.codec);
      const file = readSpaceFile(archive.meta.get('space.json') ?? null);
      if (!file) return { ok: false, reason: 'other', problem: 'That isn’t a Flint space' };
      const files = await store.info(request.filesFile);
      const members = await store.members(request.spaceFile).catch(() => []);
      const own = readAccountKey(request.account).address;
      const lists = [...archive.lists.values()].filter(isTaskList).length;
      return {
        ok: true,
        name: file.name,
        by: members.find((member) => member.owner)?.name ?? null,
        with: members
          .filter((member) => !member.owner && member.address.toLowerCase() !== own)
          .map((member) => member.name),
        lists,
        notes: archive.lists.size - lists,
        groups: readSpaceGroups(archive.meta.get('groups.json')).length,
        size: read.ref.size + files.size,
      };
    } catch (error) {
      const problem = error instanceof SpaceStoreError ? error.problem : null;
      this.options.log(`spaces: looking at an invited space: ${String(error)}`);
      return {
        ok: false,
        // A work account asking for a file in a personal OneDrive gets 400, not 404 (found in
        // Davit's test, 23 Dec 2026); 403: shared, but not with this account. Only here: a space
        // that syncs is never taken for gone because of either.
        reason:
          problem === 'gone' || refusedAccount(error)
            ? 'no-access'
            : problem === 'auth'
              ? 'signed-out'
              : 'other',
        problem:
          error instanceof SpaceArchiveError
            ? 'The space’s file couldn’t be read safely'
            : problemText(error, request.account),
      };
    }
  }

  /**
   * Join (SPACE-06, D-189 Q6; S3b): after Google's picker gave this account the space's files.
   * The space's file is read and checked first (D-190 Q11: it comes from someone else's Flint),
   * its ID and name taken from its `space.json`; then the space is made here under that ID (a
   * name taken on this PC gets a number) and synced down. Joining a space already here says so.
   */
  async join(request: {
    readonly spaceFile: string;
    readonly filesFile: string;
    readonly account: string;
  }): Promise<CreateOutcome & { readonly name?: string }> {
    const store = this.storeOf(request.account);
    if (!store) return { ok: false, problem: 'Connect an account first' };
    let id: string;
    let name: string;
    try {
      const read = await store.read(request.spaceFile);
      const archive = readSpaceArchive(read.content, this.options.codec);
      const file = readSpaceFile(archive.meta.get('space.json') ?? null);
      if (!file) return { ok: false, problem: 'That isn’t a Flint space' };
      await store.info(request.filesFile);
      ({ id, name } = file);
    } catch (error) {
      this.options.log(`spaces: joining failed: ${String(error)}`);
      return {
        ok: false,
        problem:
          error instanceof SpaceArchiveError
            ? 'The space’s file couldn’t be read safely'
            : problemText(error, request.account),
      };
    }
    const here = this.options
      .workspace()
      .spaces()
      .find((space) => space.id === id);
    if (here) {
      // An ended copy of it here (re-hosted, D-190 Q14): linked again, its last base kept, so it
      // merges three ways with its own copy and nothing doubles.
      const old = await this.data(id).readLink();
      if (old && !old.extra?.['ended'])
        return { ok: false, problem: `${here.name} is already on this PC` };
      // Other files than the ones it ended with (someone's Share again): a first meeting, never
      // the old base (it would read what the new host lacks as deleted: the S3 review).
      if (old?.fileId !== request.spaceFile) await this.data(id).reset();
      await this.markLeft(id, false);
      await this.data(id).writeLink({
        space: id,
        ...linkedTo(request.account),
        fileId: request.spaceFile,
        filesId: request.filesFile,
      });
      await this.service.reload();
      await this.joined(id, request);
      return { ok: true, space: id, name: here.name };
    }
    let made = await this.options.workspace().createSpace(name, id);
    for (let n = 2; !made.ok && made.problem === 'A space with that name exists' && n < 100; n++)
      made = await this.options.workspace().createSpace(`${name} ${n}`, id);
    if (!made.ok) return made;
    // A new folder: nothing of an earlier time here counts (a base would delete for everyone).
    await this.data(id).reset();
    await this.markLeft(id, false);
    await this.data(id).writeLink({
      space: id,
      ...linkedTo(request.account),
      fileId: request.spaceFile,
      filesId: request.filesFile,
      ...(made.space.name !== name && { extra: { sharedName: name } }),
    });
    await this.service.reload();
    await this.joined(id, request);
    return { ok: true, space: id, name: made.space.name };
  }

  /**
   * Joined (the spaces preview): its members asked of the provider at once (one call: the Joined
   * toast names them), its first sync left to run in the background, its cloud showing it; the
   * Joining dialog closes as soon as the space is made here.
   */
  private async joined(
    space: string,
    request: { readonly spaceFile: string; readonly account: string },
  ): Promise<void> {
    const members = await this.storeOf(request.account)
      ?.members(request.spaceFile)
      .catch(() => null);
    const data = this.data(space);
    if (members && members.length > 0)
      await data.writeMeta(
        'people.json',
        withMembers(
          (await data.readMeta('people.json')) ?? undefined,
          members,
          new Date(this.now()),
        ),
      );
    this.service.askPeopleSoon(space);
    void this.service.request(space);
    this.options.onChange();
  }

  /** SPACE-08: the space's files are gone for this account: it ended, or you were removed. */
  private async ended(space: string): Promise<void> {
    const data = this.data(space);
    const link = await data.readLink();
    if (!link || link.extra?.['ended']) return;
    await data.writeLink({
      ...link,
      extra: { ...link.extra, ended: new Date(this.now()).toISOString() },
    });
    await this.service.reload();
    this.options.onChange();
  }

  /**
   * D-190 Q12 (the S3 review): the linked spaces anyone besides this account is or was ever in (a
   * member who left included): for agents, read-only stays read-only.
   */
  async everShared(): Promise<string[]> {
    const out: string[] = [];
    for (const link of await linkedSpaces(this.options.userData)) {
      const people = readSpacePeople(
        (await this.data(link.space).readMeta('people.json')) ?? undefined,
      );
      if ([...people.keys()].some((address) => address !== link.account.toLowerCase()))
        out.push(link.space);
    }
    return out;
  }

  /** Whether this account holds the space's files (made it): its Leave ends the space (Q13). */
  private async owns(space: string, link: SpaceLink): Promise<boolean> {
    // The provider says who holds the files (people.json is written by everyone in the space: the
    // S3 review); people.json only when the provider can't be asked.
    const store = this.storeOf(keyOf(link));
    const members = await store?.members(link.fileId).catch(() => null);
    const holder = members?.find((member) => member.owner);
    if (holder) return holder.address.toLowerCase() === link.account.toLowerCase();
    const people = readSpacePeople((await this.data(space).readMeta('people.json')) ?? undefined);
    const owner = [...people].find(([, person]) => person.owner)?.[0];
    return owner !== undefined
      ? owner === link.account.toLowerCase()
      : link.extra?.['owned'] === true;
  }

  /**
   * Leave "<space>"… (SPACE-08, D-190 Q13): it stops syncing here; the creator's Leave also ends
   * it for everyone (its files to Drive's trash; the others keep their copies). Then your copy
   * goes to Personal (its lists moved) or to Trash (the folder whole). `here` (D-195): a space of
   * yours alone goes from this PC only; your other devices keep it, and it goes on syncing there.
   */
  async leave(
    space: string,
    keep: LeaveKeep,
  ): Promise<{ ok: true } | { ok: false; problem: string }> {
    const data = this.data(space);
    const link = await data.readLink();
    // What was changed here a moment ago goes up first, as this copy is about to go.
    const here = keep === 'here' || keep === 'here-anyway';
    if (here && link && !link.extra?.['ended']) {
      const settled = await this.service.upToDate(space);
      if (!settled && keep === 'here')
        return {
          ok: false,
          problem: `${this.nameOf(space) ?? 'The space'} may have changes your other devices don’t have yet: it couldn’t sync just now. Choose it again to remove it anyway; this PC’s copy goes to Flint’s trash folder.`,
        };
    }
    if (!here && link && !link.extra?.['ended'] && (await this.owns(space, link))) {
      const store = this.storeOf(keyOf(link));
      if (!store)
        return {
          ok: false,
          problem: `Sign in to ${PROVIDER_NAMES[readAccountKey(keyOf(link)).provider].account} again`,
        };
      try {
        // Your own `.flintmine` for it too: nothing of it is offered to your other devices.
        await store.trash([link.fileId, ...(link.filesId !== undefined ? [link.filesId] : [])]);
        if (link.mineId !== undefined)
          await store.trash([link.mineId]).catch((error: unknown) => {
            this.options.log(`spaces: your .flintmine for ${space} stayed: ${String(error)}`);
          });
      } catch (error) {
        this.options.log(`spaces: ending ${space} failed: ${String(error)}`);
        return { ok: false, problem: problemText(error, keyOf(link)) };
      }
    }
    // No round runs for it any more, and one already running finishes before anything moves (it
    // would upload the space without the lists being moved: deleted for everyone).
    await this.service.forget(space);
    if (here) {
      // Noted as removed before it is: a look for new spaces at that moment would add it again.
      await this.markLeft(space, true);
      // Its folder first: held by another program (Windows refuses then), all stays as it was.
      const gone = await this.options
        .workspace()
        .removeSpace(space, new Date(this.now()))
        .catch((error: unknown) => {
          this.options.log(`spaces: ${space} stayed on this PC: ${String(error)}`);
          return {
            ok: false as const,
            problem: 'Another program is using a file in this space. Close it, then try again.',
          };
        });
      if (!gone.ok) {
        await this.markLeft(space, false);
        await this.service.reload();
        return gone;
      }
    }
    if (link) await data.removeLink();
    // Its sync state goes with it: joined again later, it starts afresh (the S3 review).
    await data.reset();
    await this.markLeft(space, true);
    await this.service.reload();
    const outcome = here
      ? ({ ok: true } as const)
      : keep === 'personal'
        ? await this.toPersonal(space)
        : await this.options.workspace().removeSpace(space, new Date(this.now()));
    this.options.onChange();
    return outcome;
  }

  /** Move its lists to Personal (SPACE-08): every list and note moved; the emptied space goes. */
  private async toPersonal(space: string): Promise<{ ok: true } | { ok: false; problem: string }> {
    const workspace = this.options.workspace();
    const now = new Date(this.now());
    const stuck: string[] = [];
    for (const { listId } of workspace.spaceItemIds(space)) {
      const moved = await workspace.moveToSpace(listId, 'personal', now);
      if (!moved.ok) stuck.push(moved.problem);
    }
    if (stuck.length > 0) return { ok: false, problem: stuck[0] ?? 'A list couldn’t move' };
    return workspace.removeSpace(space, now);
  }

  /** Remove from space (SPACE-05): that person's access taken away; their copy stays with them. */
  async removePerson(
    space: string,
    address: string,
  ): Promise<{ ok: true } | { ok: false; problem: string }> {
    const link = await this.data(space).readLink();
    const store = link ? this.storeOf(keyOf(link)) : null;
    if (!link || !store) return { ok: false, problem: 'This space doesn’t sync' };
    try {
      await store.unshare(
        [link.fileId, ...(link.filesId !== undefined ? [link.filesId] : [])],
        address,
      );
    } catch (error) {
      return { ok: false, problem: problemText(error, keyOf(link)) };
    }
    this.service.askPeopleSoon(space);
    void this.service.request(space);
    return { ok: true };
  }

  /**
   * Share again from my Drive (D-190 Q14): an ended space hosted afresh by you: new files, its sync
   * state started over; answers its old people, to fill into the invite.
   */
  async shareAgain(
    space: string,
    account: string,
  ): Promise<{ ok: true; people: string[] } | { ok: false; problem: string }> {
    const data = this.data(space);
    const link = await data.readLink();
    const name = this.nameOf(space);
    const store = this.storeOf(account);
    if (!link?.extra?.['ended'] || name === null || !store)
      return { ok: false, problem: 'Connect an account first' };
    const people = [
      ...currentPeople(readSpacePeople((await data.readMeta('people.json')) ?? undefined)).keys(),
    ].filter((address) => address !== readAccountKey(account).address);
    await this.service.forget(space);
    await data.removeLink();
    await data.reset();
    const shared = await this.share(space, name, account, store);
    if (shared.ok) return { ok: true, people };
    // Not shared after all: it stays as it was, ended, with Share again still offered.
    await data.writeLink(link);
    await this.service.reload();
    return shared;
  }

  /** Add to this PC (D-190 Q23): the space made here under its own ID, then synced down. */
  async addOffer(
    offer: SpaceOffer,
  ): Promise<(CreateOutcome & { readonly ok: false }) | { ok: true; space: string; name: string }> {
    const data = this.data(offer.space);
    // Nothing of an earlier time here counts, as when joining: its base beside a new, empty folder
    // would read as every list deleted, for all your devices (its folder went without Leave).
    await data.reset();
    // The link first: closed before the folder is made, the space is found and added again.
    const link: SpaceLink = {
      space: offer.space,
      ...linkedTo(offer.account),
      fileId: offer.fileId,
      ...(offer.filesId !== undefined && { filesId: offer.filesId }),
      mineId: offer.mineId,
    };
    await data.writeLink(link);
    const workspace = this.options.workspace();
    let made = await workspace.createSpace(offer.name, offer.space);
    for (let n = 2; !made.ok && made.problem === 'A space with that name exists' && n < 100; n++)
      made = await workspace.createSpace(`${offer.name} ${n}`, offer.space);
    if (!made.ok) {
      await data.removeLink();
      return made;
    }
    // Another name here, its own being taken: on this PC only.
    if (made.space.name !== offer.name)
      await data.writeLink({ ...link, extra: { ...link.extra, sharedName: offer.name } });
    await this.markLeft(offer.space, false);
    await this.service.reload();
    void this.service.request(offer.space);
    this.options.onChange();
    return { ok: true, space: offer.space, name: made.space.name };
  }
}

/** A New space request from the main window, checked field by field (it crosses the IPC). */
export function isNewSpaceRequest(value: unknown): value is {
  readonly name: string;
  readonly kind: SpaceKind;
  readonly account?: string;
  readonly people?: readonly string[];
  readonly note?: string;
} {
  if (typeof value !== 'object' || value === null) return false;
  const { name, kind, account, people, note } = value as Record<string, unknown>;
  return (
    typeof name === 'string' &&
    name.length <= 200 &&
    (kind === 'local' || kind === 'devices' || kind === 'people') &&
    (account === undefined || (typeof account === 'string' && account.length <= 320)) &&
    (people === undefined ||
      (Array.isArray(people) &&
        people.length <= 50 &&
        people.every((each) => typeof each === 'string' && each.length <= 320))) &&
    (note === undefined || (typeof note === 'string' && note.length <= 2000))
  );
}
