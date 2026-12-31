import { readAccountKey } from '@flint/core/space-sync';
import { inviteEmail, SpaceStoreError } from '@flint/core/spaces';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { flintSystem } from '../../modules/flint-system';
import { tick, useFlint } from '../flint';
import { spaceProblem } from '../spaces/join';
import { notShared, takeAddresses } from '../spaces/people';
import type { SharedSpace } from '../spaces/spaces';
import { driveOf, spaceLetter } from '../spaces/words';
import { COMPANY, join } from '../sync/words';
import { DRIVE_NAMES } from '../sync/service';
import { color, font, radius, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Button, IconButton, Label } from '../ui/parts';
import { Come, Reveal } from '../ui/presence';
import { Sheet } from '../ui/Sheet';
import { ALL_FILES } from './Accounts';

/** Making a space, and inviting people to one (SPACE-05, SPACE-11, D-227; mockup 25). */

type Kind = 'devices' | 'people' | 'phone';

/** What goes on after people were invited: the link for them, still to be sent. */
export interface Invited {
  readonly name: string;
  readonly people: readonly string[];
  readonly message: string;
  readonly subject: string;
  /** Whom it wasn't shared with, and why. */
  readonly problem: string | null;
}

const said = (error: unknown, account: string | null): string =>
  error instanceof SpaceStoreError && account !== null
    ? spaceProblem(error, readAccountKey(account).provider)
    : error instanceof Error
      ? error.message
      : 'That didn’t work. Try again.';

function Page(props: {
  readonly title: string;
  readonly onBack: () => void;
  readonly children: ReactNode;
  readonly foot: ReactNode;
}): ReactElement {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.page}>
      <View style={styles.header}>
        <IconButton icon="back" label="Back" onPress={props.onBack} />
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.heading, styles.grow]}>
          {props.title}
        </Text>
      </View>
      <KeyboardAvoidingView behavior="padding" style={styles.grow}>
        <ScrollView
          style={styles.grow}
          contentContainerStyle={styles.form}
          keyboardShouldPersistTaps="handled"
        >
          {props.children}
        </ScrollView>
        <View style={[styles.foot, { paddingBottom: Math.max(16, insets.bottom + 8) }]}>
          {props.foot}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const Tip = (props: { readonly children: ReactNode }): ReactElement => (
  <View style={styles.tip}>
    <Icon name="info" size={18} color={color.textIcon} />
    <Text style={[styles.tipText, styles.grow]}>{props.children}</Text>
  </View>
);

const Problem = (props: { readonly text: string | null }): ReactElement => (
  <Come on={props.text !== null}>
    <Text accessibilityLiveRegion="polite" style={styles.problem}>
      {props.text}
    </Text>
  </Come>
);

/** The addresses, each a chip; typed, pasted, or picked in Android's own contacts. */
function People(props: {
  readonly people: readonly string[];
  readonly typed: string;
  readonly onChange: (people: readonly string[], typed: string) => void;
}): ReactElement {
  const { people, typed, onChange } = props;
  const add = (found: readonly string[], rest: string): void =>
    onChange([...new Set([...people, ...found])], rest);
  const take = (text: string, all: boolean): void => {
    const { found, rest } = takeAddresses(text, all);
    add(found, rest);
  };
  return (
    <View>
      <View style={styles.peopleHead}>
        <View style={styles.grow}>
          <Label>People</Label>
        </View>
        <Button
          size="small"
          label="Contacts"
          hint="Pick someone from your contacts"
          onPress={() =>
            void flintSystem.pickEmail().then(
              (address) => {
                if (address !== null) take(address, true);
              },
              () => undefined,
            )
          }
        />
      </View>
      <View style={styles.chips}>
        {people.map((address) => (
          <Pressable
            key={address}
            accessibilityRole="button"
            accessibilityLabel={`Take ${address} off`}
            onPress={() =>
              onChange(
                people.filter((each) => each !== address),
                typed,
              )
            }
            style={({ pressed }) => [styles.chip, pressed && styles.dim]}
          >
            <Text style={styles.chipText}>{address}</Text>
            <Icon name="close" size={13} color={color.textMuted} />
          </Pressable>
        ))}
        <TextInput
          accessibilityLabel="E-mail address"
          placeholder="E-mail address"
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          inputMode="email"
          returnKeyType="done"
          submitBehavior="submit"
          value={typed}
          onChangeText={(text) => take(text, false)}
          onSubmitEditing={() => take(typed, true)}
          onBlur={() => take(typed, true)}
          style={styles.address}
        />
      </View>
    </View>
  );
}

const KINDS: readonly {
  readonly kind: Kind;
  readonly icon: IconName;
  readonly name: string;
  readonly detail: string;
}[] = [
  {
    kind: 'devices',
    icon: 'cloud',
    name: 'On all your devices',
    detail: 'Only you. It syncs through your own account.',
  },
  {
    kind: 'people',
    icon: 'people',
    name: 'With people',
    detail: 'Everyone you invite can add, change and delete.',
  },
  {
    kind: 'phone',
    icon: 'phone',
    name: 'Only on this phone',
    detail: 'No account needed, and no copy anywhere else.',
  },
];

/** The accounts a space can live in; one is chosen, others with a tap. */
function Where(props: {
  readonly account: string | null;
  readonly onChange: (account: string) => void;
  readonly onAdd: () => void;
}): ReactElement {
  const { accounts, say } = useFlint();
  const { onChange } = props;
  const [busy, setBusy] = useState(false);
  const all = accounts.forSpaces();
  // One that was just added is the one that is meant.
  const known = useRef(all);
  useEffect(() => {
    const added = all.find((key) => !known.current.includes(key));
    known.current = all;
    if (added !== undefined) onChange(added);
  }, [all, onChange]);
  const choose = (key: string, on: boolean): void => {
    tick();
    if (on) onChange(key);
    else if (!busy) {
      setBusy(true);
      accounts
        .turnOn(key)
        .then(
          (done) => {
            if (done) onChange(key);
          },
          (error: unknown) => say(said(error, key)),
        )
        .finally(() => setBusy(false));
    }
  };
  return (
    <View>
      <Label>Where</Label>
      <View style={styles.wheres}>
        {accounts.list().map(({ key, spaces: on }) => (
          <Pressable
            key={key}
            accessibilityRole="radio"
            accessibilityState={{ checked: key === props.account }}
            disabled={busy}
            onPress={() => choose(key, on)}
            style={({ pressed }) => [
              styles.kind,
              key === props.account && styles.kindOn,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.grow}>
              <Text style={styles.name}>{driveOf(key)}</Text>
              <Text style={styles.small}>
                {readAccountKey(key).address}
                {on ? '' : ' · its spaces are off here, a tap turns them on'}
              </Text>
            </View>
            {key === props.account && <Icon name="check" size={18} color={color.textHighlight} />}
          </Pressable>
        ))}
        {accounts.list().some(({ key, spaces: on }) => !on && key.startsWith('microsoft:')) && (
          <Text style={styles.note}>{ALL_FILES}</Text>
        )}
        <Button label="Add an account…" onPress={props.onAdd} />
      </View>
    </View>
  );
}

export function NewSpace(props: {
  readonly onBack: () => void;
  readonly onAccount: () => void;
  /** Lists, on the new space; people were invited: the link is still to be sent. */
  readonly onDone: (invited: Invited | null) => void;
}): ReactElement {
  const { accounts, spaces, makeSpace, showSpace, say } = useFlint();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('devices');
  const [chosen, setChosen] = useState<string | null>(null);
  const [people, setPeople] = useState<readonly string[]>([]);
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = accounts.forSpaces();
  const account = chosen !== null && all.includes(chosen) ? chosen : (all[0] ?? null);
  const nameProblem = spaces.nameProblem(name);
  const last = takeAddresses(typed, true).found;
  const invited = [...new Set([...people, ...last])];
  const ready = nameProblem === null && (kind === 'phone' || account !== null);
  const make = (): void => {
    if (busy || !ready) return;
    setBusy(true);
    setProblem(null);
    makeSpace(name, kind === 'phone' ? null : account, kind === 'people' ? invited : [])
      .then(
        ({ space, name: made, answer, problem: wrong }) => {
          showSpace(space);
          if (wrong !== null) say(wrong);
          props.onDone(answer && invitedWords(made, answer, ''));
        },
        (error: unknown) => setProblem(said(error, account)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Page
      title="New space"
      onBack={props.onBack}
      foot={
        <Button
          primary
          size="large"
          label={
            busy
              ? 'One moment…'
              : kind === 'people' && invited.length > 0
                ? 'Create and invite'
                : 'Create space'
          }
          disabled={busy || !ready}
          onPress={make}
        />
      }
    >
      <View>
        <Label>Name</Label>
        <TextInput
          autoFocus
          accessibilityLabel="Name"
          placeholder="Home, Trip crew…"
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          maxLength={60}
          returnKeyType="done"
          value={name}
          onChangeText={setName}
          style={styles.field}
        />
        <Problem text={name.trim() === '' ? null : nameProblem} />
      </View>
      <View accessibilityRole="radiogroup">
        <Label>Who is it for?</Label>
        <View style={styles.kinds}>
          {KINDS.map((each) => (
            <Pressable
              key={each.kind}
              accessibilityRole="radio"
              accessibilityState={{ checked: each.kind === kind }}
              onPress={() => {
                tick();
                setKind(each.kind);
              }}
              style={({ pressed }) => [
                styles.kind,
                each.kind === kind && styles.kindOn,
                pressed && styles.pressed,
              ]}
            >
              <Icon name={each.icon} size={20} color={color.textIcon} />
              <View style={styles.grow}>
                <Text style={styles.name}>{each.name}</Text>
                <Text style={styles.small}>{each.detail}</Text>
              </View>
              {each.kind === kind && <Icon name="check" size={18} color={color.textHighlight} />}
            </Pressable>
          ))}
        </View>
      </View>
      <Reveal on={kind === 'phone'}>
        <Tip>
          If you uninstall Flint or lose this phone, this space is gone: there is no other copy. You
          can turn on sync for it later.
        </Tip>
      </Reveal>
      <Reveal on={kind !== 'phone'}>
        <Where account={account} onChange={setChosen} onAdd={props.onAccount} />
      </Reveal>
      <Reveal on={kind === 'people'}>
        <People
          people={people}
          typed={typed}
          onChange={(next, rest) => {
            setPeople(next);
            setTyped(rest);
          }}
        />
        {account !== null && <NeedsAccount account={account} />}
      </Reveal>
      <Problem text={problem} />
    </Page>
  );
}

const NeedsAccount = (props: { readonly account: string }): ReactElement => {
  const { provider } = readAccountKey(props.account);
  return (
    <Text style={styles.note}>
      Each of them needs a {COMPANY[provider]} account with that address.
    </Text>
  );
};

/** The answer of an invite, as the sheet that sends the link shows it. */
export function invitedWords(
  name: string,
  { request, ...answer }: SharedSpace,
  note: string,
): Invited {
  const { subject, body } = inviteEmail(note, request);
  return {
    name,
    people: answer.shared,
    message: body,
    subject,
    problem: notShared(answer, name, request.provider),
  };
}

/** Invite people to a space that syncs (mockup 25, screen 4). */
export function InvitePage(props: {
  readonly id: string;
  /** Filled in: those who were in it before it ended (Share again). */
  readonly before: readonly string[];
  readonly onBack: () => void;
  readonly onDone: (invited: Invited) => void;
}): ReactElement | null {
  const { spaces, inviteTo } = useFlint();
  const space = spaces.view.find(({ id }) => id === props.id);
  const [people, setPeople] = useState<readonly string[]>(props.before);
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!space?.account) return null;
  const { account, name, members } = space;
  const { provider, address: own } = readAccountKey(account);
  const invited = [...new Set([...people, ...takeAddresses(typed, true).found])];
  const share = (): void => {
    if (busy || invited.length === 0) return;
    setBusy(true);
    setProblem(null);
    inviteTo(space.id, invited)
      .then(
        (answer) => props.onDone(invitedWords(name, answer, note)),
        (error: unknown) => setProblem(said(error, account)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Page
      title={`Invite to ${name}`}
      onBack={props.onBack}
      foot={
        <Button
          primary
          size="large"
          label={busy ? 'One moment…' : 'Share and send the link'}
          disabled={busy || invited.length === 0}
          onPress={share}
        />
      }
    >
      <People
        people={people}
        typed={typed}
        onChange={(next, rest) => {
          setPeople(next);
          setTyped(rest);
        }}
      />
      <Tip>
        {name} is in {DRIVE_NAMES[provider]}, so each of them needs a {COMPANY[provider]} account
        with that address. They can add, change and delete everything in it.
      </Tip>
      <View>
        <Label>Note, if you like</Label>
        <TextInput
          accessibilityLabel="Note"
          placeholder="It goes into the message with the link"
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          maxLength={2000}
          multiline
          value={note}
          onChangeText={setNote}
          style={[styles.field, styles.fieldTall]}
        />
      </View>
      {members.length > 0 && (
        <View>
          <Label>In it now</Label>
          {members.map((member) => (
            <View key={member.address} style={styles.person}>
              <View style={styles.initial}>
                <Text style={styles.initialText}>{spaceLetter(member.name)}</Text>
              </View>
              <View style={styles.grow}>
                <Text numberOfLines={1} style={styles.name}>
                  {member.address === own ? 'You' : member.name}
                </Text>
                <Text numberOfLines={1} style={styles.small}>
                  {member.owner ? `Its files are in this ${DRIVE_NAMES[provider]}` : member.address}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
      <Problem text={problem} />
    </Page>
  );
}

/**
 * A space that is only here starts to sync, or one that ended is hosted afresh by you (Share again,
 * D-190 Q14; mockup 25, screen 12): in which account.
 */
export function HostSheet(props: {
  readonly id: string;
  /** Just added for it. */
  readonly account?: string | undefined;
  readonly onClose: () => void;
  readonly onAccount: () => void;
  /** It ended before: those who were in it, to invite again. */
  readonly onAgain: (people: readonly string[]) => void;
}): ReactElement | null {
  const { accounts, spaces, mobile, say } = useFlint();
  const [space] = useState(() => spaces.view.find(({ id }) => id === props.id));
  const all = accounts.forSpaces();
  const [chosen, setChosen] = useState<string | null>(props.account ?? space?.account ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!space) return null;
  const again = space.ended !== null;
  const account = chosen !== null && all.includes(chosen) ? chosen : (all[0] ?? null);
  const host = (): void => {
    if (busy || account === null) return;
    setBusy(true);
    setProblem(null);
    mobile
      .once(() => spaces.syncWith(space.id, account))
      .then(
        (people) => {
          props.onClose();
          if (again) props.onAgain(people);
          else say(`${space.name} syncs through your ${driveOf(account)} now`);
        },
        (error: unknown) => setProblem(said(error, account)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Sheet label={space.name} onClose={props.onClose}>
      <Text style={styles.title}>
        {again ? `Share “${space.name}” again` : `Turn on sync for “${space.name}”`}
      </Text>
      <Text style={styles.text}>
        {again
          ? 'It starts afresh in your own account. Then you invite the others: each who joins merges with their own copy, and nothing doubles.'
          : 'Its lists and notes come to your other devices, and you can invite people to it.'}
      </Text>
      <Where account={account} onChange={setChosen} onAdd={props.onAccount} />
      <Problem text={problem} />
      <Button
        primary
        label={busy ? 'One moment…' : again ? 'Share it again' : 'Turn on sync'}
        disabled={busy || account === null}
        onPress={host}
      />
      <Button label="Cancel" disabled={busy} onPress={props.onClose} />
    </Sheet>
  );
}

/** Shared; now the link goes the user's own way (mockup 25, screen 5). */
export function SendSheet(props: {
  readonly invited: Invited;
  readonly onClose: () => void;
}): ReactElement {
  const { name, people, message, subject, problem } = props.invited;
  const who = join(people);
  return (
    <Sheet label="Send the invite" onClose={props.onClose}>
      <Text style={styles.title}>
        {people.length === 0 ? 'Nobody was invited' : `${name} is shared with ${who}`}
      </Text>
      {problem !== null && <Tip>{problem}</Tip>}
      {people.length > 0 && (
        <View style={styles.fact}>
          <Icon name="link" size={18} color={color.textIcon} />
          <Text style={[styles.text, styles.grow]}>
            They get in with the link. Flint sends nothing itself: choose WhatsApp, Gmail or any
            other app.
          </Text>
        </View>
      )}
      {people.length > 0 && (
        <Button
          primary
          label="Send the link…"
          onPress={() => void Share.share({ message, title: subject }, { subject })}
        />
      )}
      <Button label="Done" onPress={props.onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.groundWindow },
  grow: { flex: 1, minWidth: 0 },
  dim: { opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: 16 },
  heading: { fontFamily: font.semibold, fontSize: 18, color: color.textHighlight },
  form: { gap: 20, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 },
  foot: { paddingHorizontal: 16, paddingTop: 10 },
  field: {
    minHeight: 52,
    marginTop: 8,
    paddingHorizontal: 16,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundCard,
    fontFamily: font.regular,
    fontSize: size.body,
    color: color.textPrimary,
  },
  fieldTall: { paddingVertical: 14, maxHeight: 160 },
  kinds: { marginTop: 6, gap: 2 },
  wheres: { marginTop: 6, gap: 6 },
  kind: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 62,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.bar,
  },
  kindOn: { backgroundColor: color.groundTile },
  pressed: { backgroundColor: color.groundAction },
  name: { fontFamily: font.medium, fontSize: size.body, color: color.textPrimary },
  small: {
    marginTop: 3,
    fontFamily: font.regular,
    fontSize: 12.5,
    lineHeight: 18,
    color: color.textMuted,
  },
  note: {
    marginTop: 10,
    fontFamily: font.regular,
    fontSize: 13,
    lineHeight: 19,
    color: color.textMuted,
  },
  tip: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundCard,
  },
  tipText: {
    fontFamily: font.regular,
    fontSize: 13.5,
    lineHeight: 20,
    color: color.textSecondary,
  },
  problem: {
    marginTop: 8,
    fontFamily: font.regular,
    fontSize: 13.5,
    lineHeight: 19,
    color: color.textHighlight,
  },
  peopleHead: { flexDirection: 'row', alignItems: 'center' },
  chips: {
    marginTop: 8,
    minHeight: 52,
    padding: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundCard,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '100%',
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: color.groundTile,
  },
  chipText: { flexShrink: 1, fontFamily: font.regular, fontSize: 14, color: color.textBody },
  address: {
    flexGrow: 1,
    minWidth: 150,
    height: 36,
    paddingHorizontal: 8,
    paddingVertical: 0,
    fontFamily: font.regular,
    fontSize: 15,
    color: color.textPrimary,
  },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  initial: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.groundTile,
  },
  initialText: { fontFamily: font.semibold, fontSize: 13, color: color.textHighlight },
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 2 },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
});
