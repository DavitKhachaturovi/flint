/**
 * Where your own lists sync (SYNC-01, D-197; mockup 19, 4b, 4c, 8, 8b): the questions of Start
 * syncing… (where, then what) and of switching to the other place.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import type { AccountView } from '../../shared/ipc.js';
import {
  otherPlace,
  PLACE_PATHS,
  PROVIDERS,
  providerOf,
  type Provider,
} from '../../shared/providers.js';
import type { SyncMode, SyncStatusView } from '../../shared/sync.js';
import { CheckIcon, CloudIcon, FolderIcon, PcIcon, PeopleIcon } from './icons.js';
import { goesOn, accountsAt, whenMoved } from './sync-accounts-text.js';
import { Button } from './SyncAccounts.js';
import { ModeOptions, SyncDialog } from './Sync.js';

const PLACES: readonly Provider[] = ['google', 'microsoft'];

/** Which of a place's accounts: the connected ones in turn, then a sign-in in the browser (null). */
function useAccountAt(
  accounts: readonly AccountView[],
  provider: Provider,
): {
  readonly account: AccountView | null;
  /** The next one, as the link says it; null when there is only the sign-in. */
  readonly next: { readonly label: string; readonly go: () => void } | null;
} {
  const known = accountsAt(accounts, provider);
  const [at, setAt] = useState(0);
  const account = known[at] ?? null;
  const after = known[at + 1] ?? (account === null ? known[0] : undefined);
  return {
    account,
    next:
      known.length === 0
        ? null
        : {
            label: after ? `Use ${after.email}` : 'Another account…',
            go: () => setAt(account === null ? 0 : at + 1),
          },
  };
}

/** What Microsoft will ask for, before its page opens. */
const FolderNote = (): ReactElement => (
  <span className="sync-stop-text sync-changing sync-folder-note">
    <b>Microsoft asks for one folder of Flint’s own.</b> Flint can’t open the rest of your OneDrive.
    It asks for more only if you make or join a shared space there.
  </span>
);

/** Start syncing…: where your own lists go, then what syncs. */
export function StartDialog(props: {
  readonly accounts: readonly AccountView[];
  readonly onStart: (provider: Provider, account: string | null, mode: SyncMode) => void;
  readonly onClose: () => void;
}): ReactElement {
  const at = {
    google: useAccountAt(props.accounts, 'google'),
    microsoft: useAccountAt(props.accounts, 'microsoft'),
  };
  // Where an account is connected already, Google first.
  const [place, setPlace] = useState<Provider>(() =>
    at.google.account === null && at.microsoft.account !== null ? 'microsoft' : 'google',
  );
  const [mode, setMode] = useState<SyncMode>('chosen');
  const { account } = at[place];
  const start = (close: () => void): void => {
    props.onStart(place, account?.key ?? null, mode);
    close();
  };
  return (
    <SyncDialog
      label="Sync your own lists"
      className="sync-setup sync-start"
      onClose={props.onClose}
      onEnter={start}
      giveBack
    >
      {(close) => (
        <>
          <span className="sync-dialog-title">Sync your own lists</span>
          <span className="space-field-label">Where?</span>
          <div className="sync-options" role="radiogroup" aria-label="Where?">
            {PLACES.map((provider) => {
              const on = place === provider;
              const { account: here, next } = at[provider];
              return (
                <div className="sync-place" key={provider}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className={on ? 'sync-option on' : 'sync-option'}
                    onClick={() => setPlace(provider)}
                  >
                    <span className="sync-option-name">
                      <span className={on ? 'radio on' : 'radio'} />
                      {PROVIDERS[provider].cloud}
                    </span>
                    {here ? (
                      <span className="space-account" title={here.email}>
                        {here.email}
                      </span>
                    ) : (
                      <span className="sync-caption">Sign in in your browser</span>
                    )}
                  </button>
                  {on && next && (
                    <button type="button" className="subtitle-link" onClick={next.go}>
                      {next.label}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {place === 'microsoft' && account === null && <FolderNote />}
          <span className="space-field-label">What should sync?</span>
          <ModeOptions mode={mode} onMode={setMode} />
          <div className="sync-dialog-foot">
            <span className="sync-caption sync-foot-note">
              Goes to {PLACE_PATHS[place]}. You can switch at any time.
            </span>
            <div className="sync-dialog-buttons">
              <Button kind="quiet" onClick={close}>
                Cancel
              </Button>
              <Button kind="primary" onClick={() => start(close)}>
                {account === null ? 'Sign in and start' : 'Start syncing'}
              </Button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

const Fact = (props: {
  readonly icon: ReactElement;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="sync-stops-row sync-fact">
    <span className="sync-fact-icon">{props.icon}</span>
    <span>{props.children}</span>
  </div>
);

/** Switch your own lists to the other place?: what is copied, what stays, what your devices do. */
export function SwitchDialog(props: {
  readonly sync: SyncStatusView;
  readonly accounts: readonly AccountView[];
  /** "6 lists and notes". */
  readonly count: string;
  /** Spaces that sync, by name. */
  readonly spaces: readonly string[];
  readonly onSwitch: (to: Provider, account: string | null) => void;
  readonly onClose: () => void;
}): ReactElement {
  // As it was when it was asked.
  const [sync] = useState(props.sync);
  const to = otherPlace(sync.provider);
  const [here, there] = [providerOf(sync), PROVIDERS[to]];
  const { account, next } = useAccountAt(props.accounts, to);
  const left =
    sync.left?.provider === to &&
    (account === null || account.email.toLowerCase() === sync.left.account.toLowerCase())
      ? sync.left
      : null;
  const others = sync.devices
    .filter((each) => each.device !== sync.device)
    .map((each) => each.device);
  const title = `Switch your own lists to ${there.cloud}?`;
  const go = (close: () => void): void => {
    props.onSwitch(to, account?.key ?? null);
    close();
  };
  return (
    <SyncDialog
      label={title}
      className="sync-stop sync-switch"
      onClose={props.onClose}
      onEnter={go}
      giveBack
    >
      {(close) => (
        <>
          <div className="space-dialog-head">
            <span className="tile sync-question-tile">
              <CloudIcon size={19} width={1.9} mark="none" />
            </span>
            <div className="space-dialog-titles">
              <span className="space-dialog-title">{title}</span>
              <span className="space-dialog-sub sync-switch-account">
                {account ? (
                  account.email
                ) : (
                  <span className="sync-caption">Sign in in your browser</span>
                )}
                {next && (
                  <button type="button" className="subtitle-link" onClick={next.go}>
                    {next.label}
                  </button>
                )}
              </span>
            </div>
          </div>
          {left && (
            <div className="space-problem">
              <b>
                {there.cloud} still has your lists from when you left it{' '}
                {whenMoved(left.at, Date.now())}.
              </b>{' '}
              Your lists as they are now replace them. The old ones go to {there.trash}
              {to === 'google' ? ', which keeps them for 30 days' : ''}.
            </div>
          )}
          {to === 'microsoft' && account === null && <FolderNote />}
          <div className="space-well sync-stops">
            <Fact icon={<FolderIcon size={15} />}>
              Flint copies your {props.count} to <b>{PLACE_PATHS[to]}</b>, and checks that they
              arrived.
              {!left && ' Older copies there from an earlier switch are replaced.'}
            </Fact>
            <Fact icon={<CheckIcon size={15} />}>
              Then this PC syncs there. What’s in {here.cloud} stays, but is no longer updated.
            </Fact>
            <Fact icon={<PcIcon size={15} />}>
              {others.length === 0
                ? 'Your other devices pause, and offer to switch too.'
                : others.length === 1
                  ? `${others[0] ?? ''} pauses, and offers to switch too.`
                  : `${others.slice(0, -1).join(', ')} and ${others.at(-1) ?? ''} pause, and offer to switch too.`}
            </Fact>
            {props.spaces.length > 0 && (
              <Fact icon={<PeopleIcon size={15} />}>
                Your spaces stay where they are. {goesOn(props.spaces)}
              </Fact>
            )}
          </div>
          <div className="sync-dialog-foot">
            <Button kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" onClick={() => go(close)}>
              {left ? 'Switch and replace' : `Switch to ${there.cloud}`}
            </Button>
          </div>
        </>
      )}
    </SyncDialog>
  );
}
