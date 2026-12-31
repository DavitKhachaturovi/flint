import { generateId } from '@flint/core/format';
import {
  cleanSpaceName,
  currentPeople,
  freeSpaceName,
  listIdOf,
  readSpaceArchive,
  readSpaceFile,
  readSpacePeople,
  rejoinBase,
  rejoinState,
  sharedHash,
  SpaceStoreError,
  withMembers,
  type JoinRequest,
  type SpaceDevice,
  type SpaceMember,
  type SpaceStore,
  type ZipCodec,
} from '@flint/core/spaces';
import {
  accountKey,
  lookAtInvited,
  makeSpaceFiles,
  readAccountKey,
  shareSpaceWith,
  spaceOffer,
  SpaceSyncService,
  type InvitedFiles,
  type Shared,
  type SpaceFiles,
  type InvitedSpace,
  type SpaceLink,
  type SpaceOffer,
  type SpaceStatus,
  type SpaceTimers,
} from '@flint/core/space-sync';
import { conflictTime } from '@flint/core/sync';
import { readText, type FlintFiles } from '../workspace/files';
import { NameProblem, NotYet, type Workspace } from '../workspace/workspace';
import type { Joined } from './join';
import { phoneAttachments, PhoneSpace } from './phone-space';
import { linkedSpaces, PhoneSpaceData } from './space-data';

/** A space on this phone, with who is in it and how its sync is. */
export interface SpaceView {
  readonly id: string;
  readonly name: string;
  /** The account it syncs with (`accountKey`); null: only on this phone. */
  readonly account: string | null;
  /** The others in it, by name; empty for one of yours alone. */
  readonly people: readonly string[];
  /** Everyone in it with their addresses, whoever holds its files first. */
  readonly members: readonly SpaceMember[];
  /** Its files are in this account's drive: leaving it ends it for everyone (D-190 Q13). */
  readonly owned: boolean;
  /** It ended, or you were taken out: when, and who held its files (SPACE-08). */
  readonly ended: { readonly at: string; readonly by: string | null } | null;
  readonly status: SpaceStatus | null;
  /** Changes on two devices in it that nobody settled yet. */
  readonly conflicts: number;
}

/**
 * What leaving does with the copy here: it stays, as a space of your own on this phone (D-228), its
 * lists go into your own ones, or into your Trash. `here`: one you
 * made goes from this phone only, and goes on for everyone else (D-195, D-227).
 */
export type LeaveKeep = 'space' | 'personal' | 'remove' | 'here';

/** Whom a space was shared with, and what its invite link says. */
export type SharedSpace = Shared & { readonly request: JoinRequest };

/** Leaving would lose what the others don't have yet; asked again, it goes anyway. */
export class NotSynced extends Error {
  constructor(name: string) {
    super(
      `What you changed last in ${name} may not have gone up yet: it couldn’t sync just now. Tap again to go on anyway.`,
    );
    this.name = 'NotSynced';
  }
}

export interface PhoneSpacesOptions {
  readonly workspace: Workspace;
  /** What sync remembers, beside the Flint folder. */
  readonly files: FlintFiles;
  /** The connected accounts, by `accountKey`. */
  readonly accounts: () => readonly string[];
  /** An account's space files; null when its spaces can't be opened with it now. */
  readonly storeFor: (account: string) => SpaceStore | null;
  readonly device: SpaceDevice;
  readonly typing: (listId: string) => boolean;
  readonly codec: ZipCodec;
  /** SHA-256 as hex. */
  readonly hash: (data: Uint8Array) => string;
  /** What may sync now (D-224 Q3): anything, and pictures and files too. Always, unless said. */
  readonly mayRun?: () => boolean;
  readonly mayCarry?: () => boolean;
  /** D-224 Q5: whether your own drive has that list and brings it here next. */
  readonly offered?: (listId: string) => boolean;
  /** Its copy in a space went: your own drive's comes now. */
  readonly bring?: () => void;
  readonly now?: () => number;
  readonly timers?: SpaceTimers;
  readonly log?: (message: string) => void;
}

const LEFT = 'spaces-left.json';

/**
 * The spaces on this phone (SPACE-11, D-224): which there are, those your other devices have, and
 * their sync, the same service as the desktop's (`@flint/core/space-sync`).
 */
export class PhoneSpaces {
  readonly sync: SpaceSyncService;
  private readonly options: PhoneSpacesOptions;
  private readonly listeners = new Set<() => void>();
  /** Looking and adding: one at a time, so nothing is added twice. */
  private turn: Promise<unknown> = Promise.resolve();
  private links = new Map<string, SpaceLink>();
  /** Every space with a link, also one whose folder isn't there or couldn't be read. */
  private known: ReadonlySet<string> = new Set();
  private people = new Map<string, readonly SpaceMember[]>();
  /** How much of each space's pictures file has come, while it is loaded (Get now). */
  shares: ReadonlyMap<string, number> = new Map();
  offers: readonly SpaceOffer[] = [];
  view: readonly SpaceView[] = [];
  /** The lists and notes of spaces with an open conflict. */
  conflicts: ReadonlySet<string> = new Set();

  constructor(options: PhoneSpacesOptions) {
    this.options = options;
    const { workspace, files, typing, codec, hash, device } = options;
    this.sync = new SpaceSyncService({
      links: () => this.readLinks(),
      storeFor: (link) => options.storeFor(accountKey(link.provider, link.account)),
      local: (space) =>
        new PhoneSpace({
          workspace,
          space,
          data: new PhoneSpaceData(files, space),
          typing,
          ...(options.offered && { offered: options.offered }),
          ...(options.bring && { bring: options.bring }),
          ownOf: (other) => new PhoneSpaceData(files, other).readOwn(),
          ...(options.now && { now: options.now }),
        }),
      attachments: (space) => phoneAttachments(workspace, space),
      hash,
      data: (space) => new PhoneSpaceData(files, space),
      name: (space) => workspace.spaces().find(({ id }) => id === space)?.name ?? null,
      codec,
      context: () => ({
        mineDevice: device.device,
        theirsDevice: () => 'another device',
        when: () => conflictTime(new Date(this.now())),
        touched: () => null,
        isTaken: (id) => workspace.taken(id),
      }),
      device,
      here: 'this phone',
      onFiles: (space, share) => {
        const before = this.shares.get(space);
        // (Told by the piece: only what can be seen counts.)
        if (
          share === null
            ? before === undefined
            : before !== undefined && share - before < 0.02 && share < 1
        )
          return;
        const shares = new Map(this.shares);
        if (share === null) shares.delete(space);
        else shares.set(space, share);
        this.shares = shares;
        for (const listener of this.listeners) listener();
      },
      ...(options.mayRun && { mayRun: options.mayRun }),
      ...(options.mayCarry && { attachmentsNow: options.mayCarry }),
      ...(options.now && { now: options.now }),
      ...(options.timers && { timers: options.timers }),
      log: (message) => options.log?.(message),
      onStatus: () => void this.look(),
      onGone: (space) => this.ended(space),
    });
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The spaces that sync: linked, there, and not ended. One stopped half-way is added again. */
  private async readLinks(): Promise<SpaceLink[]> {
    const here = new Set(this.options.workspace.spaces().map(({ id }) => id));
    const all = await linkedSpaces(this.options.files);
    this.known = new Set(all.map(({ space }) => space));
    const links = all.filter(({ space }) => here.has(space));
    this.links = new Map(links.map((link) => [link.space, link]));
    // (An account whose spaces were turned off here isn't asked, and nothing is wrong with it.)
    const accounts = new Set(this.options.accounts());
    return links.filter(
      ({ extra, provider, account }) =>
        extra?.['ended'] === undefined && accounts.has(accountKey(provider, account)),
    );
  }

  private looking: Promise<void> = Promise.resolve();

  /** Resolves once `view` has everything that happened until now. */
  shown(): Promise<void> {
    return this.look();
  }

  /** SHA-256 of a list's text as the space last had it; undefined: it hasn't, or can't be read. */
  async lastHash(space: string, listId: string): Promise<string | undefined> {
    try {
      const base = await new PhoneSpaceData(this.options.files, space).read();
      const lists = base ? readSpaceArchive(base, this.options.codec).lists : [];
      for (const [name, text] of lists)
        if (listIdOf(name, text) === listId) return sharedHash(text);
    } catch {
      // As one it hasn't.
    }
    return undefined;
  }

  /** What the screens show, after anything changed: one after another, the newest last. */
  private look(): Promise<void> {
    this.looking = this.looking
      .then(() => this.lookNow())
      .catch((error: unknown) => {
        this.options.log?.(`spaces: not shown: ${String(error)}`);
      });
    return this.looking;
  }

  private async lookNow(): Promise<void> {
    const { workspace, files } = this.options;
    const statuses = new Map(this.sync.statuses().map((status) => [status.space, status]));
    const spaces = workspace.spaces().slice(1);
    for (const { id } of spaces) {
      const link = this.links.get(id);
      if (!link) continue;
      const text = await new PhoneSpaceData(files, id).readMeta('people.json');
      const members = [...currentPeople(readSpacePeople(text ?? undefined))].map(
        ([address, { name, owner }]) => ({ address, name, owner }),
      );
      this.people.set(
        id,
        members.sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name)),
      );
    }
    const open = workspace.spaceConflicts();
    this.conflicts = new Set(open.keys());
    this.view = spaces.map(({ id, name }) => {
      const link = this.links.get(id);
      const members = (link && this.people.get(id)) ?? [];
      const own = link?.account.toLowerCase();
      const holder = members.find(({ owner }) => owner);
      const ended = link?.extra?.['ended'];
      return {
        id,
        name,
        account: link ? accountKey(link.provider, link.account) : null,
        people: members
          .filter(({ address }) => address !== own)
          .map((member) => member.name)
          .sort((a, b) => a.localeCompare(b)),
        members,
        owned: holder ? holder.address === own : link?.extra?.['owned'] === true,
        ended:
          typeof ended === 'string'
            ? { at: ended, by: holder && holder.address !== own ? holder.name : null }
            : null,
        status: statuses.get(id) ?? null,
        conflicts: [...open.values()]
          .filter(({ space }) => space === id)
          .reduce((sum, { count }) => sum + count, 0),
      };
    });
    for (const listener of this.listeners) listener();
  }

  /** Reads what is there and syncs it, then looks for what your other devices have. */
  async start(): Promise<void> {
    await this.sync.start();
    await this.findMore();
  }

  /** The owner ended it, or took you out: what is here stays, and no longer syncs (SPACE-08). */
  private async ended(space: string): Promise<void> {
    const link = this.links.get(space);
    if (!link) return;
    const ended = new Date(this.now()).toISOString();
    await new PhoneSpaceData(this.options.files, space).writeLink({
      ...link,
      extra: { ...link.extra, ended },
    });
    void this.sync.reload();
  }

  /** Spaces taken off this phone: yours alone among them don't come back by themselves (D-195). */
  private async left(): Promise<ReadonlySet<string>> {
    try {
      const { left } = JSON.parse((await readText(this.options.files, LEFT)) ?? '{}') as {
        left?: unknown;
      };
      return new Set(Array.isArray(left) ? left.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private async markLeft(space: string, gone: boolean): Promise<void> {
    const before = await this.left();
    if (before.has(space) === gone) return;
    const left = gone ? [...before, space] : [...before].filter((id) => id !== space);
    await this.options.files.write(LEFT, JSON.stringify({ left }, null, 2));
  }

  /** What went from a copy while it didn't sync goes from its merge base too. */
  private async rebase(space: string, data: PhoneSpaceData): Promise<void> {
    const base = await data.read();
    if (!base) return;
    const lists = new Map<string, string>();
    for (const [name, text] of await this.options.workspace.spaceTexts(space)) {
      if (text === null) throw new Error(`${name} can’t be read now. Try again.`);
      lists.set(name, text);
    }
    await data.write(rejoinBase(base, lists, this.options.codec));
    const state = rejoinState(await data.readState());
    if (state !== null) await data.writeState(state);
  }

  private free(name: string): string {
    return freeSpaceName(
      name,
      this.options.workspace.spaces().map((space) => space.name),
    );
  }

  /** What an invited space holds, looked at with one account; nothing is made here (SPACE-06). */
  readonly lookAt = async (account: string, files: InvitedFiles): Promise<InvitedSpace> => {
    const store = this.options.storeFor(account);
    if (!store) throw new SpaceStoreError('auth');
    return lookAtInvited(store, account, files, this.options.codec);
  };

  /** A copy of that space that is here and no longer syncs: joining gives it to everyone in it. */
  async ownCopy(id: string): Promise<string | null> {
    const here = this.options.workspace.spaces().find((space) => space.id === id);
    // (Empty: joining it was stopped before anything came.)
    if (!here || (await this.options.workspace.spaceTexts(id)).size === 0) return null;
    const link = await new PhoneSpaceData(this.options.files, id).readLink();
    return link && link.extra?.['ended'] === undefined ? null : here.name;
  }

  /**
   * SPACE-06: an invited space, made here under its own ID and synced down in the background. A copy
   * that ended here is linked again (`ownCopy`: asked before): with the files it had it merges as
   * before, but for what went from it meanwhile, which was never deleted for the others
   * (`rejoinBase`); with new ones (someone shared it again) it is a first meeting, never its old
   * base, which would read what the new files lack as deleted.
   */
  async join(account: string, files: InvitedFiles, inside: InvitedSpace): Promise<Joined> {
    const { id, name, members } = inside;
    const { provider, address } = readAccountKey(account);
    const people = members
      .filter((member) => member.address.toLowerCase() !== address)
      .map((member) => member.name);
    const already = await this.inTurn(async () => {
      if (this.unread(id)) throw new Error(`${name} is on this phone, but can’t be read now.`);
      // Files another space here lives in, named by a made-up link: its pictures would mix.
      const named = [files.spaceFile, files.filesFile];
      for (const link of await linkedSpaces(this.options.files))
        if (
          link.space !== id &&
          named.some((file) => file === link.fileId || file === link.filesId)
        )
          throw new Error('That link mixes up two spaces. Ask for a new invite.');
      const data = new PhoneSpaceData(this.options.files, id);
      const here = this.options.workspace.spaces().find((space) => space.id === id);
      const old = here ? await data.readLink() : null;
      if (old && old.extra?.['ended'] === undefined) return true;
      if (old?.fileId !== files.spaceFile) await data.reset();
      else await this.rebase(id, data);
      await this.markLeft(id, false);
      const shown = here?.name ?? this.free(name);
      if (!here) await this.options.workspace.addSpace({ id, name: shown, extra: {} });
      if (members.length > 0) {
        const known = await data.readMeta('people.json');
        await data.writeMeta(
          'people.json',
          withMembers(known ?? undefined, members, new Date(this.now())),
        );
      }
      // The link last: stopped in between, nothing syncs, and joining again goes on from here.
      await data.writeLink({
        space: id,
        provider,
        account: address,
        fileId: files.spaceFile,
        filesId: files.filesFile,
        // (Its name here is another one: this phone's only.)
        extra: shown === name ? {} : { sharedName: name },
      });
      this.offers = this.offers.filter(({ space }) => space !== id);
      await this.sync.reload();
      return false;
    });
    if (!already) {
      this.sync.askPeopleSoon(id);
      void this.sync.request(id);
    }
    await this.look();
    return {
      space: id,
      name: this.view.find((space) => space.id === id)?.name ?? name,
      people,
      already,
    };
  }

  /**
   * SPACE-08: leaving a space, or removing one that is only here. Its creator ends it for everyone
   * (its files to the provider's trash, D-190 Q13), but for `here`. The link goes before anything of
   * the space does: a round would else read what is taken away as deleted by you, for everyone.
   * `anyway`: also when the last changes can't go up now (`NotSynced`).
   */
  async leave(
    space: string,
    keep: LeaveKeep,
    anyway = false,
    /** What the question said: that it ends for everyone (`owned`). */
    asked?: boolean,
  ): Promise<string | null> {
    const { workspace, files } = this.options;
    const name = workspace.spaces().find(({ id }) => id === space)?.name;
    if (name === undefined) return null;
    const data = new PhoneSpaceData(files, space);
    const link = await data.readLink();
    const syncs = link !== null && link.extra?.['ended'] === undefined;
    const ends = syncs && keep !== 'here' && (await this.holds(link, data));
    // Who made it was heard otherwise before: never ended without having said so.
    if (syncs && keep !== 'here' && asked !== undefined && ends !== asked) {
      await this.look();
      throw new Error(
        ends
          ? `This account made ${name}: leaving it ends it for everyone. Close this and open it again to choose.`
          : `${name} belongs to someone else now. Close this and open it again to choose.`,
      );
    }
    // Pictures that still wait at the provider can't come any more once it is left.
    if (keep === 'personal' || keep === 'space')
      for (const { id } of workspace
        .listInfos()
        .filter((list) => workspace.spaceOf(list.id) === space)) {
        const late = workspace.filesLate(space);
        if (late !== null && (await workspace.missingFiles(id)).length > 0) throw new NotYet(late);
      }
    if (syncs && !ends && !anyway && !(await this.sync.upToDate(space))) throw new NotSynced(name);
    const kept = await this.inTurn(async () => {
      let own: string | null = null;
      if (ends) await this.end(link);
      await this.markLeft(space, true);
      await data.removeLink();
      // One under way ends first; it may have written the link again.
      await this.sync.forget(space);
      await data.removeLink();
      try {
        if (keep === 'space') own = await workspace.renewSpace(space);
        else await workspace.removeSpace(space, keep === 'personal', new Date(this.now()));
      } catch (error) {
        // It goes on as before, when all of it is still there. Never when its lists were moving:
        // those that had left already would read as deleted, for everyone.
        const whole = keep !== 'personal' && workspace.spaces().some(({ id }) => id === space);
        if (link !== null && !ends && whole) {
          await data.writeLink(link);
          await this.markLeft(space, false);
        }
        await this.sync.reload();
        await this.look();
        throw error;
      }
      // Joined again later, it starts afresh.
      await data.reset();
      await this.sync.reload();
      return own;
    });
    await this.look();
    if (keep === 'here') void this.findMore();
    return kept;
  }

  /**
   * SPACE-05: a new space, only on this phone, or in an account's drive for your other devices and
   * the people invited to it. Not made at all when its files can't be made there.
   */
  async create(rawName: string, account: string | null): Promise<string> {
    const { workspace } = this.options;
    const name = this.freeName(rawName);
    const id = `s-${generateId(() => false)}${generateId(() => false)}`;
    await this.inTurn(async () => {
      await workspace.addSpace({ id, name, extra: {} });
      if (account === null) return;
      try {
        await this.link(id, account, await this.makeFiles(id, name, account));
      } catch (error) {
        await workspace.removeSpace(id, false, new Date(this.now())).catch(() => undefined);
        throw error;
      }
    });
    if (account !== null) void this.sync.request(id);
    await this.look();
    return id;
  }

  /** A new name, for everyone in it (D-229). */
  async rename(space: string, rawName: string): Promise<void> {
    const problem = this.nameProblem(rawName, space);
    const name = cleanSpaceName(rawName);
    if (problem !== null || name === null) throw new NameProblem(problem ?? 'It needs a name');
    const { workspace, files } = this.options;
    const file = readSpaceFile(await workspace.spaceFile(space));
    if (!file) throw new Error('That space can’t be read now');
    await workspace.writeSpaceFile(space, { ...file, name });
    // (Had it another name here, that one is over; after the file, or its number would go to all.)
    await new PhoneSpaceData(files, space).writeSharedName(null);
    await this.look();
    void this.sync.request(space);
  }

  /** Why a name can't be a space's (`own`: this one's); null: it can. */
  nameProblem(rawName: string, own?: string): string | null {
    const name = cleanSpaceName(rawName);
    if (rawName.trim() === '') return 'It needs a name';
    if (name === null) return 'That name can’t be used';
    const same = (other: string): boolean => other.toLowerCase() === name.toLowerCase();
    return same('Personal') || this.view.some((space) => space.id !== own && same(space.name))
      ? 'A space with that name exists'
      : null;
  }

  private freeName(rawName: string): string {
    const problem = this.nameProblem(rawName);
    const name = cleanSpaceName(rawName);
    if (problem !== null || name === null) throw new NameProblem(problem ?? 'It needs a name');
    return name;
  }

  /** Its two files in the account's drive. */
  private async makeFiles(space: string, name: string, account: string): Promise<SpaceFiles> {
    const store = this.options.storeFor(account);
    if (!store) throw new SpaceStoreError('auth');
    return makeSpaceFiles(store, { id: space, name }, this.options.codec);
  }

  private async link(space: string, account: string, files: SpaceFiles): Promise<void> {
    const { provider, address } = readAccountKey(account);
    await new PhoneSpaceData(this.options.files, space).writeLink({
      space,
      provider,
      account: address,
      ...files,
      extra: { owned: true },
    });
    await this.sync.reload();
  }

  /**
   * One that is only here starts to sync; one that ended starts afresh, with files of its own
   * (Share again, D-190 Q14): never with its old base. Those who were in it, to invite again.
   */
  async syncWith(space: string, account: string): Promise<readonly string[]> {
    const data = new PhoneSpaceData(this.options.files, space);
    const before = await this.inTurn(async () => {
      const name = this.options.workspace.spaces().find(({ id }) => id === space)?.name;
      if (name === undefined) throw new Error('That space is gone');
      const link = await data.readLink();
      if (link && link.extra?.['ended'] === undefined) return [];
      const known = readSpacePeople((await data.readMeta('people.json')) ?? undefined);
      const { address } = readAccountKey(account);
      const people = link
        ? [...currentPeople(known).keys()].filter((each) => each !== address)
        : [];
      // Its files first: when they can't be made, nothing of what is known here has changed.
      const files = await this.makeFiles(space, name, account);
      await data.removeLink();
      await this.sync.forget(space);
      await data.reset();
      await this.link(space, account, files);
      return people;
    });
    void this.sync.request(space);
    await this.look();
    return before;
  }

  /** Shares the space silently with these addresses; the link for them to join with (SPACE-05). */
  async invite(
    space: string,
    addresses: readonly string[],
    development: boolean,
  ): Promise<SharedSpace> {
    const link = await new PhoneSpaceData(this.options.files, space).readLink();
    const name = this.options.workspace.spaces().find(({ id }) => id === space)?.name;
    if (!link || name === undefined) throw new Error('This space doesn’t sync yet');
    const { provider, account, fileId, filesId = fileId } = link;
    const store = this.options.storeFor(accountKey(provider, account));
    if (!store) throw new SpaceStoreError('auth');
    const answer = await shareSpaceWith(store, link, addresses);
    if (answer.shared.length === 0 && answer.left.length > 0) throw answer.error;
    this.sync.askPeopleSoon(space);
    void this.sync.request(space).then(() => this.look());
    const named = link.extra?.['sharedName'];
    return {
      ...answer,
      request: {
        provider: provider === 'microsoft' ? 'microsoft' : 'google',
        spaceFile: fileId,
        filesFile: filesId,
        name: typeof named === 'string' ? named : name,
        development,
      },
    };
  }

  /** Whether this account holds the space's files, as the provider says; else as was heard last. */
  private async holds(link: SpaceLink, data: PhoneSpaceData): Promise<boolean> {
    const account = link.account.toLowerCase();
    const store = this.options.storeFor(accountKey(link.provider, link.account));
    const members = await store?.members(link.fileId).catch(() => null);
    const said = members?.find(({ owner }) => owner)?.address.toLowerCase();
    if (members && said !== undefined) {
      const known = (await data.readMeta('people.json')) ?? undefined;
      await data.writeMeta('people.json', withMembers(known, members, new Date(this.now())));
      return said === account;
    }
    const people = readSpacePeople((await data.readMeta('people.json')) ?? undefined);
    const owner = [...people].find(([, person]) => person.owner)?.[0];
    return owner !== undefined ? owner === account : link.extra?.['owned'] === true;
  }

  /** Its files to the provider's trash, and your own file for it, so that nothing offers it again. */
  private async end({ provider, account, fileId, filesId, mineId }: SpaceLink): Promise<void> {
    const store = this.options.storeFor(accountKey(provider, account));
    if (!store) throw new SpaceStoreError('auth');
    await store.trash([fileId, ...(filesId === undefined ? [] : [filesId])]);
    if (mineId !== undefined)
      await store.trash([mineId]).catch((error: unknown) => {
        this.options.log?.(`spaces: your own file for one that ended stayed: ${String(error)}`);
      });
  }

  /** Someone's access taken away; their copy stays with them (SPACE-05). */
  async removePerson(space: string, address: string): Promise<void> {
    const link = await new PhoneSpaceData(this.options.files, space).readLink();
    const store = link && this.options.storeFor(accountKey(link.provider, link.account));
    if (!link || !store) throw new SpaceStoreError('auth');
    const { fileId, filesId } = link;
    await store.unshare([fileId, ...(filesId === undefined ? [] : [filesId])], address);
    this.sync.askPeopleSoon(space);
    await this.sync.request(space);
    await this.look();
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  /**
   * Your other devices' spaces (D-190 Q23, D-195): one of yours alone is added at once, one shared
   * with people is offered. The names of those added.
   */
  findMore(): Promise<readonly string[]> {
    if (this.options.mayRun?.() === false) return Promise.resolve([]);
    return this.inTurn(async () => {
      const left = await this.left();
      const found = await Promise.all(this.options.accounts().map((each) => this.ask(each, left)));
      const added: string[] = [];
      const offers: SpaceOffer[] = [];
      // (Two of your accounts may both be in it: once.)
      const seen = new Set<string>();
      for (const offer of found.flat()) {
        if (seen.has(offer.space)) continue;
        seen.add(offer.space);
        if (!offer.own || offer.removed) offers.push(offer);
        else {
          await this.put(offer);
          added.push(offer.name);
        }
      }
      this.offers = offers;
      await this.look();
      return added;
    });
  }

  /** It is here, but its folder couldn't be read at the start: never made a second time. */
  private unread(space: string): boolean {
    return this.options.workspace.spacesUnread && this.known.has(space);
  }

  private async ask(account: string, left: ReadonlySet<string>): Promise<readonly SpaceOffer[]> {
    const store = this.options.storeFor(account);
    if (!store) return [];
    try {
      const mines = (await store.mines()).filter(
        ({ space }) => !this.links.has(space) && !this.unread(space),
      );
      const offers = await Promise.all(
        mines.map((mine) =>
          spaceOffer(store, account, mine, left.has(mine.space), new Date(this.now())).catch(
            (error: unknown) => {
              // One that can't be asked hides no other; the network or the sign-in stops them all.
              if (!(error instanceof SpaceStoreError) || !['other', 'gone'].includes(error.problem))
                throw error;
              return null;
            },
          ),
        ),
      );
      return offers.flatMap((offer) => offer ?? []);
    } catch (error) {
      this.options.log?.(`spaces: not looked for: ${String(error)}`);
      return [];
    }
  }

  /** Adds an offered space; resolves once its first round ran. */
  async add(offer: SpaceOffer): Promise<void> {
    await this.inTurn(async () => {
      if (this.links.has(offer.space) || this.unread(offer.space)) return;
      await this.put(offer);
      this.offers = this.offers.filter(({ space }) => space !== offer.space);
    });
    await this.sync.request(offer.space);
    await this.look();
  }

  private async put({
    space,
    name,
    account,
    fileId,
    filesId,
    mineId,
    own,
  }: SpaceOffer): Promise<void> {
    const { provider, address } = readAccountKey(account);
    // A new folder: a base of an earlier time here would delete for everyone what it lacks.
    await new PhoneSpaceData(this.options.files, space).reset();
    const here = this.options.workspace.spaces().some(({ id }) => id === space);
    const shown = here ? name : this.free(name);
    await this.options.workspace.addSpace({ id: space, name: shown, extra: {} });
    // (Stopped in between: the space has no link, and is found and linked at the next look.)
    await new PhoneSpaceData(this.options.files, space).writeLink({
      space,
      provider,
      account: address,
      fileId,
      mineId,
      ...(filesId !== undefined && { filesId }),
      extra: { owned: own, ...(shown !== name && { sharedName: name }) },
    });
    await this.sync.reload();
    void this.sync.request(space);
  }
}
