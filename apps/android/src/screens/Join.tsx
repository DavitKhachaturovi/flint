import { inOrganisation, unpackRef } from '@flint/core/microsoft';
import { readAccountKey, type InvitedSpace } from '@flint/core/space-sync';
import type { JoinRequest } from '@flint/core/spaces';
import Constants from 'expo-constants';
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { Share, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useFlint } from '../flint';
import { readInvite, type JoinStep } from '../spaces/join';
import { COMPANY, join } from '../sync/words';
import { DRIVE_NAMES } from '../sync/service';
import { color, duration, font, radius, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Button } from '../ui/parts';
import { Sheet } from '../ui/Sheet';
import { SpaceLetter } from '../ui/SpaceLetter';
import { megabytes } from '../ui/waiting';
import { ALL_FILES } from './Accounts';

/** Joining a space from an invite link (SPACE-06, SPACE-11, D-227; mockup 25). */

const scheme = (Constants.expoConfig?.extra?.['scheme'] as string | undefined) ?? 'flint';
const PINS = 'Your pins and reminders in it stay yours.';

const Fact = (props: { readonly icon: IconName; readonly children: React.ReactNode }) => (
  <View style={styles.fact}>
    <Icon name={props.icon} size={18} color={color.textIcon} />
    <Text style={[styles.text, styles.grow]}>{props.children}</Text>
  </View>
);

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** `3 lists, 2 notes and 1 group`, or that there is nothing yet. */
function holds({ lists, notes, groups }: InvitedSpace): string {
  const parts = [
    ...(lists > 0 ? [counted(lists, 'list')] : []),
    ...(notes > 0 ? [counted(notes, 'note')] : []),
    ...(groups > 0 ? [counted(groups, 'group')] : []),
  ];
  return parts.length === 0 ? 'Nothing is in it yet' : join(parts);
}

/** A link that opened Flint, or (null) one to paste. */
export function JoinSheet(props: {
  readonly link: string | null;
  readonly onClose: () => void;
  /** Lists, on the space that was joined. */
  readonly onShow: () => void;
}): ReactElement {
  const first = props.link === null ? null : readInvite(props.link, scheme);
  const [request, setRequest] = useState<JoinRequest | null>(first?.ok ? first.request : null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState(first && !first.ok ? first.problem : null);
  if (request) return <Invite request={request} onClose={props.onClose} onShow={props.onShow} />;
  const go = (): void => {
    const read = readInvite(text, scheme);
    if (read.ok) setRequest(read.request);
    else setProblem(read.problem);
  };
  return (
    <Sheet label="Join with a link" onClose={props.onClose}>
      <View>
        <Text style={styles.title}>Join with a link</Text>
        <Text style={styles.small}>Paste the invite link someone sent you.</Text>
      </View>
      <TextInput
        autoFocus={props.link === null}
        accessibilityLabel="Invite link"
        placeholder="flintnotes.app/join…"
        placeholderTextColor={color.textFaint}
        cursorColor={color.accent}
        selectionColor={color.accent}
        autoCapitalize="none"
        autoCorrect={false}
        inputMode="url"
        returnKeyType="go"
        submitBehavior="submit"
        value={text}
        onChangeText={(next) => {
          setText(next);
          setProblem(null);
        }}
        onSubmitEditing={go}
        style={styles.field}
      />
      {problem !== null && (
        <Animated.Text
          entering={FadeIn.duration(duration.fast)}
          exiting={FadeOut.duration(duration.fast)}
          style={styles.problem}
        >
          {problem}
        </Animated.Text>
      )}
      <Button primary label="Go on" disabled={text.trim() === ''} onPress={go} />
    </Sheet>
  );
}

function Invite(props: {
  readonly request: JoinRequest;
  readonly onClose: () => void;
  readonly onShow: () => void;
}): ReactElement {
  const { request, onClose, onShow } = props;
  const { joining, showSpace, say } = useFlint();
  const [invite] = useState(() => joining(request));
  const step = useSyncExternalStore(invite.subscribe, () => invite.step);
  useEffect(() => {
    void invite.start();
    return invite.close;
  }, [invite]);
  useEffect(() => {
    if (step.kind !== 'done') return;
    showSpace(step.space);
    const people = step.people.length > 0 ? ` · with ${join(step.people)}` : '';
    say(step.already ? `${step.name} is on this phone already` : `Joined ${step.name}${people}`);
    onClose();
    onShow();
  }, [onClose, onShow, say, showSpace, step]);

  const drive = DRIVE_NAMES[request.provider];
  const company = COMPANY[request.provider];
  const name = step.kind === 'question' ? step.inside.name : request.name;
  const under =
    step.kind === 'question'
      ? `${step.inside.by === null ? `In ${drive}` : `In ${step.inside.by}’s ${drive}`}`
      : `From an invite link · ${drive}`;
  return (
    <Sheet label={`Join ${name}`} onClose={onClose}>
      <View style={styles.head}>
        <SpaceLetter name={name} size="row" />
        <View style={styles.grow}>
          <Text style={styles.title}>{titleOf(step, name)}</Text>
          <Text style={styles.small}>{under}</Text>
        </View>
      </View>
      <Animated.View key={step.kind} entering={FadeIn.duration(duration.fast)} style={styles.body}>
        <Body step={step} request={request} />
        {step.kind === 'ask' && (
          <Button primary label={`Go on with ${company}`} onPress={() => void invite.page()} />
        )}
        {step.kind === 'one-file' && (
          <Button primary label="Pick both files" onPress={() => void invite.page()} />
        )}
        {step.kind === 'no-access' && (
          <Button primary label="Try another account" onPress={() => void invite.page()} />
        )}
        {step.kind === 'admin' && (
          <>
            <Button
              primary
              label="Send the approval link…"
              onPress={() => void Share.share({ message: step.link })}
            />
            <Button label="Try another account" onPress={() => void invite.page()} />
          </>
        )}
        {step.kind === 'question' && (
          <>
            <Button primary label="Join" onPress={() => void invite.join()} />
            <Button label="Use another account…" onPress={() => void invite.page()} />
          </>
        )}
        {step.kind === 'copy' && (
          <>
            <Button primary label="Join with my copy" onPress={() => void invite.join()} />
            <Button label="Put my copy in Trash and join" onPress={() => void invite.afresh()} />
          </>
        )}
        {step.kind === 'failed' && (
          <Button primary label="Try again" onPress={() => void invite.start()} />
        )}
        {step.kind !== 'joining' && step.kind !== 'done' && (
          <Button label="Cancel" onPress={onClose} />
        )}
      </Animated.View>
    </Sheet>
  );
}

function titleOf(step: JoinStep, name: string): string {
  switch (step.kind) {
    case 'joining':
    case 'done':
      return `Joining “${name}”…`;
    case 'failed':
      return `“${name}” couldn’t be joined`;
    case 'no-access':
      return `This account can’t open “${name}”`;
    case 'copy':
      return `Your copy of “${step.name}” is here`;
    case 'one-file':
      return 'One file is still missing';
    case 'admin':
      return 'Your organisation has to approve Flint';
    default:
      return `Join “${name}”?`;
  }
}

function Body(props: { readonly step: JoinStep; readonly request: JoinRequest }): ReactElement {
  const { step, request } = props;
  switch (step.kind) {
    case 'checking':
      return <Fact icon="cloudBusy">Looking at the space…</Fact>;
    case 'joining':
    case 'done':
      return <Fact icon="cloudBusy">Its lists come in a moment.</Fact>;
    case 'ask':
      return request.provider === 'google' ? (
        <>
          <Fact icon="person">
            Everyone in it can add, change and delete. Your pins and reminders stay yours.
          </Fact>
          <Fact icon="check">
            Google now shows the space’s <Text style={styles.strong}>two files. Tick both,</Text>{' '}
            then tap Select. Flint sees no other file of yours.
          </Fact>
        </>
      ) : (
        <>
          <Fact icon="person">
            Sign in with the account you were invited with. Flint then shows what is in the space,
            and asks before it joins.
          </Fact>
          <Fact icon="lock">{ALL_FILES}</Fact>
        </>
      );
    case 'question':
      return (
        <>
          <Fact icon="cloud">
            You join with <Text style={styles.strong}>{readAccountKey(step.account).address}</Text>.
            {owns(step) ? ' This account made the space.' : ''}
          </Fact>
          <Fact icon="folder">
            {holds(step.inside)}.
            {step.inside.filesSize > 1_000
              ? ` Its pictures and files: ${megabytes(step.inside.filesSize)}.`
              : ''}
          </Fact>
          <Fact icon="person">
            {step.inside.with.length > 0 ? `Also with ${join(step.inside.with)}. ` : ''}
            Everyone in it can add, change and delete.
          </Fact>
          <Fact icon="bell">{PINS}</Fact>
        </>
      );
    case 'copy':
      return (
        <>
          <Fact icon="folder">
            It is the same space, from before it stopped syncing here. With your copy, everything in
            it goes to everyone in “{step.inside.name}”, also what you added since.
          </Fact>
          {step.inside.by !== null && (
            <Fact icon="person">Its files are {step.inside.by}’s now.</Fact>
          )}
        </>
      );
    case 'one-file':
      return (
        <Fact icon="check">
          The space has <Text style={styles.strong}>two files,</Text> and Flint needs both. On
          Google’s page tick both of them, then tap Select.
        </Fact>
      );
    case 'no-access':
      return (
        <>
          <Fact icon="person">
            You used {step.account}. The invite was probably sent to another of your addresses, or
            you were removed from the space since.
          </Fact>
          {request.provider === 'microsoft' && <Fact icon="cloud">{kindOf(request)}</Fact>}
        </>
      );
    case 'admin':
      return (
        <Fact icon="lock">
          This is a work or school account. An administrator there has to approve Flint first: send
          them the link, and open the invite again once it is done.
        </Fact>
      );
    case 'failed':
      return <Fact icon="cloudAlert">{step.problem}</Fact>;
  }
}

const owns = ({ account, inside }: Extract<JoinStep, { kind: 'question' }>): boolean =>
  inside.members.some(
    (member) =>
      member.owner &&
      member.address.toLowerCase() === readAccountKey(account).address.toLowerCase(),
  );

/** Microsoft keeps personal OneDrives and organisations' apart (D-222). */
function kindOf(request: JoinRequest): string {
  const ref = unpackRef(request.spaceFile);
  return ref && inOrganisation(ref)
    ? 'It is in an organisation’s OneDrive: only accounts of that organisation can open it.'
    : 'It is in a personal OneDrive: a work or school account can’t open it.';
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  body: { gap: 10 },
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  small: {
    marginTop: 3,
    fontFamily: font.regular,
    fontSize: size.meta,
    lineHeight: 17,
    color: color.textMuted,
  },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 2 },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
  strong: { fontFamily: font.semibold, color: color.textHighlight },
  field: {
    height: 52,
    paddingHorizontal: 16,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundCard,
    fontFamily: font.regular,
    fontSize: size.body,
    color: color.textPrimary,
  },
  problem: { fontFamily: font.regular, fontSize: 13.5, color: color.textSecondary },
});
