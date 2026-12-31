import { readAccountKey } from '@flint/core/space-sync';
import type { SpaceProvider } from '@flint/core/spaces';
import { useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFlint } from '../flint';
import { driveOf, leaveLabel, spaceLetter, spaceState, withPeople } from '../spaces/words';
import { DRIVE_NAMES } from '../sync/service';
import { COMPANY, join } from '../sync/words';
import { color, font, radius, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Button, Switch } from '../ui/parts';
import { Sheet } from '../ui/Sheet';
import { SpaceLetter } from '../ui/SpaceLetter';

/** Accounts and spaces in Settings (SPACE-10, SPACE-11, D-224). */

/** OneDrive has no permission for shared spaces alone, so it is said before Microsoft asks. */
export const ALL_FILES =
  'Microsoft will ask to let Flint open all your OneDrive files: it has no smaller permission for shared spaces. Flint opens only its spaces.';

/** Signs in, or turns an account's spaces on; what went wrong is said. */
function useSignIn(): {
  readonly busy: boolean;
  readonly run: (work: () => Promise<unknown>, done?: () => void) => void;
} {
  const { say } = useFlint();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: (work, done) => {
      if (busy) return;
      setBusy(true);
      work()
        .then(
          () => done?.(),
          (error: unknown) =>
            say(error instanceof Error ? error.message : 'That account couldn’t be added'),
        )
        .finally(() => setBusy(false));
    },
  };
}

const Fact = (props: { readonly icon: IconName; readonly text: string }): ReactElement => (
  <View style={styles.fact}>
    <Icon name={props.icon} size={18} color={color.textIcon} />
    <Text style={[styles.text, styles.grow]}>{props.text}</Text>
  </View>
);

/** One of the accounts, or (null) another one to add. */
export function AccountSheet(props: {
  readonly account: string | null;
  readonly onClose: () => void;
  /** Another one was added; else the sheet only closes. */
  readonly onAdded?: ((key: string) => void) | undefined;
}): ReactElement {
  const { accounts, spaces } = useFlint();
  const { onClose } = props;
  const { busy, run } = useSignIn();
  /** Remove was tapped once: what it means is said, and a second tap does it. */
  const [asked, setAsked] = useState(false);
  const account = accounts.list().find(({ key }) => key === props.account);
  if (props.account === null) {
    const place = (provider: SpaceProvider, detail: string): ReactElement => (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => {
          let added: string | null = null;
          run(
            async () => void (added = await accounts.add(provider)),
            () => {
              if (added !== null && props.onAdded) props.onAdded(added);
              else onClose();
            },
          );
        }}
        style={({ pressed }) => [styles.choice, (pressed || busy) && styles.pressed]}
      >
        <Icon name="cloud" size={20} color={color.textHeadingSoft} />
        <View style={styles.grow}>
          <Text style={styles.name}>{DRIVE_NAMES[provider]}</Text>
          <Text style={styles.small}>{detail}</Text>
        </View>
        <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
      </Pressable>
    );
    return (
      <Sheet label="Add an account" onClose={onClose}>
        <View>
          <Text style={styles.title}>Add an account</Text>
          <Text style={styles.small}>
            Its spaces come here. Your own lists stay where they are.
          </Text>
        </View>
        {place('google', 'Flint sees only the files it made itself.')}
        {place('microsoft', ALL_FILES)}
      </Sheet>
    );
  }
  const theirs = spaces.view.filter((space) => space.account === props.account);
  const provider = readAccountKey(props.account).provider;
  const on = account?.spaces ?? false;
  return (
    <Sheet label="Account" onClose={onClose}>
      <View>
        <Text style={styles.title}>{readAccountKey(props.account).address}</Text>
        <Text style={styles.small}>
          {account?.lists ? `${driveOf(props.account)} · your own lists` : driveOf(props.account)}
        </Text>
      </View>
      {account?.lists ? (
        <View style={styles.row}>
          <View style={styles.grow}>
            <Text style={styles.name}>Its spaces on this phone</Text>
            <Text style={styles.small}>
              {on
                ? theirs.length === 0
                  ? 'None yet'
                  : join(theirs.map(({ name }) => name))
                : 'Off: they don’t sync here. What is on this phone stays.'}
            </Text>
          </View>
          <Switch
            label="Its spaces on this phone"
            on={on}
            onChange={(next) => {
              const { account: key } = props;
              if (key !== null) run(() => (next ? accounts.turnOn(key) : accounts.turnOff(key)));
            }}
          />
        </View>
      ) : (
        <Fact
          icon="folder"
          text={
            theirs.length === 0
              ? 'None of its spaces is on this phone.'
              : `Its spaces here: ${join(theirs.map(({ name }) => name))}.`
          }
        />
      )}
      {!on && provider === 'microsoft' && <Text style={styles.hint}>{ALL_FILES}</Text>}
      {on && spaces.offers.some((offer) => offer.account === props.account) && (
        <Fact icon="folder" text={`More to add: ${join(namesOf(spaces.offers, props.account))}.`} />
      )}
      {account?.lists && (
        <Text style={styles.hint}>
          Your own lists sync with this account. To remove it, disconnect them under Sync.
        </Text>
      )}
      {account !== undefined && !account.lists && (
        <>
          {asked && (
            <Fact
              icon="cloud"
              text={
                theirs.length === 0
                  ? 'Flint forgets this account on this phone.'
                  : `${join(theirs.map(({ name }) => name))} ${theirs.length === 1 ? 'stays' : 'stay'} on this phone and ${theirs.length === 1 ? 'stops' : 'stop'} syncing here until you add the account again.`
              }
            />
          )}
          <Button
            label={asked ? 'Remove it from this phone' : 'Remove account…'}
            disabled={busy}
            onPress={() => {
              if (!asked) setAsked(true);
              else run(() => accounts.turnOff(account.key), onClose);
            }}
          />
        </>
      )}
    </Sheet>
  );
}

const namesOf = (
  offers: readonly { readonly account: string; readonly name: string }[],
  account: string,
): string[] => offers.flatMap((offer) => (offer.account === account ? [offer.name] : []));

/** A space: who is in it, where it is, how its sync is, and what to do when something is wrong. */
export function SpaceSheet(props: {
  readonly id: string;
  readonly onClose: () => void;
  /** Lists, on this space. */
  readonly onShow: () => void;
  readonly onLeave: () => void;
  readonly onInvite: () => void;
  readonly onRename: () => void;
  /** Starts to sync, or is shared again (`HostSheet`). */
  readonly onHost: () => void;
}): ReactElement | null {
  const { accounts, spaces, showSpace, now, mobile, mobileView, say } = useFlint();
  /** Remove was tapped beside them once; a second tap does it. */
  const [sure, setSure] = useState<string | null>(null);
  const { busy, run } = useSignIn();
  const space = spaces.view.find(({ id }) => id === props.id);
  if (!space) return null;
  const { account, status, people, members, ended } = space;
  const own = account === null ? null : readAccountKey(account).address;
  const signIn = status?.problem === 'Sign in again' && account !== null;
  return (
    <Sheet label={space.name} onClose={props.onClose}>
      <View style={styles.head}>
        <SpaceLetter name={space.name} size="row" />
        <View style={styles.grow}>
          <Text numberOfLines={1} style={styles.title}>
            {space.name}
          </Text>
          <Text style={styles.small}>{withPeople(people)}</Text>
        </View>
      </View>
      {account !== null && (
        <Fact icon="folder" text={`In ${driveOf(account)}, ${readAccountKey(account).address}`} />
      )}
      <Fact
        icon={status?.phase === 'attention' ? 'cloudAlert' : 'cloud'}
        text={
          mobileView.waits && status !== null && status.phase !== 'attention'
            ? 'Waiting for Wi-Fi: Flint is set to sync nothing on mobile data.'
            : sentence(status?.problem ?? spaceState(space, now.getTime()))
        }
      />
      {ended !== null && (
        <Fact icon="folder" text="Nothing in it was deleted. Your copy stays here." />
      )}
      {people.length > 0 && ended === null && (
        <View>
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
                  {member.address}
                  {member.owner ? ' · made it' : ''}
                </Text>
              </View>
              {member.address !== own && !member.owner && space.owned && (
                <Button
                  size="small"
                  label={sure === member.address ? 'Remove?' : 'Remove'}
                  hint={`Remove ${member.name} from ${space.name}`}
                  disabled={busy}
                  onPress={() => {
                    if (sure !== member.address) {
                      setSure(member.address);
                      return;
                    }
                    run(async () => {
                      await mobile.once(() => spaces.removePerson(space.id, member.address));
                      setSure(null);
                      say(`${member.name} can’t open ${space.name} any more, and keeps a copy`);
                    });
                  }}
                />
              )}
            </View>
          ))}
        </View>
      )}
      <Fact icon="bell" text="Your pins and reminders in it stay yours." />
      {signIn && (
        <Button
          primary
          label={`Sign in with ${COMPANY[readAccountKey(account).provider]} again`}
          disabled={busy}
          onPress={() =>
            run(async () => {
              const { provider, address } = readAccountKey(account);
              if ((await accounts.add(provider, address)) !== null)
                await spaces.sync.request(space.id);
            })
          }
        />
      )}
      {account !== null && ended === null && !signIn && status !== null && (
        <Button primary label="Invite people…" onPress={props.onInvite} />
      )}
      {(account === null || ended !== null) && (
        <Button
          primary
          label={ended === null ? 'Turn on sync…' : 'Share it again…'}
          onPress={props.onHost}
        />
      )}
      <Button
        label="Show its lists"
        onPress={() => {
          showSpace(space.id);
          props.onClose();
          props.onShow();
        }}
      />
      {account !== null && status !== null && !signIn && (
        <Button
          label={mobileView.waits ? 'Sync once now' : 'Sync now'}
          onPress={() => void mobile.once(() => spaces.sync.request(space.id))}
        />
      )}
      {account !== null &&
        status === null &&
        ended === null &&
        !accounts.forSpaces().includes(account) && (
          <Button
            label={`Sync the spaces of ${readAccountKey(account).address}`}
            disabled={busy}
            onPress={() => run(() => accounts.turnOn(account))}
          />
        )}
      <Button label="Rename…" onPress={props.onRename} />
      <Button label={leaveLabel(space)} onPress={props.onLeave} />
    </Sheet>
  );
}

const sentence = (text: string): string => (text[0]?.toUpperCase() ?? '') + text.slice(1);

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
  name: { fontFamily: font.semibold, fontSize: 15.5, color: color.textPrimary },
  small: {
    marginTop: 2,
    fontFamily: font.regular,
    fontSize: size.meta,
    lineHeight: 17,
    color: color.textMuted,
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
  hint: { fontFamily: font.regular, fontSize: 13, lineHeight: 19, color: color.textMuted },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundTile,
  },
});
