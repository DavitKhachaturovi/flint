import Constants from 'expo-constants';

import {
  accountKey,
  ChangeFeed,
  delivered,
  googleSpaceStore,
  oneDriveFeed,
  oneDriveSpaceStore,
  readAccountKey,
  type FeedSource,
} from '@flint/core/space-sync';
import { PERSONAL_SPACE, type JoinRequest, type SpaceStore } from '@flint/core/spaces';
import { phoneCodec, phoneFiles, phoneHash, syncFiles } from '../modules/flint-files';
import { flintSystem } from '../modules/flint-system';
import { appState, saveAppState } from './app-state';
import { Accounts } from './spaces/accounts';
import { SpaceJoin, spaceProblem } from './spaces/join';
import { SpaceMoves } from './spaces/moves';
import { PhoneSpaceData } from './spaces/space-data';
import { PhoneSpaces, type LeaveKeep, type SharedSpace } from './spaces/spaces';
import { googleDrive, pickSpaceFiles, signInToGoogle } from './sync/google';
import { microsoft } from './sync/microsoft';
import { MobileData, type MobileChoice } from './sync/mobile-data';
import { SyncService } from './sync/service';
import { PhoneSide } from './sync/side';
import { SyncStore } from './sync/store';
import { isTypedIn } from './sync/typing';
import { Workspace } from './workspace/workspace';

export interface OpenFlint {
  readonly workspace: Workspace;
  readonly sync: SyncService;
  /** The accounts whose spaces are here (D-224). */
  readonly accounts: Accounts;
  readonly spaces: PhoneSpaces;
  /** Lists and notes from one space into another (SPACE-07). */
  readonly moves: SpaceMoves;
  /** An invite, from its link to the space on this phone (SPACE-06). */
  readonly joining: (request: JoinRequest) => SpaceJoin;
  /**
   * A new space, and the people it is shared with (SPACE-05). `problem`: it is made, but couldn't be
   * shared.
   */
  readonly makeSpace: (
    name: string,
    account: string | null,
    people: readonly string[],
  ) => Promise<{
    readonly space: string;
    readonly name: string;
    readonly answer: SharedSpace | null;
    readonly problem: string | null;
  }>;
  readonly inviteTo: (space: string, people: readonly string[]) => Promise<SharedSpace>;
  /** Leaves a space, once its last changes went up, also on mobile data (SPACE-08). */
  readonly leaveSpace: (
    space: string,
    keep: LeaveKeep,
    anyway: boolean,
    owned: boolean,
  ) => Promise<string | null>;
  /** What syncs on mobile data (D-224 Q3). */
  readonly mobile: MobileData;
  /** Asks Android again: with no screen, nothing may have said that it changed. */
  readonly lookAtNetwork: () => void;
  readonly chooseMobile: (choice: MobileChoice) => void;
  /** The first sync since the start is done. */
  readonly started: Promise<void>;
  /** Flint came to the front, or left it: what waits goes up then, and nothing is watched after. */
  readonly setFront: (front: boolean) => void;
}

/** How often each account is asked for changes while Flint is in front, as for your own lists. */
const PACE_MS = 5_000;

const folderName = (Constants.expoConfig?.extra?.['driveFolder'] as string | undefined) ?? 'Flint';
const version = Constants.expoConfig?.version ?? '';
/** Its invite links open a development Flint, never an installed one. */
const development = Constants.expoConfig?.extra?.['scheme'] === 'flint-dev';
/** As on the PC: `Flint spaces`, or `Flint spaces (development)`. */
const spacesFolder = folderName.replace(/^Flint/, 'Flint spaces');
let opening: Promise<OpenFlint> | null = null;

async function open(): Promise<OpenFlint> {
  const workspace = await Workspace.open(phoneFiles, new Date());
  // As Windows names a PC: upper case, how every device's callouts and lists show it (docs/04 §7).
  const device = flintSystem.deviceName().trim().toUpperCase() || 'PHONE';
  workspace.device = device;
  const mobile = new MobileData({
    network: flintSystem.network(),
    choice: appState().mobileData ?? 'text',
    keep: (mobileData) => saveAppState({ mobileData }),
  });
  const { mayRun, mayCarry } = mobile;
  const accounts = new Accounts({
    files: syncFiles,
    own: () => {
      const { email, provider } = sync.view;
      return email === null ? null : accountKey(provider, email);
    },
    signIn: (provider, hint) =>
      provider === 'google' ? signInToGoogle(hint) : microsoft.signIn(hint, 'all'),
    opens: async (key) => {
      const { provider, address } = readAccountKey(key);
      return provider === 'google' || (await microsoft.access(address)) === 'all';
    },
    tidy: (needed) => microsoft.keepOnly([...microsoftOf(needed), ...sync.needs('microsoft')]),
  });
  const sync: SyncService = new SyncService({
    store: new SyncStore(syncFiles),
    local: new PhoneSide({
      workspace,
      device,
      typing: isTypedIn,
      delivered: (space, id, since) =>
        delivered(
          new PhoneSpaceData(syncFiles, space),
          phoneCodec,
          id,
          spaces.sync.statuses().find((status) => status.space === space)?.lastSync,
          since,
        ),
    }),
    mayRun,
    mayCarry,
    places: {
      google: { drive: googleDrive, signIn: signInToGoogle },
      microsoft: {
        drive: microsoft.drive,
        signIn: (hint) => microsoft.signIn(hint),
        has: microsoft.has,
        // (What a space needs stays, when your own lists let go of it.)
        keepOnly: (emails) => microsoft.keepOnly([...emails, ...microsoftOf(accounts.needed())]),
      },
    },
    folderName,
    app: { name: 'Flint for Android', version },
    log: (message) => console.log(message),
  });
  workspace.onOwnChange(() => sync.changed());
  // Known before the first screen: it must not take a connected phone for one that isn't.
  await sync.load();
  await accounts.load();

  // ── Spaces (SPACE-11, D-224) ──
  const reach = new Map<string, { readonly store: SpaceStore; readonly feed: FeedSource }>();
  /** An account's spaces, and what changes in it: one client each, for as long as Flint runs. */
  const at = (key: string): { readonly store: SpaceStore; readonly feed: FeedSource } | null => {
    if (!accounts.forSpaces().includes(key)) return null;
    const known = reach.get(key);
    if (known) return known;
    const { provider, address } = readAccountKey(key);
    const { signal } = new AbortController();
    let made;
    if (provider === 'google') {
      const drive = googleDrive(address, signal);
      made = {
        store: googleSpaceStore({ drive, folderName: spacesFolder, device }),
        feed: drive,
      };
    } else {
      const drive = microsoft.client(address, signal);
      made = {
        store: oneDriveSpaceStore({ drive, folderName: spacesFolder }),
        feed: oneDriveFeed(drive, () => spaces.sync.spaceFileIds(key)),
      };
    }
    reach.set(key, made);
    return made;
  };
  const spaces: PhoneSpaces = new PhoneSpaces({
    workspace,
    files: syncFiles,
    accounts: () => accounts.forSpaces(),
    storeFor: (key) => at(key)?.store ?? null,
    device: { device, app: 'Flint for Android', version },
    typing: isTypedIn,
    codec: phoneCodec,
    hash: phoneHash,
    offered: sync.offers,
    bring: () => void setTimeout(() => void sync.request(), 1_000),
    mayRun,
    mayCarry,
    log: (message) => console.log(message),
  });
  const feed = new ChangeFeed({
    sources: () =>
      new Map(
        (mayRun() ? accounts.forSpaces() : []).flatMap((key) => {
          const there = at(key);
          return there ? [[key, there.feed] as const] : [];
        }),
      ),
    pace: () => PACE_MS,
    onChanges: (account, fileIds, mines) => {
      spaces.sync.remoteChanged(account, fileIds);
      const known = spaces.sync.spaceFileIds(account);
      // One of your other devices may have made a space, or was given one (D-195).
      if (mines && [...fileIds].some((id) => !known.has(id))) void spaces.findMore();
    },
    onGap: (account) => {
      spaces.sync.accountGap(account);
      void spaces.findMore();
    },
    log: (message) => console.log(message),
  });
  workspace.onOwnChange(() => spaces.sync.changed());
  spaces.subscribe(() => sync.spacesChanged());
  workspace.filesLate = (space) => {
    const synced =
      space === PERSONAL_SPACE
        ? sync.view.email !== null
        : spaces.view.some(({ id, status }) => id === space && status !== null);
    if (!synced) return null;
    if (mobile.view.network === 'none')
      return 'Its pictures aren’t on this phone yet. Try again once you’re online.';
    return mobile.view.filesWait
      ? 'Its pictures wait for Wi-Fi. Open it and tap Get now, or do this on Wi-Fi.'
      : null;
  };
  const goOn = (may: boolean): void => {
    if (!may) return;
    void sync.request();
    void spaces.sync.requestAll();
    void spaces.findMore();
    void feed.fresh();
  };
  flintSystem.addListener('onNetwork', ({ network }) => goOn(mobile.on(network)));
  const lookAtNetwork = (): void => goOn(mobile.on(flintSystem.network()));
  // (It may have changed since the start.)
  lookAtNetwork();
  // (One address may be at Google and at Microsoft: the account, not the address.)
  const ownKey = (): string | null =>
    sync.view.email === null ? null : accountKey(sync.view.provider, sync.view.email);
  let own = ownKey();
  sync.subscribe(() => {
    if (ownKey() === own) return;
    own = ownKey();
    void accounts.settle().then(() => spaces.findMore());
  });
  accounts.subscribe(() => {
    // (Those of an account whose spaces are off don't sync, and say so; others may again.)
    void spaces.sync.reload().then(() => spaces.shown());
    void spaces.findMore();
    void feed.fresh();
  });
  await accounts.settle();
  await spaces.shown();
  const started = Promise.all([sync.request(), spaces.start()]).then(() => undefined);
  return {
    workspace,
    sync,
    accounts,
    spaces,
    moves: new SpaceMoves({ workspace, files: syncFiles, sync, spaces }),
    joining: (invite) =>
      new SpaceJoin(invite, {
        accounts: (provider) =>
          accounts.forSpaces().filter((key) => readAccountKey(key).provider === provider),
        look: spaces.lookAt,
        copy: (space) => spaces.ownCopy(space),
        drop: async (space) => void (await spaces.leave(space, 'remove')),
        page: async ({ provider, spaceFile, filesFile }) => {
          if (provider === 'microsoft') return accounts.add(provider);
          const address = await pickSpaceFiles([spaceFile, filesFile]);
          return address === null ? null : accounts.keep(provider, address);
        },
        join: async (account, files, inside) => {
          const joined = await spaces.join(account, files, inside);
          // (Asked for: its lists come now, also where nothing else syncs on mobile data.)
          if (!joined.already) void mobile.once(() => spaces.sync.request(joined.space));
          return joined;
        },
      }),
    makeSpace: (rawName, account, people) =>
      mobile.once(async () => {
        const space = await spaces.create(rawName, account);
        const name = spaces.view.find(({ id }) => id === space)?.name ?? rawName;
        if (account === null || people.length === 0)
          return { space, name, answer: null, problem: null };
        try {
          const answer = await spaces.invite(space, people, development);
          return { space, name, answer, problem: null };
        } catch (error) {
          const why = spaceProblem(error, readAccountKey(account).provider);
          return {
            space,
            name,
            answer: null,
            problem: `${name} is made, but not shared yet. ${why}`,
          };
        }
      }),
    inviteTo: (space, people) => mobile.once(() => spaces.invite(space, people, development)),
    leaveSpace: (space, keep, anyway, owned) =>
      mobile.once(() => spaces.leave(space, keep, anyway, owned)),
    mobile,
    chooseMobile: (choice) => goOn(mobile.choose(choice)),
    started,
    lookAtNetwork,
    setFront: (front) => {
      if (front) lookAtNetwork();
      sync.setFront(front);
      if (front) feed.start();
      else feed.stop();
      void spaces.sync.requestAll();
    },
  };
}

/** The addresses of the Microsoft accounts among these. */
function microsoftOf(keys: readonly string[]): string[] {
  return keys.flatMap((key) => {
    const { provider, address } = readAccountKey(key);
    return provider === 'microsoft' ? [address] : [];
  });
}

/** One Flint for the screens and for a sync in the background: the files have one owner. */
export function openFlint(): Promise<OpenFlint> {
  opening ??= open().catch((error: unknown) => {
    opening = null;
    throw error;
  });
  return opening;
}
