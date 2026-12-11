/**
 * S3a in the main window (SPACE-05, SPACE-08, D-190 Q14, Q18, Q19, Q26; mockup 18's "New space",
 * "Invite", "Invite · send" and "People & sync"): New space with its kinds, Invite people, the share
 * sheet that sends the invite your way, and the space's people line and card. Main makes the
 * files, shares them and keeps the invite's links; these only ask and show.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import type { AccountView, NewSpaceRequest, SpaceInviteView, SpaceView } from '../../shared/ipc.js';
import {
  AgentIcon,
  CloudIcon,
  CloseIcon,
  FolderIcon,
  LinkIcon,
  MailIcon,
  PcIcon,
  PeopleIcon,
} from './icons.js';
import { SpaceTile } from './Spaces.js';
import { SyncDialog, useDismiss } from './Sync.js';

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

/** E-mail chips (SPACE-05): Enter, comma or space adds one; Backspace on empty takes the last. */
function PeopleField(props: {
  readonly people: readonly string[];
  readonly onChange: (people: string[]) => void;
  readonly id: string;
}): ReactElement {
  const [text, setText] = useState('');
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
    </div>
  );
}

/** The accounts as option cards ("Where it lives"), or Add an account… when there is none. */
function AccountChoice(props: {
  readonly accounts: readonly AccountView[];
  readonly account: string | null;
  readonly onPick: (email: string) => void;
  readonly onAdd: () => void;
}): ReactElement {
  return (
    <div className="sync-options" role="radiogroup" aria-label="Where it lives">
      {props.accounts.map((each) => (
        <button
          key={each.email}
          type="button"
          role="radio"
          aria-checked={props.account === each.email}
          className={props.account === each.email ? 'sync-option on' : 'sync-option'}
          onClick={() => props.onPick(each.email)}
        >
          <span className="sync-option-name">
            <span className={props.account === each.email ? 'radio on' : 'radio'} />
            Google Drive
          </span>
          <span className="space-account">{each.email}</span>
        </button>
      ))}
      <button type="button" className="sync-option space-add-account" onClick={props.onAdd}>
        <span className="sync-option-name">Add an account…</span>
        <span className="sync-caption">Sign in to Google in your browser</span>
      </button>
    </div>
  );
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
  readonly accounts: readonly AccountView[];
  readonly onAddAccount: () => Promise<void>;
  readonly onCreate: (request: NewSpaceRequest) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('local');
  const [account, setAccount] = useState<string | null>(props.accounts[0]?.email ?? null);
  const [people, setPeople] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  // An account added meanwhile (Add an account…) is chosen.
  useEffect(() => {
    if (account === null && props.accounts[0]) setAccount(props.accounts[0].email);
  }, [props.accounts, account]);
  const title = name.trim() || 'this space';
  const ready =
    name.trim() !== '' &&
    !busy &&
    (kind === 'local' || account !== null) &&
    (kind !== 'people' || people.length > 0);
  return (
    <SyncDialog label="New space" className="space-dialog space-new" onClose={props.onClose}>
      {(close) => {
        const create = async (): Promise<void> => {
          if (!ready) return;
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
                  onAdd={() => void props.onAddAccount()}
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
                    Flint makes {title}’s two files in your Google Drive. Your other devices signed
                    in to it offer {title} in Settings → Spaces.
                  </span>
                </div>
              )}
              {kind === 'people' && (
                <>
                  <div className="space-fact">
                    <FolderIcon />
                    <span>
                      Flint makes {title}’s two files in your Google Drive and shares them
                      {people.length > 0 ? ` with ${names(people)}` : ''}, without Google’s e-mail.
                      Then you send the invite link: in Gmail, or copied for anywhere.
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
            {problem && <span className="space-field-problem">{problem}</span>}
            <div className="sync-dialog-foot">
              {kind === 'people' && (
                <span className="sync-caption">
                  They need a Google account for those addresses.
                </span>
              )}
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={!ready}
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
  readonly accounts: readonly AccountView[];
  readonly onAddAccount: () => Promise<void>;
  readonly onInvite: (
    people: readonly string[],
    note: string,
    account: string | null,
  ) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const local = space.kind === 'local';
  const [people, setPeople] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [account, setAccount] = useState<string | null>(
    space.account ?? props.accounts[0]?.email ?? null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (account === null && props.accounts[0]) setAccount(props.accounts[0].email);
  }, [props.accounts, account]);
  const ready = people.length > 0 && !busy && (!local || account !== null);
  const where = space.owned === false ? 'in another member’s Drive' : 'in your Drive';
  return (
    <SyncDialog
      label={`Invite people to ${space.name}`}
      className="space-dialog"
      onClose={props.onClose}
    >
      {(close) => {
        const send = async (): Promise<void> => {
          if (!ready) return;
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
                    ? 'Shares it: its files go to your Google Drive'
                    : `Google Drive · its files are ${where}`}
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
                  onAdd={() => void props.onAddAccount()}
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
                      <span>{person.address === space.account ? 'You' : person.name}</span>
                      <span className="space-member-address">{person.address}</span>
                      {person.owner && (
                        <span className="space-member-note">its files are in this Drive</span>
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
                  Flint shares {space.name}’s files without Google’s own e-mail. Then you send the
                  invite link yourself: a ready e-mail in Gmail, or copied for anywhere. Flint sends
                  no e-mail.
                </span>
              </div>
              <div className="space-fact">
                <PeopleIcon size={15} />
                <span>
                  They need a Google account for those addresses. Pins and reminders stay each
                  person’s own.
                </span>
              </div>
            </div>
            {problem && <span className="space-field-problem">{problem}</span>}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={!ready}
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
              {names(invite.noAccount)} {invite.noAccount.length === 1 ? 'has' : 'have'} no Google
              account. Everyone in a Google Drive space needs one.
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
  const sync = space.sync;
  if (!sync) return 'Not synced yet';
  if (sync.phase === 'syncing') return 'Syncing…';
  if (sync.phase === 'offline') return 'Offline · changes sync when you’re back';
  if (sync.phase === 'attention') return `Needs attention · ${sync.problem ?? 'see Settings'}`;
  return 'Synced';
}

/** The people line under a shared space's name (SPACE-02): its discs and "With Sam". */
export function PeopleLine(props: {
  readonly space: SpaceView;
  readonly open: boolean;
  readonly onOpen: (at: DOMRect) => void;
}): ReactElement | null {
  const others = othersIn(props.space);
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
      <span>With {names(others)}</span>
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
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const card = useRef<HTMLDivElement>(null);
  useDismiss(card, props.onClose);
  useLayoutEffect(() => card.current?.focus(), []);
  const mark =
    space.sync?.phase === 'attention' ? 'alert' : space.sync?.phase === 'synced' ? 'check' : 'none';
  return (
    <div
      ref={card}
      className="space-card"
      role="dialog"
      aria-label={space.name}
      tabIndex={-1}
      style={{ left: props.at.left, top: props.at.bottom + 6 }}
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
            Google Drive · {space.owned === false ? 'in another member’s Drive' : 'in your Drive'}
          </span>
        </div>
      </div>
      <div className="space-card-state">
        <CloudIcon size={15} mark={mark} />
        {stateText(space)}
      </div>
      {(space.people ?? []).length > 0 && (
        <>
          <div className="space-card-sep" />
          <span className="space-section-label">People</span>
          {(space.people ?? []).map((person) => (
            <div key={person.address} className="space-member">
              <span className="space-disc">{person.name.slice(0, 1).toUpperCase()}</span>
              <span>{person.address === space.account ? 'You' : person.name}</span>
              <span className="space-member-address">{person.address}</span>
            </div>
          ))}
        </>
      )}
      <div className="space-card-foot">
        <button type="button" className="secondary-button" onClick={props.onInvite}>
          Invite people…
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
  readonly onAddAccount: () => Promise<void>;
  readonly onSync: (account: string) => Promise<string | null>;
  readonly onClose: () => void;
}): ReactElement {
  const { space } = props;
  const [account, setAccount] = useState<string | null>(props.accounts[0]?.email ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (account === null && props.accounts[0]) setAccount(props.accounts[0].email);
  }, [props.accounts, account]);
  return (
    <SyncDialog
      label={`Sync ${space.name} to your devices`}
      className="space-dialog"
      onClose={props.onClose}
    >
      {(close) => {
        const sync = async (): Promise<void> => {
          if (account === null || busy) return;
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
                <span className="space-dialog-sub">Only you · Google Drive</span>
              </div>
            </div>
            <span className="space-field-label">Where it lives</span>
            <AccountChoice
              accounts={props.accounts}
              account={account}
              onPick={setAccount}
              onAdd={() => void props.onAddAccount()}
            />
            <div className="space-well">
              <div className="space-fact">
                <FolderIcon />
                <span>
                  Flint makes {space.name}’s two files in that Google Drive and syncs its lists and
                  notes there. Your other devices signed in to it offer {space.name} in Settings →
                  Spaces.
                </span>
              </div>
            </div>
            {problem && <span className="space-field-problem">{problem}</span>}
            <div className="sync-dialog-foot">
              <div className="sync-dialog-buttons">
                <button type="button" className="quiet-button" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={account === null || busy}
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
  readonly name: string;
  readonly onShow: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <SyncDialog
      label={`Joining ${props.name}`}
      className="space-dialog space-joining"
      onClose={props.onCancel}
    >
      {(close) => (
        <>
          <span className="space-section-label space-from-link">
            <LinkIcon size={12} />
            From the invite link
          </span>
          <div className="space-dialog-head">
            <SpaceTile space={{ name: props.name, kind: 'people' }} size="xl" />
            <div className="space-dialog-titles">
              <span className="space-dialog-title">Joining {props.name}</span>
              <span className="space-dialog-sub">
                Google Drive · as the link says; Flint checks it once it can open it
              </span>
            </div>
          </div>
          <div className="space-well">
            <div className="space-fact">
              <CloudIcon size={15} mark="arrow" />
              <span>
                Google’s picker is open in your browser, showing only this space. Select both files
                there, then click Select, and Flint joins: Google lets Flint open a file someone
                shared with you only after you pick it.
              </span>
            </div>
            <div className="space-fact">
              <PeopleIcon size={15} />
              <span>No Google account in Flint yet? The same step connects it.</span>
            </div>
          </div>
          <div className="sync-dialog-foot">
            <span className="sync-caption">Waiting for Google…</span>
            <div className="sync-dialog-buttons">
              <button type="button" className="quiet-button" onClick={props.onShow}>
                Show the browser
              </button>
              <button type="button" className="secondary-button" onClick={close}>
                Cancel
              </button>
            </div>
          </div>
        </>
      )}
    </SyncDialog>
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
      if (copied) setLink((now) => now || copied);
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
            {problem && <span className="space-field-problem">{problem}</span>}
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
