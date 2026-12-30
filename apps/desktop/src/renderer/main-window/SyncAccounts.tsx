/**
 * Settings → Sync & accounts (SYNC-01, SPACE-10; mockup 19): what you want to do first (sync your
 * own lists, share lists with people), then the accounts behind both, each with one line about what
 * it syncs. A sign-in waits, fails or is asked for again in the row it belongs to. Its questions are
 * here too: Start syncing, Stop syncing and Disconnect.
 */
import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { AccountView, ListSummary, SpaceView } from '../../shared/ipc.js';
import {
  NEEDS_APPROVAL,
  otherPlace,
  PROVIDERS,
  providerOf,
  type Provider,
} from '../../shared/providers.js';
import { syncedAgo, type SyncMode, type SyncStatusView } from '../../shared/sync.js';
import { announce } from '../media/media.js';
import { durationMs, reducedMotion } from '../ui/motion.js';
import { CloudIcon, PeopleIcon, PlusIcon } from './icons.js';
import { Choice, Row, rowMatches } from './SettingsRow.js';
import { MICROSOFT_ACCESS, othersIn, type AddingAccount } from './SpaceShare.js';
import { SpaceTile } from './Spaces.js';
import { act, isConnected, ProblemRow, SyncDialog, useMinute } from './Sync.js';
import {
  accountLabel,
  goesOn,
  inOrder,
  isPaused,
  movingText,
  OWN_FOLDER,
  ownLists,
  sameAddress,
  sharedNow,
  spacesWith,
  usedFor,
  whenMoved,
} from './sync-accounts-text.js';

/** The section's name (SETTINGS_SECTIONS; messages that send you here say it too). */
export const SYNC_ACCOUNTS = 'Sync & accounts';

/** Where a provider lists the apps an account lets in: ending Flint's access on every device. */
const ACCESS_PAGES: Readonly<Record<Provider, { readonly name: string; readonly url: string }>> = {
  google: { name: 'your Google Account', url: 'https://myaccount.google.com/connections' },
  microsoft: {
    name: 'your Microsoft account',
    url: 'https://account.microsoft.com/privacy/app-access',
  },
};

interface Present<T> {
  readonly key: string;
  readonly item: T;
  /** It came after the first look (it folds in), or it is on its way out (it folds away). */
  readonly motion: 'here' | 'in' | 'leaving';
}

/**
 * D-89: a list whose items fold in when they come and away when they go. One that went stays, as it
 * last was and out of reach, for as long as its motion takes; gone at once under reduce-motion.
 */
function usePresent<T>(items: readonly T[], keyOf: (item: T) => string): Present<T>[] {
  const before = useRef<readonly T[] | null>(null);
  const [came, setCame] = useState<ReadonlySet<string>>(new Set());
  const [left, setLeft] = useState<
    readonly { readonly key: string; readonly item: T; readonly at: number }[]
  >([]);
  const keys = items.map(keyOf);
  const together = keys.join('\n');
  useLayoutEffect(() => {
    const was = before.current;
    if (was === null || reducedMotion()) return;
    const known = was.map(keyOf);
    const fresh = keys.filter((key) => !known.includes(key));
    if (fresh.length > 0) setCame((now) => new Set([...now, ...fresh]));
    const gone = was
      .map((item, at) => ({ key: keyOf(item), item, at }))
      .filter(({ key }) => !keys.includes(key));
    if (gone.length === 0) return;
    setLeft((now) => [...now.filter((each) => !gone.some(({ key }) => key === each.key)), ...gone]);
    window.setTimeout(
      () => setLeft((now) => now.filter((each) => !gone.includes(each))),
      durationMs('--fl-dur-state', 260),
    );
    // Only a change of keys moves anything; the items themselves are read as they are then.
  }, [together]);
  useLayoutEffect(() => {
    before.current = items;
  });
  const shown: Present<T>[] = items.map((item, index) => {
    const key = keys[index] ?? '';
    return { key, item, motion: came.has(key) ? 'in' : 'here' };
  });
  for (const { key, item, at } of left)
    if (!keys.includes(key))
      shown.splice(Math.min(at, shown.length), 0, { key, item, motion: 'leaving' });
  return shown;
}

/** What folds in or away with `usePresent`. */
function Fold(props: {
  readonly motion: Present<unknown>['motion'];
  readonly children: ReactNode;
}): ReactElement {
  const leaving = props.motion === 'leaving';
  return (
    <div className={`present ${props.motion}`} inert={leaving} aria-hidden={leaving || undefined}>
      <div className="present-inner">{props.children}</div>
    </div>
  );
}

/** Something didn't work, said in its row until it is tried again. */
function Problem(props: { readonly text: string | null }): ReactElement {
  const shown = usePresent(props.text === null ? [] : [props.text], (text) => text);
  return (
    <>
      {shown.map(({ key, item, motion }) => (
        <Fold key={key} motion={motion}>
          <div className="space-problem" role={motion === 'leaving' ? undefined : 'alert'}>
            {item}
          </div>
        </Fold>
      ))}
    </>
  );
}

/**
 * A row's buttons. They change with what the row is doing (`state`): when the one with the focus is
 * replaced (Start syncing… by Cancel), the first of the new ones takes it.
 */
function Controls(props: { readonly state: string; readonly children: ReactNode }): ReactElement {
  const box = useRef<HTMLSpanElement>(null);
  const held = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const was = held.current;
    if (!was || was.isConnected) return;
    held.current = null;
    if (document.activeElement === document.body)
      box.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [props.state]);
  return (
    <span
      ref={box}
      className="settings-buttons"
      onFocus={(event) => (held.current = event.target)}
      onBlur={() => (held.current = null)}
    >
      <span className="settings-buttons sync-changing" key={props.state}>
        {props.children}
      </span>
    </span>
  );
}

export function Button(props: {
  readonly kind: 'primary' | 'secondary' | 'quiet';
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      className={`${props.kind}-button`}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** A row's line in the state it is in: another state's comes in where the old one was. */
const Says = (props: { readonly state: string; readonly children: ReactNode }): ReactElement => (
  <span className="sync-changing" key={props.state}>
    {props.children}
  </span>
);

/** Copies Microsoft's approval page, to send to an organisation's administrator (D-190 Q17). */
export const copyApproval = (): void => {
  void window.flintMain.spaceJoinAnswer('copy');
  announce('Approval link copied');
};

/** A sign-in open in the browser. `why`: what Microsoft's page asks for, when it isn't everything. */
const Waiting = (props: { readonly provider: Provider; readonly why?: string }): ReactElement => (
  <>
    <span className="sync-waiting">
      <i className="sync-pulse" />
      Waiting for {PROVIDERS[props.provider].account}. Finish signing in in your browser.
    </span>
    {props.provider === 'microsoft' && (
      <>
        <span className="sync-waiting-why">{props.why ?? MICROSOFT_ACCESS}</span>
        {/* Microsoft's page for that doesn't come back to Flint (D-222). */}
        <span className="sync-waiting-why">
          If it says that an administrator has to approve Flint,{' '}
          <button type="button" className="subtitle-link" onClick={copyApproval}>
            copy the approval link
          </button>{' '}
          and send it to them.
        </span>
      </>
    )}
  </>
);

/** Accounts are round, lists and spaces square; the provider's letter tells two apart. */
const AccountMark = (props: {
  readonly provider: Provider;
  readonly className?: string;
}): ReactElement => (
  <span className={`account-mark ${props.className ?? ''}`} aria-hidden="true">
    <span className="cap">{PROVIDERS[props.provider].account.slice(0, 1)}</span>
  </span>
);

const notConnected = (provider: Provider, reason: string): string =>
  `${PROVIDERS[provider].account} wasn’t connected: ${reason}.`;

const WORDS = 'sync google drive cloud account devices backup connect';
const TEXTS = {
  own: { name: 'Sync your own lists', words: `${WORDS} start stop notes` },
  problem: { name: 'Needs attention', words: WORDS },
  what: { name: 'What syncs', words: `${WORDS} everything chosen` },
  chosen: { name: 'Chosen items', words: `${WORDS} chosen choose` },
  devices: { name: 'Devices', words: `${WORDS} devices pc phone android version` },
  where: {
    name: 'Where',
    words: `${WORDS} folder my drive onedrive open switch move change place markdown`,
  },
  share: {
    name: 'Share lists with people',
    words: 'share shared space people invite google drive onedrive',
  },
} as const;
const ACCOUNT_WORDS = 'account accounts google microsoft onedrive drive sign in disconnect';

export function SyncAccounts(props: {
  readonly filter: string;
  readonly sync: SyncStatusView;
  /** "3 lists, 1 note, 1 group" and the chosen items' names. */
  readonly syncSummary: string;
  readonly syncChosen: string;
  readonly spaces: readonly SpaceView[];
  readonly accounts: readonly AccountView[];
  readonly adding: AddingAccount;
  readonly onStart: () => void;
  /** Try again: the last start that failed, as it was chosen. */
  readonly onStartAgain: () => void;
  /** Whose sign-in that was. */
  readonly startedWith: Provider;
  readonly onStop: () => void;
  /** Switch to the other place: asked first. */
  readonly onSwitch: () => void;
  /** Try again: the last switch, with the same account. */
  readonly onSwitchAgain: () => void;
  readonly onMode: (mode: SyncMode) => void;
  readonly onChoose: () => void;
  readonly onShare: () => void;
  readonly onSignInAgain: (account: AccountView) => void;
  readonly onDisconnect: (account: AccountView) => void;
}): ReactElement | null {
  const { sync, spaces, adding } = props;
  const accounts = inOrder(props.accounts);
  const now = useMinute();
  // Your own lists' sign-in is over (Google asks again), also while it is being renewed.
  const paused = isPaused(sync);
  // With an account connected, a sign-in is that one's (whoever noticed that it was needed).
  const renewing = sync.signing?.why === 'again';
  /** Another PC moved your lists: here they wait. */
  const moved = sync.moved !== null && sync.moving === null;
  const on = !moved && (isConnected(sync) || paused || renewing || sync.signing?.why === 'switch');
  const signedOut = (account: AccountView): boolean =>
    account.signedOut || (account.personal && paused);
  const own = {
    sync,
    summary: props.syncSummary,
    chosen: props.syncChosen,
  };
  const wells = usePresent(on ? [own] : [], () => 'own');
  const rows = usePresent(accounts, (account) => account.key);
  const add = {
    name: accounts.length > 0 ? 'Add another account' : 'No accounts yet',
    words: `add an account ${ACCOUNT_WORDS}`,
  };
  const accountText = (account: AccountView): { name: string; words: string } => ({
    name: accountLabel(account),
    words: `${ACCOUNT_WORDS} ${account.personal ? 'your own lists' : ''} ${account.spaces.join(' ')}`,
  });

  // A section found by its own name shows all its rows, as every section does.
  const named = SYNC_ACCOUNTS.toLowerCase().includes(props.filter);
  const filter = named ? '' : props.filter;
  const inWell = [TEXTS.what, TEXTS.chosen, TEXTS.devices, TEXTS.where, TEXTS.problem].some(
    (text) => rowMatches(text, filter),
  );
  const accountsMatch = [add, ...accounts.map(accountText)].some((text) =>
    rowMatches(text, filter),
  );
  if (
    !accountsMatch &&
    ![TEXTS.own, TEXTS.share].some((text) => rowMatches(text, filter)) &&
    !(on && inWell)
  )
    return null;

  const ready = accounts.filter((account) => !account.signedOut);
  const ownRow = (): ReactElement => {
    const line = (
      state: string,
      mark: Parameters<typeof CloudIcon>[0]['mark'],
      says: ReactNode,
      buttons: ReactNode,
      problem: string | null = null,
    ): ReactElement => (
      <Row
        {...TEXTS.own}
        filter={filter}
        className={problem === null ? 'sync-own' : 'sync-own top'}
        lead={
          <span className="account-lead">
            <span className="tile settings-tile sync-cloud" key={mark ?? 'none'}>
              <CloudIcon size={16} width={1.9} mark={mark ?? 'none'} />
            </span>
            {state === 'moved' && <span className="sync-dot" />}
          </span>
        }
        note={<Says state={state}>{says}</Says>}
        extra={<Problem text={problem} />}
      >
        {buttons && <Controls state={state}>{buttons}</Controls>}
      </Row>
    );
    const why =
      'Lists and notes outside your spaces, the same on all your devices, through Google Drive or OneDrive. Only you see them.';
    if (sync.phase === 'unavailable')
      return line('unavailable', 'none', 'Not set up in this build.', null);
    const { signing, moving } = sync;
    if (signing && signing.why !== 'again')
      return line(
        `waiting-${signing.why}`,
        signing.why === 'follow' ? 'alert' : signing.why === 'switch' ? 'check' : 'none',
        <Waiting
          provider={signing.provider}
          why={
            signing.why === 'follow' && sync.moved
              ? `${OWN_FOLDER} Use the account that ${sync.moved.device} uses.`
              : OWN_FOLDER
          }
        />,
        <Button kind="secondary" onClick={() => void act({ kind: 'cancel-connect' })}>
          Cancel
        </Button>,
      );
    if (moving)
      return line(
        moving.settled ? 'finishing' : 'moving',
        'arrow',
        <>
          <span className="sync-waiting">
            <i className="sync-pulse" />
            {movingText(moving)}
          </span>
          <span className="sync-waiting-why">
            {moving.settled
              ? 'Your other devices know already: Flint finishes this by itself.'
              : `You can go on working. ${providerOf(sync).cloud} stays in use until everything has arrived.`}
          </span>
        </>,
        moving.settled ? null : (
          <Button kind="secondary" onClick={() => void act({ kind: 'cancel-switch' })}>
            Cancel
          </Button>
        ),
      );
    if (sync.moved) {
      const { provider, device, at } = sync.moved;
      const going = sync.phase === 'syncing';
      return line(
        going ? 'going' : 'moved',
        'alert',
        <>
          <b>Paused: your lists moved to {PROVIDERS[provider].cloud}</b>
          {device === '' ? ' ' : ` on ${device}, `}
          {whenMoved(at, now)}. Changes you make here wait, and go along when you switch.
        </>,
        <>
          {sync.switchOther && (
            <Button
              kind="primary"
              disabled={going}
              onClick={() => void act({ kind: 'follow', other: true })}
            >
              Try another account
            </Button>
          )}
          {!sync.switchOther && (
            <Button kind="primary" disabled={going} onClick={() => void act({ kind: 'follow' })}>
              {going ? 'Switching…' : 'Switch this PC too…'}
            </Button>
          )}
          <Button kind="quiet" onClick={props.onStop}>
            Stop syncing…
          </Button>
        </>,
        sync.switchError,
      );
    }
    const last = sync.lastSync === null ? '' : ` Last synced ${syncedAgo(sync.lastSync, now)}.`;
    if (paused)
      return line(
        'paused',
        'alert',
        <>
          <b>Paused</b> until you sign in to {sync.email ?? providerOf(sync).account} again, below.
          {last}
        </>,
        <Button kind="quiet" onClick={props.onStop}>
          Stop syncing…
        </Button>,
      );
    if (sync.phase === 'setup')
      return line(
        'setup',
        'none',
        `${providerOf(sync).account} · ${sync.email ?? ''} is connected. Choose what should sync to start.`,
        <Button kind="primary" onClick={props.onStart}>
          Start syncing…
        </Button>,
      );
    if (sync.phase === 'disconnected') {
      const failed = sync.connectError;
      return line(
        failed === null ? 'off' : 'failed',
        'none',
        <>
          {why}
          {failed === null && ready.length > 0 && (
            <span className="sync-ready">
              <b>
                {ready.length === 1 && ready[0]
                  ? `${accountLabel(ready[0])} is already connected.`
                  : 'You already connected accounts for it.'}
              </b>{' '}
              No new sign-in with {ready.length === 1 ? 'it' : 'them'}.
            </span>
          )}
        </>,
        <>
          <Button kind="primary" onClick={failed === null ? props.onStart : props.onStartAgain}>
            {failed !== null ? 'Try again' : 'Start syncing…'}
          </Button>
          {failed === NEEDS_APPROVAL && (
            <Button kind="quiet" onClick={copyApproval}>
              Copy approval link
            </Button>
          )}
        </>,
        failed === null ? null : `${notConnected(props.startedWith, failed)} Nothing changed.`,
      );
    }
    const how =
      sync.phase === 'syncing'
        ? 'Syncing…'
        : sync.phase === 'offline'
          ? 'Offline: changes sync when you’re back.'
          : sync.phase === 'attention'
            ? 'Needs attention.'
            : sync.lastSync === null
              ? 'Not synced yet.'
              : `Synced ${syncedAgo(sync.lastSync, now)}.`;
    if (sync.switchError !== null)
      return line(
        'switch-failed',
        'check',
        `On, with ${providerOf(sync).cloud} · ${sync.email ?? ''}. ${how}`,
        <>
          <Button kind="primary" onClick={props.onSwitchAgain}>
            Try again
          </Button>
          <Button kind="quiet" onClick={() => void act({ kind: 'cancel-switch' })}>
            Not now
          </Button>
        </>,
        `Your lists didn’t move. ${sync.switchError}`,
      );
    return line(
      'on',
      sync.phase === 'attention' ? 'alert' : sync.phase === 'offline' ? 'slash' : 'check',
      `On, with ${providerOf(sync).cloud} · ${sync.email ?? ''}. ${how}`,
      <>
        <Button
          kind="secondary"
          disabled={sync.phase === 'syncing'}
          onClick={() => void act({ kind: 'sync-now' })}
        >
          Sync now
        </Button>
        <Button kind="quiet" onClick={props.onStop}>
          Stop syncing…
        </Button>
      </>,
    );
  };

  const accountRow = (account: AccountView): ReactElement => {
    const { provider } = account;
    const out = signedOut(account);
    const names = spacesWith(account, spaces).map((space) => space.name);
    // Personal's sign-in is sync's own; the others' is the one Add an account opens.
    const busy = account.personal
      ? renewing
      : adding.provider !== null && adding.account === account.key;
    const failed = account.personal
      ? sync.connectError
      : adding.failed?.account === account.key
        ? adding.failed.reason
        : null;
    const state = busy ? 'waiting' : out ? (failed === null ? 'out' : 'failed') : 'here';
    const label = accountLabel(account);
    const [first = '', address = ''] = [providerOf(account).account, ` · ${account.email}`];
    return (
      <Row
        {...accountText(account)}
        filter={filter}
        className={out && !busy ? 'sync-account-row top' : 'sync-account-row'}
        label={
          <span className="account-label" title={label}>
            <span className="account-provider">{first}</span>
            <span className="account-address">{address}</span>
          </span>
        }
        lead={
          <span className="account-lead">
            <AccountMark provider={provider} />
            {out && <span className="sync-dot" />}
          </span>
        }
        note={
          <Says state={state}>
            {busy ? (
              <Waiting
                provider={provider}
                {...(account.personal && account.folderOnly && { why: OWN_FOLDER })}
              />
            ) : (
              <span title={names.length > 3 ? usedFor(account.personal, names, names.length) : ''}>
                {usedFor(account.personal, names)}
                {account.folderOnly && ' Can open only its folder Apps › Flint.'}
              </span>
            )}
          </Says>
        }
        extra={
          <Problem
            text={
              !out || busy
                ? null
                : failed === null
                  ? `Not syncing: ${first} asks you to sign in again. Your changes wait on this PC.`
                  : `${notConnected(provider, failed)} Your changes wait on this PC.`
            }
          />
        }
      >
        <Controls state={state}>
          {busy ? (
            <Button
              kind="secondary"
              onClick={() =>
                account.personal ? void act({ kind: 'cancel-connect' }) : adding.cancel()
              }
            >
              Cancel
            </Button>
          ) : (
            <>
              {out && (
                <Button kind="primary" onClick={() => props.onSignInAgain(account)}>
                  {failed === null ? 'Sign in again' : 'Try again'}
                </Button>
              )}
              <Button kind="quiet" onClick={() => props.onDisconnect(account)}>
                Disconnect…
              </Button>
            </>
          )}
        </Controls>
      </Row>
    );
  };

  const addRow = (): ReactElement => {
    const waiting = adding.account === null ? adding.provider : null;
    const failed = waiting === null && adding.failed?.account === null ? adding.failed : null;
    const provider = waiting ?? failed?.provider ?? null;
    const state = waiting ? `waiting-${waiting}` : failed ? `failed-${failed.provider}` : 'add';
    return (
      <Row
        {...add}
        filter={filter}
        className={failed ? 'sync-add-row top' : 'sync-add-row'}
        label={provider === null ? add.name : PROVIDERS[provider].account}
        lead={
          provider === null ? (
            <span className="tile settings-tile">
              <PlusIcon size={15} />
            </span>
          ) : (
            <AccountMark provider={provider} className="pending" />
          )
        }
        note={
          failed ? null : (
            <Says state={state}>
              {waiting ? (
                <Waiting provider={waiting} />
              ) : accounts.length > 0 ? (
                'Only needed for a space in a different Google or Microsoft account.'
              ) : (
                'You don’t need to add one first: Flint asks when you sync or share.'
              )}
            </Says>
          )
        }
        extra={
          <Problem
            text={
              failed ? `${notConnected(failed.provider, failed.reason)} Nothing changed.` : null
            }
          />
        }
      >
        <Controls state={state}>
          {waiting ? (
            <Button kind="secondary" onClick={adding.cancel}>
              Cancel
            </Button>
          ) : failed ? (
            <>
              <Button kind="primary" onClick={() => adding.add(failed.provider)}>
                Try again
              </Button>
              <Button kind="quiet" onClick={adding.dismiss}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button kind="secondary" onClick={() => adding.add('google')}>
                Add Google…
              </Button>
              <Button kind="secondary" onClick={() => adding.add('microsoft')}>
                Add Microsoft…
              </Button>
            </>
          )}
        </Controls>
      </Row>
    );
  };

  const shared = spaces
    .filter((space) => space.kind === 'people' && !space.ended)
    .map((space) => ({ name: space.name, with: othersIn(space) }));
  return (
    <section
      className="card settings-section sync-accounts"
      id="settings-sync"
      aria-label={SYNC_ACCOUNTS}
    >
      <div className="panel-label settings-section-label">{SYNC_ACCOUNTS}</div>
      {ownRow()}
      {inWell &&
        wells.map(({ key, item, motion }) => (
          <Fold key={key} motion={motion}>
            <OwnSettings
              {...item}
              filter={filter}
              now={now}
              onMode={props.onMode}
              onChoose={props.onChoose}
              onSwitch={props.onSwitch}
            />
          </Fold>
        ))}
      <Row
        {...TEXTS.share}
        filter={filter}
        className="sync-share"
        lead={
          <span className="tile settings-tile">
            <PeopleIcon size={16} />
          </span>
        }
        note={
          shared.length > 0
            ? `Shared now: ${sharedNow(shared)}.`
            : 'Put them in a shared space, in Google Drive or OneDrive. Everyone in it can change them.'
        }
      >
        <Button kind="secondary" onClick={props.onShare}>
          New shared space…
        </Button>
      </Row>
      {accountsMatch && (
        <div className="sync-accounts-list">
          <div className="panel-label sync-accounts-label">Accounts on this PC</div>
          {sameAddress(accounts) && (
            <div className="settings-note sync-changing sync-same-address">
              Two accounts with one address: each has its own sign-in and its own files.
            </div>
          )}
          {rows.map(({ key, item, motion }) => (
            <Fold key={key} motion={motion}>
              {accountRow(item)}
            </Fold>
          ))}
          {addRow()}
        </div>
      )}
    </section>
  );
}

/** What belongs to Sync your own lists, on the well under it: only while they sync. */
function OwnSettings(props: {
  readonly sync: SyncStatusView;
  readonly summary: string;
  readonly chosen: string;
  readonly filter: string;
  readonly now: number;
  readonly onMode: (mode: SyncMode) => void;
  readonly onChoose: () => void;
  readonly onSwitch: () => void;
}): ReactElement {
  const { sync, filter, now } = props;
  const place = providerOf(sync);
  const other = PROVIDERS[otherPlace(sync.provider)];
  return (
    <div className="sync-under">
      {sync.problem && !isPaused(sync) && (
        <Row
          {...TEXTS.problem}
          filter={filter}
          note={<ProblemRow problem={sync.problem} provider={sync.provider} />}
        />
      )}
      <Row {...TEXTS.what} filter={filter} note="Everything, or only what you choose.">
        <Choice
          label="What syncs"
          value={sync.mode ?? 'chosen'}
          options={[
            { value: 'everything', label: 'Everything' },
            { value: 'chosen', label: 'Chosen items' },
          ]}
          onChange={(mode) => {
            if (mode !== sync.mode) props.onMode(mode);
          }}
        />
      </Row>
      {sync.mode === 'chosen' && (
        <Row
          {...TEXTS.chosen}
          filter={filter}
          className="sync-changing"
          note={
            props.summary === 'Nothing'
              ? 'Nothing chosen yet. Turn sync on for a list, note or group from its right-click menu, or here.'
              : `${props.summary}: ${props.chosen}`
          }
        >
          <Button kind="secondary" onClick={props.onChoose}>
            Choose…
          </Button>
        </Row>
      )}
      {/* SYNC-02 (D-166): the devices that sync with this Drive folder. */}
      {sync.devices.length > 0 && (
        <Row
          {...TEXTS.devices}
          filter={filter}
          note={
            <span className="sync-devices">
              {sync.devices.map((entry) => (
                <span key={entry.device} className="sync-device">
                  <span className="sync-device-name">{entry.device}</span>
                  {' · '}
                  {entry.app}
                  {entry.device === sync.device ? ' · this PC' : ''}
                  {' · '}
                  {entry.behind
                    ? "can't sync until it's updated"
                    : syncedAgo(entry.seen > 0 ? entry.seen : null, now)}
                </span>
              ))}
            </span>
          }
        />
      )}
      <Row
        {...TEXTS.where}
        filter={filter}
        note={
          <span className="sync-changing" key={sync.provider}>
            {place.cloud} · <span className="sync-folder-path">{sync.folderPath ?? ''}</span>
          </span>
        }
      >
        {sync.moving === null && (
          <span className="settings-buttons">
            <Button
              kind="quiet"
              disabled={sync.folderId === null}
              onClick={() => void act({ kind: 'open-drive' })}
            >
              Open in {place.short}
            </Button>
            <Button
              kind="secondary"
              disabled={sync.mode === null || sync.signing !== null || isPaused(sync)}
              onClick={props.onSwitch}
            >
              Switch to {other.cloud}…
            </Button>
          </span>
        )}
      </Row>
    </div>
  );
}

/** Stop syncing your own lists on this PC? The account stays, and its spaces go on (mockup 19, 7b). */
export function StopOwnDialog(props: {
  readonly email: string | null;
  readonly provider: Provider;
  /** The spaces that sync with the same account, by name. */
  readonly spaces: readonly string[];
  readonly onStop: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const title = 'Stop syncing your own lists on this PC?';
  const stop = (close: () => void): void => {
    props.onStop();
    close();
  };
  return (
    <SyncDialog
      label={title}
      className="sync-stop sync-stop-own"
      onClose={props.onClose}
      onEnter={stop}
      giveBack
    >
      {(close) => (
        <>
          <div className="space-dialog-head">
            <span className="tile sync-question-tile">
              <CloudIcon size={19} width={1.9} mark="slash" />
            </span>
            <span className="space-dialog-title">{title}</span>
          </div>
          <span className="sync-stop-text">
            They stay here and in {PROVIDERS[props.provider].cloud}, and your other devices go on
            syncing them.{' '}
            <b>
              {PROVIDERS[props.provider].account} · {props.email ?? ''} stays connected
              {props.spaces.length > 0 ? ':' : '.'}
            </b>
            {props.spaces.length > 0 && ` ${goesOn(props.spaces)}`}
          </span>
          <div className="sync-dialog-foot">
            <Button kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" onClick={() => stop(close)}>
              Stop syncing
            </Button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/**
 * Disconnect <provider> on this PC? (mockup 19, 7): what stops syncing here, by name, and that the
 * other devices stay signed in: Flint only forgets the account here.
 */
export function DisconnectDialog(props: {
  readonly account: AccountView;
  readonly sync: SyncStatusView;
  readonly lists: readonly ListSummary[];
  readonly spaces: readonly SpaceView[];
  readonly onDisconnect: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { account } = props;
  const provider = providerOf(account);
  const page = ACCESS_PAGES[account.provider];
  const title = `Disconnect ${provider.account} on this PC?`;
  // As they were when it was asked: they go from the lists as the account does.
  const [stops] = useState(() => ({
    own: account.personal ? ownLists(props.sync, props.lists) : null,
    spaces: spacesWith(account, props.spaces),
  }));
  const any = stops.own !== null || stops.spaces.length > 0;
  const go = (close: () => void): void => {
    props.onDisconnect();
    close();
  };
  return (
    <SyncDialog
      label={title}
      className="sync-stop sync-disconnect"
      onClose={props.onClose}
      onEnter={go}
      giveBack
    >
      {(close) => (
        <>
          <div className="space-dialog-head">
            <AccountMark provider={account.provider} className="big" />
            <div className="space-dialog-titles">
              <span className="space-dialog-title">{title}</span>
              <span className="space-dialog-sub" title={account.email}>
                {account.email}
              </span>
            </div>
          </div>
          {any && (
            <>
              <span className="space-field-label">These stop syncing here</span>
              <div className="space-well sync-stops">
                {stops.own && (
                  <div className="sync-stops-row">
                    <SpaceTile space={{ name: 'Personal', kind: 'personal' }} />
                    <span className="sync-stops-name">Your own lists</span>
                    <span className="sync-stops-more">
                      · {stops.own.syncing === 0 ? 'nothing chosen yet' : stops.own.synced}
                    </span>
                  </div>
                )}
                {stops.spaces.map((space) => (
                  <div className="sync-stops-row" key={space.id}>
                    <SpaceTile space={space} />
                    <span className="sync-stops-name">{space.name}</span>
                    <span className="sync-stops-more">· {sharedWith(space)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          <span className="sync-stop-text">
            {any
              ? `Nothing is deleted: they stay on this PC and in ${provider.cloud}. `
              : 'Nothing syncs with it on this PC. '}
            <b>Your other devices stay signed in</b>
            {any ? ' and go on syncing. Connect the account again to carry on here.' : '.'}
          </span>
          <span className="sync-stop-text">
            To end Flint’s access on every device, remove it in{' '}
            <button
              type="button"
              className="subtitle-link"
              onClick={() => window.flintMain.openLink(page.url)}
            >
              {page.name}
            </button>
            .
          </span>
          <div className="sync-dialog-foot">
            <Button kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" onClick={() => go(close)}>
              Disconnect on this PC
            </Button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** "shared with Sam and Nino", "your devices". */
function sharedWith(space: SpaceView): string {
  if (space.kind !== 'people') return 'your devices';
  const others = othersIn(space);
  return others.length > 0 ? `shared with ${others.join(', ')}` : 'shared';
}
