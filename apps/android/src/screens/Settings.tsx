import {
  fixedPartProblem,
  inferLinkPattern,
  LINK_PRESETS,
  patternFromPreset,
  presetSample,
  type LinkPattern,
} from '@flint/core/links';
import Constants from 'expo-constants';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import {
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import {
  allowNotifications,
  canScheduleExact,
  notificationsAllowed,
  openExactAlarmSettings,
  openNotificationSettings,
  setSnoozeMinutes,
} from '../../modules/flint-reminders';
import { flintSystem } from '../../modules/flint-system';
import { appState, saveAppState } from '../app-state';
import { useFlint } from '../flint';
import { syncReminders } from '../reminders';
import { showNow } from '../widgets';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Reveal, Rows } from '../ui/presence';
import { Button, IconButton, Label, Switch } from '../ui/parts';
import { mobileChoice, SyncCard } from './Sync';
import { driveOf, switcherLine } from '../spaces/words';
import { newestVersion, releasePage } from '../updates';
import { dayStamp } from '../workspace/side-files';
import { isNewer } from '../workspace/versions';
import type { LinkSettings } from '../note/NoteEditorDom';

const VERSION = Constants.expoConfig?.version ?? '';
const SITE = 'https://flintnotes.app';

export function Row(props: {
  readonly title: string;
  readonly icon?: IconName;
  /** In the icon's place. */
  readonly mark?: ReactNode;
  readonly detail?: string;
  readonly first?: boolean;
  readonly onPress?: () => void;
  /** Pressing it opens something: a chevron says so, unless its value is enough. */
  readonly bare?: boolean;
  readonly children?: ReactNode;
}): ReactElement {
  const content = (
    <>
      {props.icon && <Icon name={props.icon} size={20} color={color.textSecondary} />}
      {props.mark}
      <View style={styles.words}>
        <Text style={styles.body}>{props.title}</Text>
        {props.detail !== undefined && <Text style={styles.small}>{props.detail}</Text>}
      </View>
      {props.children}
      {props.onPress && !props.bare && (
        <View style={styles.chevron}>
          <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
        </View>
      )}
    </>
  );
  const look = [styles.row, !props.first && styles.line];
  if (!props.onPress) return <View style={look}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [look, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

export function Card(props: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <>
      <View style={styles.label}>
        <Label>{props.label}</Label>
      </View>
      <View style={styles.card}>{props.children}</View>
    </>
  );
}

/** The accounts, and the spaces that are here (SPACE-10, SPACE-11, mockup 24). */
function AccountsCard(props: {
  readonly onAccount: (key: string | null) => void;
  readonly onSpace: (id: string) => void;
  readonly onNewSpace: () => void;
  readonly onJoin: () => void;
}): ReactElement {
  const { accounts, spaces, workspace } = useFlint();
  const count = (id: string): string => {
    const { items } = workspace.listsView('manual', id);
    const all = items.flatMap((item) => (item.kind === 'group' ? item.lists : [item.list])).length;
    return all === 1 ? '1 list or note' : `${all} lists and notes`;
  };
  return (
    <>
      <Card label="Accounts">
        <Rows items={accounts.list().map((account) => ({ id: account.key, account }))}>
          {({ item: { account } }, index) => (
            <Row
              first={index === 0}
              title={account.address}
              detail={[
                driveOf(account.key),
                ...(account.lists ? ['your own lists'] : []),
                ...(account.spaces
                  ? spaces.view.flatMap((each) => (each.account === account.key ? [each.name] : []))
                  : ['its spaces are off']),
              ].join(' · ')}
              onPress={() => props.onAccount(account.key)}
            />
          )}
        </Rows>
        <Row
          first={accounts.list().length === 0}
          title="Add an account…"
          detail="For spaces in another Google or Microsoft account"
          bare
          onPress={() => props.onAccount(null)}
        >
          <Icon name="plus" size={18} color={color.textSecondary} />
        </Row>
      </Card>
      <Card label="Spaces">
        <Rows items={spaces.view}>
          {({ item: space }, index) => (
            <Row
              first={index === 0}
              title={space.name}
              detail={`${switcherLine(space)} · ${count(space.id)}`}
              onPress={() => props.onSpace(space.id)}
            />
          )}
        </Rows>
        <Row first={spaces.view.length === 0} title="New space…" bare onPress={props.onNewSpace}>
          <Icon name="plus" size={18} color={color.textSecondary} />
        </Row>
        <Row title="Join with a link…" bare onPress={props.onJoin}>
          <Icon name="link" size={18} color={color.textSecondary} />
        </Row>
      </Card>
    </>
  );
}

/** MOB-12: the phone's settings. */
export function Settings(props: {
  /** It is the tab on screen: only then is GitHub asked for a newer version (MOB-12). */
  readonly on: boolean;
  readonly onTrash: () => void;
  readonly onWhatSyncs: () => void;
  readonly onChooseSync: () => void;
  readonly onConnect: () => void;
  readonly onSwitchPlace: () => void;
  readonly onSnooze: () => void;
  readonly onNewSpace: () => void;
  readonly onJoin: () => void;
  /** An account, or null for another one; a space (SPACE-10, SPACE-11). */
  readonly onAccount: (key: string | null) => void;
  readonly onSpace: (id: string) => void;
  readonly onMobile: () => void;
  readonly onLinks: () => void;
  readonly onQuick: () => void;
  /** Get started again, in Inbox (MOB-12, D-233). */
  readonly onGuide: () => void;
  readonly links: LinkSettings;
  readonly snooze: number;
}): ReactElement {
  const { workspace, say, syncView, accounts, mobileView } = useFlint();
  const [exact, setExact] = useState(canScheduleExact);
  const [allowed, setAllowed] = useState(notificationsAllowed);
  const [asleep, setAsleep] = useState(() => flintSystem.worksAsleep());
  const [hidden, setHidden] = useState(() => appState().hideReminderText ?? false);
  const trash = workspace
    .spaces()
    .reduce((sum, { id }) => sum + workspace.listsView('manual', id).trash, 0);
  const [copying, setCopying] = useState(false);
  const [newest, setNewest] = useState<string | null>(null);

  useEffect(() => {
    const state = AppState.addEventListener('change', () => {
      setExact(canScheduleExact());
      setAllowed(notificationsAllowed());
      setAsleep(flintSystem.worksAsleep());
    });
    return () => state.remove();
  }, []);
  const { on } = props;
  useEffect(() => {
    if (!on) return;
    setExact(canScheduleExact());
    setAllowed(notificationsAllowed());
    setAsleep(flintSystem.worksAsleep());
    void newestVersion(Date.now()).then(setNewest);
  }, [on]);

  /** Android keeps this switch: Flint asks once, after that its own page is the way, also off. */
  const switchNotifications = (on: boolean): void => {
    if (!on) openNotificationSettings();
    else
      void allowNotifications().then((now) => {
        setAllowed(now);
        if (!now) openNotificationSettings();
      });
  };

  const copy = (): void => {
    setCopying(true);
    flintSystem
      .export(`Flint ${dayStamp(new Date())}`)
      .then(
        (count) => {
          if (count >= 0) say(count === 1 ? 'Copied 1 file' : `Copied ${count} files`);
        },
        () => say('The copy couldn’t be made. Your notes are unchanged.'),
      )
      .finally(() => setCopying(false));
  };

  return (
    <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
      <Text accessibilityRole="header" style={[styles.title, styles.titleTab]}>
        Settings
      </Text>

      <View style={styles.label}>
        <Label>Sync</Label>
      </View>
      <View style={styles.sync}>
        <SyncCard
          onConnect={props.onConnect}
          onSwitch={props.onSwitchPlace}
          onWhat={props.onWhatSyncs}
          onChoose={props.onChooseSync}
        />
      </View>

      <AccountsCard
        onAccount={props.onAccount}
        onSpace={props.onSpace}
        onNewSpace={props.onNewSpace}
        onJoin={props.onJoin}
      />

      <Reveal on={syncView.email !== null || accounts.forSpaces().length > 0}>
        <Card label="On mobile data">
          <Row first title="What syncs" onPress={props.onMobile}>
            <Text style={styles.value}>{mobileChoice(mobileView.choice)}</Text>
          </Row>
        </Card>
      </Reveal>

      <Card label="Reminders">
        <Row first title="Snooze for" bare onPress={props.onSnooze}>
          <Text style={[styles.value, styles.mono]}>{props.snooze} min</Text>
        </Row>
        <Row
          title="Hide the task’s text"
          detail="A notification says only “Flint reminder”, a widget only how many tasks are left"
        >
          <Switch
            label="Hide the task’s text"
            on={hidden}
            onChange={(on) => {
              setHidden(on);
              saveAppState({ hideReminderText: on });
              syncReminders(workspace, syncView.email, new Date());
              showNow(workspace);
            }}
          />
        </Row>
      </Card>

      <Card label="Permissions">
        <Row
          first
          title="Notifications"
          detail={allowed ? 'Reminders can show' : 'Off: reminders can’t show'}
        >
          <Switch label="Notifications" on={allowed} onChange={switchNotifications} />
        </Row>
        <Row
          title="Reminders on time"
          detail={
            exact
              ? 'They come at their exact minute'
              : 'Off: they can come late. Android calls it alarms.'
          }
        >
          <Switch label="Reminders on time" on={exact} onChange={openExactAlarmSettings} />
        </Row>
        <Row
          title="Sync while the phone sleeps"
          detail={
            asleep
              ? 'Reminders from your PC arrive with Flint closed'
              : 'Off: a reminder set on your PC can come late. Optional, and only for sync.'
          }
        >
          <Switch
            label="Sync while the phone sleeps"
            on={asleep}
            onChange={(on) => (on ? flintSystem.askToWorkAsleep() : void Linking.openSettings())}
          />
        </Row>
      </Card>

      <Card label="Writing">
        <Row
          first
          title="Quick capture"
          detail="From a button, the home screen or the lock screen"
          onPress={props.onQuick}
        />
        <Row title="Link patterns" onPress={props.onLinks}>
          <Text style={styles.value}>{props.links.patterns.length}</Text>
        </Row>
      </Card>

      {newest !== null && isNewer(newest, VERSION) && (
        <Animated.View entering={FadeIn.duration(duration.state)}>
          <Card label="Update">
            <Row
              first
              title={`Flint for Android ${newest} is available`}
              detail="Download it from its page on GitHub"
              onPress={() => void Linking.openURL(releasePage(newest))}
            />
          </Card>
        </Animated.View>
      )}
      <Card label="Your notes">
        <Row
          first
          title="They are kept inside Flint"
          detail={
            syncView.email === null
              ? 'Uninstalling Flint deletes what you haven’t exported.'
              : 'Uninstalling Flint deletes what isn’t synced.'
          }
        />
        <Row title="Export" detail="Copy everything as markdown to a folder">
          <Button
            size="small"
            label={copying ? 'Copying…' : 'Export…'}
            disabled={copying}
            onPress={copy}
          />
        </Row>
        <Row title="Trash" detail="Kept for 30 days" onPress={props.onTrash}>
          <Text style={styles.value}>{trash > 0 ? trash : ''}</Text>
        </Row>
      </Card>
      <View style={styles.about}>
        <Text style={styles.aboutText}>Flint {VERSION} · </Text>
        <About label="Privacy" url={`${SITE}/privacy/`} />
        <Text style={styles.aboutText}> · </Text>
        <About label="What’s new" url={releasePage(VERSION)} />
        <Text style={styles.aboutText}> · </Text>
        <About label="Get started" onPress={props.onGuide} />
      </View>
    </ScrollView>
  );
}

function About(
  props: { readonly label: string } & ({ readonly url: string } | { readonly onPress: () => void }),
): ReactElement {
  return (
    <Pressable
      accessibilityRole={'url' in props ? 'link' : 'button'}
      hitSlop={{ top: 16, bottom: 16, left: 4, right: 4 }}
      onPress={() => ('url' in props ? void Linking.openURL(props.url) : props.onPress())}
      style={({ pressed }) => pressed && styles.faded}
    >
      <Text style={styles.aboutText}>{props.label}</Text>
    </Pressable>
  );
}

export const SNOOZES = [5, 10, 15, 30, 60];

export function saveSnooze(minutes: number): void {
  setSnoozeMinutes(minutes);
  saveAppState({ snoozeMinutes: minutes });
}

/** NOTE-07: a pattern is made from an example, as on the PC; the built-in ones can be turned off. */
export function LinkPatterns(props: {
  readonly links: LinkSettings;
  readonly onChange: (links: LinkSettings) => void;
  readonly onBack: () => void;
}): ReactElement {
  const { links, onChange } = props;
  const [url, setUrl] = useState('');
  const [short, setShort] = useState('');
  const suggested = patternFromPreset(url);
  const inferred = inferLinkPattern([{ url, short }]);
  const pattern: LinkPattern | null =
    short.trim() === '' ? (suggested?.pattern ?? null) : inferred.pattern;
  const problem =
    url.trim() === ''
      ? null
      : pattern
        ? fixedPartProblem(pattern)
        : short.trim() === ''
          ? 'Now write how you want it to read, like AB#42.'
          : (inferred.problem ?? 'Use the part of the link that changes, like its number.');
  const twice = pattern !== null && links.patterns.some((other) => other.short === pattern.short);

  const add = (): void => {
    if (!pattern || problem !== null || twice) return;
    onChange({ ...links, patterns: [...links.patterns, pattern] });
    setUrl('');
    setShort('');
  };

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
      </View>
      <Text accessibilityRole="header" style={styles.title}>
        Link patterns
      </Text>
      <Text style={styles.lead}>
        A short form like AB#42 in your notes opens its page, and a pasted link shows as its short
        form.
      </Text>
      <Card label="New pattern">
        <View style={styles.form}>
          <TextInput
            accessibilityLabel="An example link"
            placeholder="An example link: https://…/42"
            placeholderTextColor={color.textFaint}
            cursorColor={color.accent}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            value={url}
            onChangeText={setUrl}
            style={styles.field}
          />
          <TextInput
            accessibilityLabel="Its short form"
            placeholder={
              suggested ? `Its short form (${suggested.pattern.short})` : 'Its short form: AB#42'
            }
            placeholderTextColor={color.textFaint}
            cursorColor={color.accent}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            value={short}
            onChangeText={setShort}
            onSubmitEditing={add}
            style={styles.field}
          />
          {(problem ?? (twice ? 'You have that one already.' : null)) !== null && (
            <Text style={styles.small}>{problem ?? 'You have that one already.'}</Text>
          )}
          <Button
            label={pattern && problem === null ? `Add ${pattern.short}` : 'Add'}
            primary
            disabled={!pattern || problem !== null || twice}
            onPress={add}
          />
        </View>
      </Card>
      <Reveal on={links.patterns.length > 0}>
        <Card label="Yours">
          <Rows items={links.patterns.map((each) => ({ id: each.short, each }))}>
            {({ item: { each } }, index) => (
              <Row first={index === 0} title={each.short} detail={each.url}>
                <IconButton
                  icon="trash"
                  label={`Remove ${each.short}`}
                  size={18}
                  onPress={() =>
                    onChange({
                      ...links,
                      patterns: links.patterns.filter((other) => other !== each),
                    })
                  }
                />
              </Row>
            )}
          </Rows>
        </Card>
      </Reveal>
      <Card label="Built in">
        {LINK_PRESETS.map((preset, index) => {
          const on = !links.builtInOff.includes(preset.id);
          return (
            <Row
              key={preset.id}
              first={index === 0}
              title={preset.label}
              detail={`Shows as ${presetSample(preset)}`}
            >
              <Switch
                label={preset.label}
                on={on}
                onChange={(next) =>
                  onChange({
                    ...links,
                    builtInOff: next
                      ? links.builtInOff.filter((id) => id !== preset.id)
                      : [...links.builtInOff, preset.id],
                  })
                }
              />
            </Row>
          );
        })}
      </Card>
    </ScrollView>
  );
}

/** A page's own parts, for the pages that open from here. */
export const pageStyles = StyleSheet.create({
  page: { paddingBottom: 90 },
  header: { flexDirection: 'row', paddingHorizontal: 4, paddingTop: 10 },
  title: {
    marginHorizontal: 20,
    marginTop: 4,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  titleTab: { marginTop: 24, marginBottom: 6 },
  lead: {
    marginHorizontal: 20,
    marginTop: 8,
    fontFamily: font.regular,
    fontSize: 14.5,
    lineHeight: 21,
    color: color.textMuted,
  },
});

const styles = StyleSheet.create({
  ...pageStyles,
  label: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8 },
  sync: { marginHorizontal: 16 },
  card: {
    marginHorizontal: 16,
    overflow: 'hidden',
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  line: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  pressed: { backgroundColor: color.groundHover },
  words: { flex: 1, gap: 2 },
  body: { fontFamily: font.regular, fontSize: 15.5, color: color.textBody },
  small: { fontFamily: font.regular, fontSize: size.meta, lineHeight: 16, color: color.textMuted },
  value: { fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  /** 8 px after a value (mockup 14), in a row with 12 px between its parts. */
  chevron: { marginLeft: -4 },
  mono: { fontFamily: font.mono },
  about: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: 20, marginTop: 18 },
  aboutText: { fontFamily: font.regular, fontSize: size.meta, color: color.textMuted },
  faded: { opacity: 0.6 },
  form: { gap: 10, padding: 16 },
  field: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
    fontFamily: font.regular,
    fontSize: 15.5,
    color: color.textPrimary,
  },
});
