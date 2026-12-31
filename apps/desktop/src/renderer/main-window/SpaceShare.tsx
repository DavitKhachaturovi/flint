/**
 * S3a in the main window (SPACE-05, SPACE-08, D-190 Q14, Q18, Q19, Q26; mockup 18's "New space",
 * "Invite", "Invite · send" and "People & sync"): New space with its kinds, Invite people, the share
 * sheet that sends the invite your way, and the space's people line and card. Main makes the
 * files, shares them and keeps the invite's links; these only ask and show. S3c (SPACE-08, D-190
 * Q13, Q14; mockup 18's "Removed"): Space settings, Leave, and the notice of a space that ended.
 */
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type {
  AccountView,
  NewSpaceRequest,
  SpaceInviteView,
  SpaceJoiningView,
  SpaceView,
} from '../../shared/ipc.js';
import { driveWhere, PROVIDERS, providerOf, type Provider } from '../../shared/providers.js';
import { syncCounts as countsText, fileSize } from '../../shared/sync.js';
import {
  AgentIcon,
  CloudIcon,
  CloseIcon,
  FolderIcon,
  LinkIcon,
  MailIcon,
  PcIcon,
  PeopleIcon,
  PinIcon,
} from './icons.js';
import { SpaceTile } from './Spaces.js';
import { act, SyncDialog, useDismiss } from './Sync.js';

/** "Sam", "Sam and Nino", "Alex, Sam and Nino". */
export function names(list: readonly string[]): string {
  return list.length < 2
    ? list.join('')
    : `${list.slice(0, -1).join(', ')} and ${list.at(-1) ?? ''}`;
}

/** The others in a space (everyone but this account), by name. */
export function othersIn(space: SpaceView): string[] {
  const me = space.account?.toLowerCase();
  return (space.people ?? [])
    .filter((person) => person.address.toLowerCase() !== me)
    .map((person) => person.name);
}

const ADDRESS = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/**
 * E-mail chips (SPACE-05): Enter, comma, space or the Add button adds one; Backspace on empty takes
 * the last. Add shows while something is typed (D-198).
 */
function PeopleField(props: {
  readonly people: readonly string[];
  readonly onChange: (people: string[]) => void;
  readonly id: string;
}): ReactElement {
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const add = (raw: string): boolean => {
    const address = raw.trim().replace(/[,;]$/, '');
    if (!ADDRESS.test(address)) return false;
    if (!props.people.some((each) => each.toLowerCase() === address.toLowerCase()))
      props.onChange([...props.people, address]);
    setText('');
    return true;
  };
  return (
    <div className="space-chips">
      {props.people.map((person) => (
        <span key={person} className="space-chip">
          {person}
          <button
            type="button"
            className="space-chip-x"
            aria-label={`Remove ${person}`}
            onClick={() => props.onChange(props.people.filter((each) => each !== person))}
          >
            <CloseIcon size={11} />
          </button>
        </span>
      ))}
      <input
        ref={field}
        id={props.id}
        className="space-chips-input"
        value={text}
        placeholder={props.people.length === 0 ? 'Add an e-mail address' : ''}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => add(text)}
        onKeyDown={(event) => {
          if ((event.key === 'Enter' || event.key === ',' || event.key === ' ') && text.trim()) {
            if (add(text)) event.preventDefault();
          } else if (event.key === 'Backspace' && text === '' && props.people.length > 0) {
            props.onChange(props.people.slice(0, -1));
          }
        }}
      />
      <button
        type="button"
        className={text.trim() === '' ? 'space-chips-add' : 'space-chips-add on'}
        title="Add (Enter)"
        tabIndex={text.trim() === '' ? -1 : 0}
        aria-hidden={text.trim() === ''}
        disabled={!ADDRESS.test(text.trim().replace(/[,;]$/, ''))}
        // The field keeps the focus, ready for the next address.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          add(text);
          field.current?.focus();
        }}
      >
        Add
        <span className="space-chips-key" aria-hidden="true">
          ↵
        </span>
      </button>
    </div>
  );
}

/**
 * Adding an account from a dialog or Settings (SPACE-10): the sign-in waiting in the browser, and
 * how the last one failed, until the next one. `account` is the one being signed in again.
 */
export interface AddingAccount {
  readonly provider: Provider | null;
  readonly account: string | null;
  readonly add: (provider: Provider) => void;
  readonly cancel: () => void;
  /** The last one's failure as a dialog says it, and what Settings says it from. */
  readonly problem: string | null;
  readonly failed: {
    readonly provider: Provider;
    readonly account: string | null;
    /** "the sign-in wasn’t finished within 2 minutes". */
    readonly reason: string;
  } | null;
  readonly dismiss: () => void;
}

/** Why Microsoft's page asks for more than Flint uses. */
export const MICROSOFT_ACCESS =
  'It asks to open and change your OneDrive files: Microsoft has no narrower permission that allows sharing. Flint only uses its “Flint spaces” folder and the spaces you join.';

/** What a sign-in waiting in the browser says in a dialog. */
export function signInNote(provider: Provider): string {
  return provider === 'google'
    ? 'Waiting for Google… Finish signing in in your browser.'
    : `Waiting for Microsoft… ${MICROSOFT_ACCESS}`;
}

/** The accounts as option cards ("Where it lives"), then adding one with either provider. */
function AccountChoice(props: {
  readonly accounts: readonly AccountView[];
  readonly account: string | null;
  readonly onPick: (key: string) => void;
  readonly adding: AddingAccount;
}): ReactElement {
  const { adding } = props;
  return (
    <div className="sync-options" role="radiogroup" aria-label="Where it lives">
      {props.accounts.map((each) => (
        <button
          key={each.key}
          type="button"
          role="radio"
          aria-checked={props.account === each.key}
          className={props.account === each.key ? 'sync-option on' : 'sync-option'}
          onClick={() => props.onPick(each.key)}
        >
          <span className="sync-option-name">
            <span className={props.account === each.key ? 'radio on' : 'radio'} />
            {providerOf(each).drive}
          </span>
          <span className="space-account">{each.email}</span>
        </button>
      ))}
      {(['google', 'microsoft'] as const).map((provider) => {
        const waiting = adding.provider === provider;
        const another = props.accounts.some((each) => each.provider === provider);
        const { drive, account } = PROVIDERS[provider];
        return (
          <button
            key={provider}
            type="button"
            className="sync-option space-add-account"
            onClick={() => (waiting ? adding.cancel() : adding.add(provider))}
          >
            <span className="sync-option-name">
              {another ? `Another ${account} account…` : `Add ${drive}…`}
            </span>
            {(waiting || !another) && (
              <span className="sync-caption space-account-note" key={waiting ? 'waiting' : 'idle'}>
                {waiting
                  ? `Waiting for ${account} in your browser. Click to cancel.`
                  : `Sign in to ${account} in your browser`}
              </span>
            )}
          </button>
        );
      })}
      {adding.provider !== null && (
        <span className="sync-caption space-account-note space-sign-in-note">
          {signInNote(adding.provider)}
        </span>
      )}
      {adding.provider === null && adding.problem !== null && (
        <div className="space-problem space-sign-in-note" role="alert">
          {adding.problem}
        </div>
      )}
    </div>
  );
}

/** The account a dialog starts with, and the one just added (it is chosen when it arrives). */
function useAccountChoice(
  accounts: readonly AccountView[],
  first: string | null = accounts[0]?.key ?? null,
): [string | null, (key: string) => void] {
  const [account, setAccount] = useState<string | null>(first);
  const known = useRef(new Set(accounts.map((each) => each.key)));
  useEffect(() => {
    const added = accounts.find((each) => !known.current.has(each.key));
    // The list arriving after the dialog opened is no account just added: its first is chosen.
    if (added) setAccount((now) => (now === null ? (accounts[0]?.key ?? null) : added.key));
    known.current = new Set(accounts.map((each) => each.key));
  }, [accounts]);
  return [account, setAccount];
}

type Kind = NewSpaceRequest['kind'];

const KINDS: readonly { kind: Kind; name: string; note: string; icon: ReactElement }[] = [
  { kind: 'local', name: 'On this PC', note: 'Only here. Nothing syncs.', icon: <PcIcon /> },
  {
    kind: 'devices',
    name: 'Your devices',
    note: 'Only you, on every device signed in to the account.',
    icon: <CloudIcon size={15} />,
  },
  {
    kind: 'people',
    name: 'With people',
    note: 'Shared: everyone in it can add, change and delete.',
    icon: <PeopleIcon size={15} />,
  },
];

/**
 * New space… (SPACE-05, D-190 Q14; mockup 18's "New space"): a name, who it's for, where it lives
 * (Your devices, With people) and people (With people). `onCreate` answers a problem or null.
 */
export function NewSpaceDialog(props: {
  /** Who it's for as it opens (Settings' New shared space…: With people). */
  readonly kind?: Kind;
  readonly accounts: readonly AccountView[];
  readonly adding: AddingAccount;
  readonly onCreate: (request: NewSpaceRequest) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>(props.kind ?? 'local');
  const [account, setAccount] = useAccountChoice(props.accounts);
  const [people, setPeople] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const provider = providerOf(props.accounts.find((each) => each.key === account));
  const title = name.trim() || 'this space';
  /** What is still missing, said when Create is pressed; null: ready. */
  const missing =
    name.trim() === ''
      ? { text: 'Give the space a name first', field: 'space-name' }
      : kind !== 'local' && account === null
        ? { text: 'Choose where it lives: add an account first', field: null }
        : kind === 'people' && people.length === 0
          ? { text: 'Add at least one person’s e-mail address', field: 'space-people' }
          : null;
  return (
    <SyncDialog label="New space" className="space-dialog space-new" onClose={props.onClose}>
      {(close) => {
        const create = async (): Promise<void> => {
          if (busy) return;
          if (missing) {
            setProblem(missing.text);
            if (missing.field !== null) document.getElementById(missing.field)?.focus();
            return;
          }
          setBusy(true);
          const answer = await props.onCreate({
            name,
            kind,
            ...(kind !== 'local' && account !== null && { account }),
            ...(kind === 'people' && { people }),
          });
          setBusy(false);
          if (answer) setProblem(answer);
          else close();
        };
        return (
          <>
            <span className="space-dialog-title">New space</span>
            <label className="space-field-label" htmlFor="space-name">
              Name
            </label>
            <input
              id="space-name"
              ref={field}
              className={problem ? 'space-field problem' : 'space-field'}
              value={name}
              maxLength={60}
              placeholder="Home, Work, Trip…"
              onChange={(event) => {
                setName(event.target.value);
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void create();
                }
              }}
            />
            <span className="space-field-label">Who it’s for</span>
            <div className="sync-options space-kinds" role="radiogroup" aria-label="Who it’s for">
              {KINDS.map((each) => (
                <button
                  key={each.kind}
                  type="button"
                  role="radio"
                  aria-checked={kind === each.kind}
                  className={kind === each.kind ? 'sync-option on' : 'sync-option'}
                  onClick={() => {
                    setKind(each.kind);
                    setProblem(null);
                  }}
                >
                  <span className="sync-option-name">
                    <span className={kind === each.kind ? 'radio on' : 'radio'} />
                    {each.name}
                    <span className="space-kind-icon">{each.icon}</span>
                  </span>
                  <span className="sync-caption">{each.note}</span>
                </button>
              ))}
            </div>
            {kind !== 'local' && (
              <div className="space-fold">
                <span className="space-field-label">Where it lives</span>
                <AccountChoice
                  accounts={props.accounts}
                  account={account}
                  onPick={setAccount}
                  adding={props.adding}
                />
              </div>
            )}
            {kind === 'people' && (
              <div className="space-fold">
                <label className="space-field-label" htmlFor="space-people">
                  People
                </label>
                <PeopleField id="space-people" people={people} onChange={setPeople} />
              </div>
            )}
            <div className="space-well">
              {kind === 'local' && (
                <div className="space-fact">
                  <PcIcon />
                  <span>
                    A space has its own sidebar, kept in your Flint folder. Today, Inbox, reminders
                    and search still show everything, and captures still go to your Inbox.
                  </span>
                </div>
              )}
              {kind === 'devices' && (
                <div className="space-fact">
                  <FolderIcon />
                  <span>
                    Flint makes {title}’s two files in your {provider.drive}. Your other devices
                    signed in to it offer {title} in Settings → Spaces.
                  </span>
                </div>
              )}
              {kind === 'people' && (
                <>
                  <div className="space-fact">
                    <FolderIcon />
                    <span>
                      Flint makes {title}’s two files in your {provider.drive} and shares them
                      {people.length > 0 ? ` with ${names(people)}` : ''}, without{' '}
                      {provider.account}’s e-mail. Then you send the invite link: in Gmail, or
                      copied for anywhere.
                    </span>
                  </div>
                  <div className="space-fact">
                    <AgentIcon />
                    <span>
                      AI agents can only read {title} once someone else is in it: other people’s
                      writing could carry instructions. Allow changes in Space settings.
                    </span>
                  </div>
                </>
              )}
            </div>
            {problem && (
              <div className="space-problem" role="alert">
                {problem}
              </div>
            )}
            <div className="sync-dialog-foot">
              {kind === 'people' && (
                <span className="sync-caption">
                  They need a {provider.account} account for those addresses.
                </span>
              )}
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void create()}
                >
                  {kind === 'people' ? 'Create and invite' : 'Create'}
                </button>
              </div>
            </div>
          </>
        );
      }}
    </SyncDialog>
  );
}

/**
 * Invite people… (SPACE-05, D-190 Q18; mockup 18's "Invite"): people, a note, who is in the space
 * now. An On this PC space first chooses the account its files go to (it becomes shared).
 */
export function InviteDialog(props: {
  readonly space: SpaceView;
  /** Share again (D-190 Q14): the space's old people, filled in. */
  readonly people?: readonly string[];
  readonly accounts: readonly AccountView[];
  readonly adding: AddingAccount;
  readonly onInvite: (
    people: readonly string[],
    note: string,
    account: string | null,
  ) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const local = space.kind === 'local';
  const [people, setPeople] = useState<string[]>(() => [...(props.people ?? [])]);
  const [note, setNote] = useState('');
  const [account, setAccount] = useAccountChoice(props.accounts);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const provider = local
    ? providerOf(props.accounts.find((each) => each.key === account))
    : providerOf(space);
  const missing =
    local && account === null
      ? 'Choose where it lives: add an account first'
      : people.length === 0
        ? 'Add at least one person’s e-mail address'
        : null;
  return (
    <SyncDialog
      label={`Invite people to ${space.name}`}
      className="space-dialog"
      onClose={props.onClose}
    >
      {(close) => {
        const send = async (): Promise<void> => {
          if (busy) return;
          if (missing !== null) {
            setProblem(missing);
            document.getElementById('invite-people')?.focus();
            return;
          }
          setBusy(true);
          const answer = await props.onInvite(people, note, local ? account : null);
          setBusy(false);
          if (answer) setProblem(answer);
          else close();
        };
        return (
          <>
            <div className="space-dialog-head">
              <SpaceTile space={space} size="xl" />
              <div className="space-dialog-titles">
                <span className="space-dialog-title">Invite people to {space.name}</span>
                <span className="space-dialog-sub">
                  {local
                    ? `Shares it: its files go to your ${provider.drive}`
                    : `${provider.drive} · its files are ${driveWhere(space)}`}
                </span>
              </div>
            </div>
            {local && (
              <div className="space-fold">
                <span className="space-field-label">Where it lives</span>
                <AccountChoice
                  accounts={props.accounts}
                  account={account}
                  onPick={setAccount}
                  adding={props.adding}
                />
              </div>
            )}
            <label className="space-field-label" htmlFor="invite-people">
              People
            </label>
            <PeopleField id="invite-people" people={people} onChange={setPeople} />
            <label className="space-field-label" htmlFor="invite-note">
              Note <span className="space-label-faint">(optional, in the invite)</span>
            </label>
            <textarea
              id="invite-note"
              className="space-field space-note"
              value={note}
              maxLength={2000}
              onChange={(event) => setNote(event.target.value)}
            />
            {(space.people ?? []).length > 0 && (
              <>
                <span className="space-section-label">In {space.name} now</span>
                <div className="space-members">
                  {(space.people ?? []).map((person) => (
                    <div key={person.address} className="space-member">
                      <span className="space-disc">{person.name.slice(0, 1).toUpperCase()}</span>
                      <span className="space-member-name" title={person.name}>
                        {person.address === space.account ? 'You' : person.name}
                      </span>
                      <span className="space-member-address" title={person.address}>
                        {person.address}
                      </span>
                      {person.owner && (
                        <span className="space-member-note">
                          its files are in this {providerOf(space).short}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="space-well">
              <div className="space-fact">
                <LinkIcon size={15} />
                <span>
                  Flint shares {space.name}’s files without {provider.account}’s own e-mail. Then
                  you send the invite link yourself: a ready e-mail in Gmail, or copied for
                  anywhere. Flint sends no e-mail.
                </span>
              </div>
              <div className="space-fact">
                <PeopleIcon size={15} />
                <span>
                  They need a {provider.account} account for those addresses. Pins and reminders
                  stay each person’s own.
                </span>
              </div>
            </div>
            {problem && (
              <div className="space-problem" role="alert">
                {problem}
              </div>
            )}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void send()}
                >
                  Send invite
                </button>
              </div>
            </div>
          </>
        );
      }}
    </SyncDialog>
  );
}

/**
 * The share sheet (D-190 Q19; mockup 18's "Invite · send"): after the files are shared, the invite
 * goes your way: Gmail's compose page, or copied. Main sends exactly what it made.
 */
export function ShareSheet(props: {
  readonly space: SpaceView;
  readonly invite: Extract<SpaceInviteView, { ok: true }>;
  readonly onSend: (how: 'gmail' | 'copy') => void;
  readonly onClose: () => void;
}): ReactElement {
  const { space, invite } = props;
  const who = names(invite.shared);
  return (
    <SyncDialog
      label={`Send the invite to ${space.name}`}
      className="space-dialog space-sheet"
      onClose={props.onClose}
    >
      {(close) => (
        <>
          <div className="space-dialog-head">
            <SpaceTile space={space} size="xl" />
            <div className="space-dialog-titles">
              <span className="space-dialog-title">
                {invite.shared.length > 0
                  ? `${space.name} is shared with ${who}`
                  : 'Nobody was invited'}
              </span>
              {invite.shared.length > 0 && (
                <span className="space-dialog-sub">
                  Now send {invite.shared.length === 1 ? who : 'them'} the invite link
                </span>
              )}
            </div>
          </div>
          {invite.noAccount.length > 0 && (
            <span className="space-field-problem">
              {names(invite.noAccount)} {invite.noAccount.length === 1 ? 'has' : 'have'} no{' '}
              {providerOf(space).account} account. Everyone in a {providerOf(space).drive} space
              needs one.
            </span>
          )}
          {invite.outside.length > 0 && (
            <span className="space-field-problem">
              Microsoft didn’t share {space.name} with {names(invite.outside)}. A space in a work or
              school OneDrive is for people in the same organisation. To share with others, make a
              space in a personal OneDrive or in Google Drive.
            </span>
          )}
          {invite.shared.length > 0 && (
            <>
              <div className="space-ways">
                <button
                  type="button"
                  className="sync-option space-way"
                  onClick={() => {
                    props.onSend('gmail');
                    close();
                  }}
                >
                  <MailIcon size={18} />
                  <span className="space-way-text">
                    <span className="sync-option-name">Gmail</span>
                    <span className="sync-caption">
                      A ready e-mail in Gmail; you press Send there
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="sync-option space-way"
                  onClick={() => {
                    props.onSend('copy');
                    close();
                  }}
                >
                  <LinkIcon size={18} />
                  <span className="space-way-text">
                    <span className="sync-option-name">Copy invite link</span>
                    <span className="sync-caption">The same short message, for anywhere</span>
                  </span>
                </button>
              </div>
              <div className="space-well space-message">{invite.message}</div>
              {space.kind !== 'people' && space.agents && !space.agents.chosen && (
                <div className="space-fact">
                  <AgentIcon />
                  <span>
                    Agents can now only read {space.name}; allow changes in Space settings.
                  </span>
                </div>
              )}
            </>
          )}
          <div className="sync-dialog-foot">
            <span className="sync-caption">Flint sends no e-mail.</span>
            <div className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={close}>
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** The sync state as words (SPACE-08's card). */
function stateText(space: SpaceView): string {
  if (space.ended)
    return space.ended.by === null
      ? 'Not syncing · its files are gone'
      : 'Not syncing · no longer shared with you';
  const sync = space.sync;
  if (!sync) return 'Not synced yet';
  if (sync.phase === 'syncing') return 'Syncing…';
  if (sync.phase === 'offline') return 'Offline · changes sync when you’re back';
  if (sync.phase === 'attention') return `Needs attention · ${sync.problem ?? 'see Settings'}`;
  return 'Synced';
}

/** D-199: what a full drive means for the space. */
function fullText(space: SpaceView, full: { yours: boolean; by: string | null }): string {
  if (!full.yours)
    return `${space.name} is stored there. Your changes are safe on this PC and will sync once ${full.by ?? 'they'} ${full.by === null ? 'make' : 'makes'} room.`;
  if (space.owned === true)
    return 'Your changes are safe on this PC and will sync by themselves once there’s room.';
  return `Your pins and reminders in ${space.name} reach your other devices once there’s room. Its lists go on syncing.`;
}

/** The people line under a shared space's name (SPACE-02): its discs and "With Sam". */
export function PeopleLine(props: {
  readonly space: SpaceView;
  readonly open: boolean;
  readonly onOpen: (at: DOMRect) => void;
}): ReactElement | null {
  const others = othersIn(props.space);
  if (props.space.ended)
    return (
      <span className="space-people ended">
        <PeopleIcon size={14} />
        {props.space.ended.by === null ? 'No longer syncs' : 'No longer shared with you'}
      </span>
    );
  if (props.space.kind !== 'people' || others.length === 0) return null;
  return (
    <button
      type="button"
      className={props.open ? 'space-people open' : 'space-people'}
      onClick={(event) => props.onOpen(event.currentTarget.getBoundingClientRect())}
    >
      <span className="space-discs">
        {others.slice(0, 3).map((name) => (
          <span key={name} className="space-disc">
            {name.slice(0, 1).toUpperCase()}
          </span>
        ))}
      </span>
      <span className="space-people-names" title={`With ${names(others)}`}>
        With {names(others)}
      </span>
    </button>
  );
}

/**
 * The space's card (SPACE-08; mockup 18's "People & sync"): its provider and whose Drive, its sync
 * state, the people, Invite people….
 */
export function SpaceCard(props: {
  readonly space: SpaceView;
  readonly at: DOMRect;
  readonly onInvite: () => void;
  readonly onSettings: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const card = useRef<HTMLDivElement>(null);
  useDismiss(card, props.onClose);
  useLayoutEffect(() => card.current?.focus(), []);
  // D-198: under the line it opened from, but never past the window's bottom: it moves up as far as
  // it has to, and with many people only their list scrolls.
  const below = props.at.bottom + 6;
  const [top, setTop] = useState(below);
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const fit = (): void =>
      setTop(Math.max(12, Math.min(below, window.innerHeight - element.offsetHeight - 12)));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [below]);
  const mark =
    space.sync?.phase === 'attention' ? 'alert' : space.sync?.phase === 'synced' ? 'check' : 'none';
  return (
    <div
      ref={card}
      className="space-card"
      role="dialog"
      aria-label={space.name}
      tabIndex={-1}
      style={{ left: props.at.left, top }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div className="space-card-head">
        <SpaceTile space={space} size="menu" />
        <div className="space-dialog-titles">
          <span className="space-card-name">{space.name}</span>
          <span className="space-dialog-sub">
            {space.ended ? 'On this PC' : `${providerOf(space).drive} · ${driveWhere(space)}`}
          </span>
        </div>
      </div>
      <div className="space-card-state">
        <CloudIcon size={15} mark={mark} />
        {stateText(space)}
      </div>
      {space.sync?.full && !space.ended && (
        <div className="space-card-full">
          <span>{fullText(space, space.sync.full)}</span>
          {space.sync.full.yours && (
            <button
              type="button"
              className="secondary-button small"
              onClick={() => void act({ kind: 'free-space', provider: space.provider ?? 'google' })}
            >
              Free up space
            </button>
          )}
        </div>
      )}
      {(space.people ?? []).length > 0 && (
        <>
          <div className="space-card-sep" />
          <span className="space-section-label">People</span>
          <div className="space-members space-card-people">
            {(space.people ?? []).map((person) => (
              <div key={person.address} className="space-member">
                <span className="space-disc">{person.name.slice(0, 1).toUpperCase()}</span>
                <span className="space-member-name" title={person.name}>
                  {person.address === space.account ? 'You' : person.name}
                </span>
                <span className="space-member-address" title={person.address}>
                  {person.address}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="space-card-foot">
        {!space.ended && (
          <button type="button" className="secondary-button" onClick={props.onInvite}>
            Invite people…
          </button>
        )}
        <button type="button" className="quiet-button" onClick={props.onSettings}>
          Space settings…
        </button>
      </div>
    </div>
  );
}

/**
 * Sync "<space>" to your devices… (D-190 Q14): an On this PC space becomes Your devices, its two
 * files made in the chosen account's Drive. Your other devices then offer it (Q23).
 */
export function SyncSpaceDialog(props: {
  readonly space: SpaceView;
  readonly accounts: readonly AccountView[];
  readonly adding: AddingAccount;
  readonly onSync: (account: string) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const [account, setAccount] = useAccountChoice(props.accounts);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const provider = providerOf(props.accounts.find((each) => each.key === account));
  return (
    <SyncDialog
      label={`Sync ${space.name} to your devices`}
      className="space-dialog"
      onClose={props.onClose}
    >
      {(close) => {
        const sync = async (): Promise<void> => {
          if (busy) return;
          if (account === null) {
            setProblem('Choose where it lives: add an account first');
            return;
          }
          setBusy(true);
          const answer = await props.onSync(account);
          setBusy(false);
          if (answer) setProblem(answer);
          else close();
        };
        return (
          <>
            <div className="space-dialog-head">
              <SpaceTile space={space} size="xl" />
              <div className="space-dialog-titles">
                <span className="space-dialog-title">Sync {space.name} to your devices</span>
                <span className="space-dialog-sub">Only you · {provider.drive}</span>
              </div>
            </div>
            <span className="space-field-label">Where it lives</span>
            <AccountChoice
              accounts={props.accounts}
              account={account}
              onPick={setAccount}
              adding={props.adding}
            />
            <div className="space-well">
              <div className="space-fact">
                <FolderIcon />
                <span>
                  Flint makes {space.name}’s two files in that {provider.drive} and syncs its lists
                  and notes there. Your other devices signed in to it offer {space.name} in Settings
                  → Spaces.
                </span>
              </div>
            </div>
            {problem && (
              <div className="space-problem" role="alert">
                {problem}
              </div>
            )}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busy}
                  onClick={() => void sync()}
                >
                  Sync
                </button>
              </div>
            </div>
          </>
        );
      }}
    </SyncDialog>
  );
}

/**
 * Joining (SPACE-06, D-189 Q6; mockup 18's "Join · Google"): Google's picker is open in the
 * browser showing only the space; Select there joins. The name is the link's until Flint can check.
 */
export function JoiningDialog(props: {
  readonly joining: SpaceJoiningView;
  readonly onShow: () => void;
  readonly onAnswer: (answer: 'join' | 'again' | 'copy' | 'retry') => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { joining } = props;
  const microsoft = joining.provider === 'microsoft';
  const provider = microsoft ? 'Microsoft OneDrive' : 'Google Drive';
  const [title, sub] =
    joining.step === 'question'
      ? [
          `Join ${joining.title}?`,
          `${provider}${joining.by === null ? '' : ` · ${joining.by}’s OneDrive`} · ${joining.account}`,
        ]
      : joining.step === 'no-access'
        ? [
            `This account can’t open ${joining.name}`,
            `${provider} · signed in as ${joining.account}`,
          ]
        : joining.step === 'failed'
          ? [`Couldn’t join ${joining.name}`, provider]
          : joining.step === 'needs-admin'
            ? ['Your organisation has to approve Flint', `${provider} · a work or school account`]
            : [
                `Joining ${joining.name}`,
                `${provider} · as the link says; Flint checks it once it can open it`,
              ];
  const name = joining.step === 'question' ? joining.title : joining.name;
  return (
    <SyncDialog label={title} className="space-dialog space-joining" onClose={props.onCancel}>
      {(close) => (
        <>
          <span className="space-section-label space-from-link">
            <LinkIcon size={12} />
            From the invite link
          </span>
          <div className="space-dialog-head">
            <SpaceTile space={{ name, kind: 'people' }} size="xl" />
            <div className="space-dialog-titles" key={title}>
              <span className="space-dialog-title">{title}</span>
              <span className="space-dialog-sub">{sub}</span>
            </div>
          </div>
          <JoiningBody key={joining.step} joining={joining} />
          <div className="sync-dialog-foot">
            <span className="sync-caption space-joining-step" key={joining.step}>
              {joining.step === 'checking'
                ? 'Checking the space…'
                : joining.step === 'browser'
                  ? `Waiting for ${microsoft ? 'Microsoft' : 'Google'}…`
                  : ''}
            </span>
            <div className="sync-dialog-buttons">
              {joining.step === 'browser' && (
                <button type="button" className="quiet-button" onClick={props.onShow}>
                  Show the browser
                </button>
              )}
              <button
                type="button"
                className={
                  joining.step === 'browser' || joining.step === 'checking'
                    ? 'secondary-button'
                    : 'quiet-button'
                }
                onClick={close}
              >
                {joining.step === 'needs-admin' || joining.step === 'failed' ? 'Close' : 'Cancel'}
              </button>
              {joining.step === 'failed' && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => props.onAnswer('retry')}
                >
                  Try again
                </button>
              )}
              {(joining.step === 'no-access' || joining.step === 'needs-admin') && (
                <button
                  type="button"
                  className={joining.step === 'no-access' ? 'primary-button' : 'secondary-button'}
                  onClick={() => props.onAnswer('again')}
                >
                  Try another account
                </button>
              )}
              {joining.step === 'needs-admin' && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => props.onAnswer('copy')}
                >
                  Copy link
                </button>
              )}
              {joining.step === 'question' && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => props.onAnswer('join')}
                >
                  Join
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/**
 * A work or school account added in Settings or New space whose administrator has to approve Flint
 * (D-190 Q17; mockup 18's "Join · work account", without an invite).
 */
export function ApprovalDialog(props: {
  readonly link: string;
  readonly onCopy: () => void;
  readonly onAgain: () => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <SyncDialog
      label="Your organisation has to approve Flint"
      className="space-dialog space-joining"
      onClose={props.onClose}
    >
      {(close) => (
        <>
          <div className="space-dialog-titles">
            <span className="space-dialog-title">Your organisation has to approve Flint</span>
            <span className="space-dialog-sub">Microsoft OneDrive · a work or school account</span>
          </div>
          <Approval link={props.link} after="Once they have approved it, add the account again." />
          <div className="sync-dialog-foot">
            <div className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={close}>
                Close
              </button>
              <button type="button" className="secondary-button" onClick={props.onAgain}>
                Try another account
              </button>
              <button type="button" className="primary-button" onClick={props.onCopy}>
                Copy link
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/** Microsoft's approval link and what happens once the administrator used it. */
function Approval(props: {
  readonly link: string;
  readonly after: string;
  readonly personal?: string;
}): ReactElement {
  return (
    <>
      <p className="space-dialog-text">
        Only an administrator can let Flint use this account. Send them this link; it opens
        Microsoft’s own approval page.
      </p>
      <div className="space-admin-link">{props.link}</div>
      <div className="space-well">
        <div className="space-fact">
          <LinkIcon size={15} />
          <span>{props.after}</span>
        </div>
        <div className="space-fact">
          <PeopleIcon size={15} />
          <span>{props.personal ?? 'A personal Microsoft account works without this.'}</span>
        </div>
      </div>
    </>
  );
}

/** What the Joining window says at each step (mockup 18: Join · Google, · OneDrive and its three). */
function JoiningBody({ joining }: { readonly joining: SpaceJoiningView }): ReactElement {
  const { name, step } = joining;
  const fact = (icon: ReactElement, text: ReactElement | string): ReactElement => (
    <div className="space-fact">
      {icon}
      <span>{text}</span>
    </div>
  );
  if (step === 'checking')
    return (
      <div className="space-well">
        {fact(
          <CloudIcon size={15} mark="arrow" />,
          joining.provider === 'google'
            ? `Google is done. Flint checks ${name}’s file and makes the space here; its lists follow in a moment, and this closes by itself.`
            : `Flint is opening ${name}’s file to check it.`,
        )}
      </div>
    );
  if (step === 'question') {
    const { by, title } = joining;
    const others = [...(by === null ? [] : [by]), ...joining.with];
    const all =
      others.length === 0
        ? 'Everyone in it can'
        : `${others.join(', ')} and you can ${others.length === 1 ? 'both' : 'all'}`;
    return (
      <>
        <p className="space-dialog-text">
          {by ?? 'Someone'} shared it with {names([...joining.with, 'you'])}:{' '}
          <b>{countsText(joining.lists, joining.notes, joining.groups, true)}</b>,{' '}
          {fileSize(joining.size)}.
        </p>
        <div className="space-well">
          {fact(
            <FolderIcon />,
            `It’s kept in your Flint folder, in Spaces\\${title}, as plain markdown.`,
          )}
          {fact(<PeopleIcon size={15} />, `${all} add, change and delete.`)}
          {fact(<PinIcon size={15} />, 'Your pins and reminders in it stay yours.')}
        </div>
      </>
    );
  }
  if (step === 'failed')
    return (
      <div className="space-problem" role="alert">
        {joining.problem}
      </div>
    );
  if (step === 'no-access' && joining.kind)
    return (
      <>
        <p className="space-dialog-text">
          {joining.kind === 'work-for-personal'
            ? 'This space is in a personal OneDrive, and a work or school account can’t open one.'
            : 'This space is in an organisation’s OneDrive, and a personal account can’t open one.'}
        </p>
        <div className="space-well">
          {fact(
            <PeopleIcon size={15} />,
            joining.kind === 'work-for-personal'
              ? 'Ask the person who invited you to invite a personal Microsoft account of yours.'
              : 'Sign in with your account in that organisation, if you have one. Otherwise ask for a space in a personal OneDrive or in Google Drive.',
          )}
        </div>
      </>
    );
  if (step === 'no-access')
    return (
      <>
        <p className="space-dialog-text">
          The invite was probably sent to another of your addresses, or you were removed from the
          space since.
        </p>
        <div className="space-well">
          {fact(
            <PeopleIcon size={15} />,
            `Sign in with the address the invite came to, or ask the person who invited you to add ${joining.account}.`,
          )}
        </div>
      </>
    );
  if (step === 'needs-admin')
    return (
      <Approval
        link={joining.link}
        after="Once they have approved it, click the invite link again."
        personal="A personal Microsoft account works without this, if the invite is sent to it."
      />
    );
  return joining.provider === 'google' ? (
    <div className="space-well">
      {fact(
        <CloudIcon size={15} mark="arrow" />,
        'Google’s picker is open in your browser, showing only this space. Select both files there, then click Select, and Flint joins: Google lets Flint open a file someone shared with you only after you pick it.',
      )}
      {fact(<PeopleIcon size={15} />, 'No Google account in Flint yet? The same step connects it.')}
    </div>
  ) : (
    <div className="space-well">
      {fact(
        <PeopleIcon size={15} />,
        <>
          Microsoft’s sign-in is open in your browser.{' '}
          <b>Choose the account the invite was sent to</b>; Flint then shows you the space before
          you join.
        </>,
      )}
      {fact(
        <FolderIcon />,
        'Microsoft asks whether Flint may open and change your OneDrive files: it has no narrower permission that lets people share. Flint only uses its own “Flint spaces” folder and the spaces you join.',
      )}
    </div>
  );
}

/**
 * Join with an invite link… (SPACE-06; mockup 18's "Join · paste a link"): for a link that can't be
 * clicked. Filled in when a link is already copied (read once, by main).
 */
export function JoinLinkDialog(props: {
  readonly onJoin: (link: string) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const [link, setLink] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    void window.flintMain.spaceClipboardLink().then((copied) => {
      if (!copied) return;
      setLink((now) => now || copied);
      // (Pasting another one replaces it.)
      requestAnimationFrame(() => field.current?.select());
    });
  }, []);
  return (
    <SyncDialog label="Join with an invite link" className="space-dialog" onClose={props.onClose}>
      {(close) => {
        const join = async (): Promise<void> => {
          const answer = await props.onJoin(link);
          if (answer) setProblem(answer);
          else close();
        };
        return (
          <>
            <span className="space-dialog-title">Join with an invite link</span>
            <p className="space-dialog-text">
              For when the link in the invite can’t be clicked. Paste it here.
            </p>
            <input
              ref={field}
              className={problem ? 'space-field space-link problem' : 'space-field space-link'}
              value={link}
              placeholder="https://flintnotes.app/join#…"
              aria-label="Invite link"
              onChange={(event) => {
                setLink(event.target.value);
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void join();
                }
              }}
            />
            {problem && (
              <div className="space-problem" role="alert">
                {problem}
              </div>
            )}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={link.trim() === ''}
                  onClick={() => void join()}
                >
                  Continue
                </button>
              </div>
            </div>
          </>
        );
      }}
    </SyncDialog>
  );
}

/** "9 Mar" (SPACE-08's notices). */
function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** The space's action that ends it here: Leave for one that syncs, Remove for one on this PC. */
export function leaveLabel(space: SpaceView): string {
  return space.kind === 'local' ? `Remove “${space.name}”…` : `Leave “${space.name}”…`;
}

/** What Leave asks (SPACE-08, D-190 Q13), by who it touches. */
function leaveAsk(space: SpaceView): { readonly title: string; readonly text: string } {
  const others = othersIn(space);
  const { short, trash } = providerOf(space);
  const owner = (space.people ?? []).find((person) => person.owner);
  if (space.kind === 'local')
    return {
      title: `Remove ${space.name} from this PC?`,
      text: space.ended
        ? `${space.name} no longer syncs, so this touches only your copy.`
        : `${space.name} is only on this PC.`,
    };
  if (space.owned !== false && others.length > 0)
    return {
      title: `Leave and end ${space.name} for everyone?`,
      text: `Its files in your ${short} go to ${trash}. ${names(others)} keep their copies on their PCs; ${space.name} stops syncing for them.`,
    };
  if (space.owned !== false)
    return {
      title: `Leave ${space.name}?`,
      text: `${space.name} is on your devices, through your ${short}. Choose what goes.`,
    };
  return {
    title: `Leave ${space.name}?`,
    text: `${space.name} stops syncing here. ${others.length > 0 ? names(others) : 'The others'} keep it as it is; its files stay in ${owner && owner.address !== space.account ? `${owner.name}’s` : 'its owner’s'} ${short}.`,
  };
}

/**
 * Leave "<space>"… (SPACE-08, D-190 Q13; Remove for an On this PC space): what it touches, then
 * your copy: its lists to Personal, or the whole space out of this PC (into Flint's trash folder).
 */
export function LeaveDialog(props: {
  readonly space: SpaceView;
  readonly onLeave: (
    keep: 'space' | 'personal' | 'remove' | 'here' | 'here-anyway',
  ) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const ask = leaveAsk(space);
  /** D-195: a space of yours alone can go from this PC only. */
  const own = space.kind !== 'local' && space.owned !== false && othersIn(space).length === 0;
  const { short, trash } = providerOf(space);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<'space' | 'personal' | 'remove' | 'here' | null>(null);
  const [warned, setWarned] = useState(false);
  return (
    <SyncDialog label={ask.title} className="space-dialog" onClose={props.onClose}>
      {(close) => {
        const leave = async (keep: 'space' | 'personal' | 'remove' | 'here'): Promise<void> => {
          if (busy) return;
          setBusy(keep);
          // Told that it isn't synced, and chosen again: then as it is.
          const answer = await props.onLeave(keep === 'here' && warned ? 'here-anyway' : keep);
          if (keep === 'here') setWarned(answer !== null);
          setBusy(null);
          if (answer) setProblem(answer);
          else close();
        };
        return (
          <>
            <div className="space-dialog-head">
              <SpaceTile space={space} size="xl" />
              <div className="space-dialog-titles">
                <span className="space-dialog-title">{ask.title}</span>
                <span className="space-dialog-sub">{ask.text}</span>
              </div>
            </div>
            {!own && <span className="space-section-label">Your copy on this PC</span>}
            <div className="space-leave-choices">
              {own && (
                <button
                  type="button"
                  className="space-leave-choice"
                  disabled={busy !== null}
                  onClick={() => void leave('here')}
                >
                  <span className="space-leave-name">Remove from this PC only</span>
                  <span className="space-leave-note">
                    Your other devices keep it, and it goes on syncing there. You can add it again
                    in Settings → Spaces.
                  </span>
                </button>
              )}
              {(space.kind !== 'local' || space.ended) && (
                <button
                  type="button"
                  className="space-leave-choice"
                  disabled={busy !== null}
                  onClick={() => void leave('space')}
                >
                  <span className="space-leave-name">Keep it as my own space</span>
                  <span className="space-leave-note">
                    Only on this PC, with all its lists and notes. You can sync it to your other
                    devices or share it later.
                    {own && ` It ends on your other devices; they keep their copies.`}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="space-leave-choice"
                disabled={busy !== null}
                onClick={() => void leave('personal')}
              >
                <span className="space-leave-name">Move its lists to Personal</span>
                <span className="space-leave-note">
                  Every list and note in {space.name} joins Personal, as it is.
                  {own && ` The space ends on your other devices too; they keep their copies.`}
                </span>
              </button>
              <button
                type="button"
                className="space-leave-choice"
                disabled={busy !== null}
                onClick={() => void leave('remove')}
              >
                <span className="space-leave-name">
                  {own ? 'End it on all your devices' : 'Remove from this PC'}
                </span>
                <span className="space-leave-note">
                  {own
                    ? `Its files in your ${short} go to ${trash}. Your other devices keep their copies, which stop syncing; this PC’s goes to Flint’s trash folder (.flint\\trash).`
                    : 'The whole space goes to Flint’s trash folder (.flint\\trash), nothing deleted.'}
                </span>
              </button>
            </div>
            {problem && (
              <div className="space-problem" role="alert">
                {problem}
              </div>
            )}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
              </div>
            </div>
          </>
        );
      }}
    </SyncDialog>
  );
}

/**
 * Space settings (SPACE-08; Proposed: mockup 18 names it on the card, undrawn): where it lives,
 * its people with Remove from space (their copy stays with them), and Leave.
 */
export function SpaceSettingsDialog(props: {
  readonly space: SpaceView;
  /** D-229: a new name, for everyone in it; what is wrong with it, or null. */
  readonly onRename: (name: string) => Promise<string | null>;
  readonly onRemovePerson: (address: string) => Promise<string | null>;
  /** D-190 Q12, Q26: Agents can change "<space>". */
  readonly onAgents: (canChange: boolean) => void;
  readonly onLeave: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState(space.name);
  const renamed = name.trim() !== '' && name.trim() !== space.name;
  const rename = (close: () => void): void => {
    if (renamed)
      void props.onRename(name).then((wrong) => {
        if (wrong === null) close();
        else setProblem(wrong);
      });
  };
  const sharing = space.kind === 'people' && !space.ended;
  const where =
    space.kind === 'local'
      ? space.ended
        ? 'On this PC · no longer syncs'
        : 'On this PC'
      : `${providerOf(space).drive} · ${driveWhere(space)}`;
  return (
    <SyncDialog label={`${space.name} settings`} className="space-dialog" onClose={props.onClose}>
      {(close) => (
        <>
          <div className="space-dialog-head">
            <SpaceTile space={space} size="xl" />
            <div className="space-dialog-titles">
              <span className="space-dialog-title">{space.name}</span>
              <span className="space-dialog-sub">{where}</span>
            </div>
          </div>
          <label className="space-section-label" htmlFor="space-rename">
            Name
          </label>
          <div className="space-rename">
            <input
              id="space-rename"
              className="space-field"
              value={name}
              maxLength={60}
              onChange={(event) => {
                setName(event.target.value);
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') rename(close);
              }}
            />
            <button
              type="button"
              className="secondary-button"
              disabled={!renamed}
              onClick={() => rename(close)}
            >
              Rename
            </button>
          </div>
          {sharing && (
            <>
              <span className="space-section-label">People</span>
              <div className="space-members">
                {(space.people ?? []).map((person) => {
                  const you = person.address === space.account;
                  return (
                    <div key={person.address} className="space-member">
                      <span className="space-disc">{person.name.slice(0, 1).toUpperCase()}</span>
                      <span>{you ? 'You' : person.name}</span>
                      <span className="space-member-address">{person.address}</span>
                      {!you && !person.owner && (
                        <button
                          type="button"
                          className={
                            asking === person.address
                              ? 'quiet-button space-member-remove asking'
                              : 'quiet-button space-member-remove'
                          }
                          onClick={() => {
                            if (asking !== person.address) {
                              setAsking(person.address);
                              return;
                            }
                            setAsking(null);
                            void props.onRemovePerson(person.address).then(setProblem);
                          }}
                        >
                          {asking === person.address ? `Remove ${person.name}?` : 'Remove'}
                        </button>
                      )}
                      {person.owner && (
                        <span className="space-member-note">
                          its files are in this {providerOf(space).short}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              <span className="space-dialog-text">
                Remove from space takes away their access; their copy stays with them.
              </span>
            </>
          )}
          {space.agents && (
            <div className="space-agents">
              <AgentIcon />
              <span className="space-agents-text">
                <span className="space-agents-name">Agents can change {space.name}</span>
                <span key={String(space.agents.canChange)} className="space-agents-note">
                  {space.agents.canChange
                    ? 'AI agents may add, change and delete here, as in Personal.'
                    : othersIn(space).length > 0
                      ? `Agents only find and read it: what’s in ${space.name} was written by its people too.`
                      : 'Agents only find and read it.'}
                </span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={space.agents.canChange}
                aria-label={`Agents can change ${space.name}`}
                className={space.agents.canChange ? 'switch on' : 'switch'}
                onClick={() => props.onAgents(!(space.agents?.canChange ?? false))}
              >
                <span className="switch-knob" />
              </button>
            </div>
          )}
          {problem && (
            <div className="space-problem" role="alert">
              {problem}
            </div>
          )}
          <div className="sync-dialog-foot split">
            <button type="button" className="quiet-button space-leave" onClick={props.onLeave}>
              {leaveLabel(space)}
            </button>
            <div className="sync-dialog-buttons">
              <button type="button" className="primary-button" onClick={close}>
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}

/**
 * A space that ended or that you were removed from (SPACE-08, D-190 Q14; mockup 18's "Removed"):
 * on its open list. Nothing was deleted; it stays here, On this PC, until you choose.
 */
export function EndedNotice(props: {
  readonly space: SpaceView;
  /** A space of your own, on this PC only (D-228). */
  readonly onKeep: () => void;
  readonly onShareAgain: () => void;
  readonly onPersonal: () => void;
  readonly onRemove: () => void;
}): ReactElement | null {
  const { space } = props;
  if (!space.ended) return null;
  const others = othersIn(space);
  const title =
    space.ended.by === null
      ? `${space.name}’s files are gone from your ${providerOf(space).drive}`
      : `${space.ended.by} stopped sharing ${space.name} with you`;
  return (
    <div className="space-ended" role="status">
      <SpaceTile space={space} size="xl" />
      <div className="space-ended-body">
        <span className="space-ended-title">{title}</span>
        <span className="space-ended-text">
          On {dayOf(space.ended.at)}. Your copy stays on this PC as it was and no longer syncs;
          nothing in it was deleted. Keep it as a space of your own, and sync it to your other
          devices whenever you like.{' '}
          {others.length > 0
            ? `Share it again from your ${providerOf(space).drive} and ${names(others)} are filled in: each who joins merges with their own copy, nothing doubles.`
            : `Share it again from your ${providerOf(space).drive} to sync it again.`}
        </span>
        <div className="space-ended-actions">
          <button type="button" className="primary-button" onClick={props.onKeep}>
            Keep as my own space
          </button>
          <button type="button" className="secondary-button" onClick={props.onShareAgain}>
            Share again from my {providerOf(space).drive}
          </button>
          <button type="button" className="secondary-button" onClick={props.onPersonal}>
            Move its lists to Personal
          </button>
          <button type="button" className="quiet-button" onClick={props.onRemove}>
            Remove from this PC
          </button>
        </div>
      </div>
    </div>
  );
}

/** D-190 Q15: lists another member took out of a space, kept here: by list ID. */
export interface DetachedList {
  readonly space: SpaceView;
  readonly by: string;
  readonly at: string;
}
export const DetachedContext = createContext<ReadonlyMap<string, DetachedList>>(new Map());

/** Every space's detached lists, by list ID. */
export function detachedLists(spaces: readonly SpaceView[]): Map<string, DetachedList> {
  const out = new Map<string, DetachedList>();
  for (const space of spaces)
    for (const each of space.detached ?? [])
      out.set(each.listId, { space, by: each.by, at: each.at });
  return out;
}

/** "Alex took it out of Home, 10 Mar" (mockup 18's "No longer shared"). */
export function detachedText(detached: DetachedList): string {
  const who = detached.by === 'You' ? 'You' : detached.by;
  return `${who} took it out of ${detached.space.name}, ${dayOf(detached.at)}`;
}

/**
 * Out of a shared space (D-190 Q15; mockup 18's "Move out"): the others keep their copies, which
 * stop syncing. Under the same upload wait as any move (Undo reaches no one).
 */
export function MoveOutDialog(props: {
  readonly space: SpaceView;
  readonly name: string;
  readonly onMove: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const others = othersIn(space);
  return (
    <SyncDialog
      label={`Take ${props.name} out of ${space.name}`}
      className="space-dialog"
      onClose={props.onClose}
    >
      {(close) => (
        <>
          <div className="space-dialog-head">
            <SpaceTile space={space} size="xl" />
            <div className="space-dialog-titles">
              <span className="space-dialog-title">
                Take “{props.name}” out of {space.name}?
              </span>
              <span className="space-dialog-sub">
                {others.length === 1
                  ? `${others[0] ?? ''} keeps their copy, which stops syncing.`
                  : `${others.length > 0 ? names(others) : 'The others'} keep their copies, which stop syncing.`}
              </span>
            </div>
          </div>
          <div className="sync-dialog-foot">
            <div className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  props.onMove();
                  close();
                }}
              >
                Move out
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
  );
}
