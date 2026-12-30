import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { SLOW_SYNC_MS, settledPhase, shownPhase } from '@flint/core/sync';
import { useFlint } from '../flint';
import { DRIVE_NAMES, type SyncProvider, type SyncService, type SyncView } from '../sync/service';
import type { MobileChoice } from '../sync/mobile-data';
import {
  ago,
  countsLine,
  explanation,
  markOf,
  otherPlace,
  stateLine,
  type SyncMark,
} from '../sync/words';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Button, IconButton, Label } from '../ui/parts';
import { Sheet, SheetRow } from '../ui/Sheet';
import { shownName } from '../workspace/names';
import type { ListSummary } from '../workspace/views';

/** Sync's screens (SYNC-01, MOB-13): the sheet with its state, what syncs, and what to choose. */

const MARKS: Readonly<Record<SyncMark, IconName>> = {
  ok: 'cloudOk',
  busy: 'cloudBusy',
  offline: 'cloudOff',
  alert: 'cloudAlert',
  none: 'cloud',
  wait: 'cloudWait',
};
const PAGES: Readonly<Record<SyncProvider, { readonly trash: string; readonly storage: string }>> =
  {
    google: {
      trash: 'https://drive.google.com/drive/trash',
      storage: 'https://one.google.com/storage',
    },
    microsoft: {
      trash: 'https://onedrive.live.com/?v=recycle',
      storage: 'https://onedrive.live.com/?v=managestorage',
    },
  };

/**
 * The phase the cloud shows: a run only once it is slow, so that it keeps still while the user types (D-215).
 */
function useSteadyPhase<P extends string>(phase: P): P {
  const [seen, setSeen] = useState({ phase, settled: settledPhase(phase, null), slow: false });
  // Kept with the phase it belongs to, so the first frame of a new one is right already.
  const now =
    seen.phase === phase
      ? seen
      : { phase, settled: settledPhase(phase, seen.settled), slow: false };
  if (now !== seen) setSeen(now);
  useEffect(() => {
    if (phase !== 'syncing') return undefined;
    const timer = setTimeout(() => setSeen((last) => ({ ...last, slow: true })), SLOW_SYNC_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return shownPhase(phase, now.settled, now.slow);
}

const WAITS = 'Waiting for Wi-Fi';

/** The cloud in a header: how sync is, for a glance. */
export function SyncButton(props: { readonly onPress: () => void }): ReactElement {
  const { syncView, now, mobileView } = useFlint();
  const shown = { ...syncView, phase: useSteadyPhase(syncView.phase) };
  const mark = markOf(shown, mobileView.waits);
  return (
    <Animated.View key={mark} entering={FadeIn.duration(duration.base)}>
      <IconButton
        icon={MARKS[mark]}
        label={
          mark === 'none'
            ? 'Sync'
            : `Sync: ${mark === 'wait' ? WAITS : stateLine(shown, now.getTime())}`
        }
        {...(mark === 'alert' && { tint: color.textHighlight })}
        onPress={props.onPress}
      />
    </Animated.View>
  );
}

/** Today's header line: "Synced 2 min ago" (mockup 14); nothing while Drive isn't connected. */
export function SyncLine(props: { readonly onPress: () => void }): ReactElement | null {
  const { syncView, now, mobileView } = useFlint();
  const shown = { ...syncView, phase: useSteadyPhase(syncView.phase) };
  if (syncView.phase === 'disconnected') return null;
  const mark = markOf(shown, mobileView.waits);
  return (
    <Animated.View
      entering={FadeIn.duration(duration.state)}
      exiting={FadeOut.duration(duration.fast)}
    >
      <Pressable
        accessibilityRole="button"
        onPress={props.onPress}
        hitSlop={10}
        style={({ pressed }) => [styles.line, pressed && styles.pressed]}
      >
        <Icon
          name={MARKS[mark === 'busy' ? 'ok' : mark]}
          size={20}
          color={mark === 'alert' ? color.textHighlight : color.textIcon}
          weight={1.9}
        />
        <Text numberOfLines={1} style={styles.lineText}>
          {mark === 'wait' ? WAITS : stateLine(shown, now.getTime(), true)}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

/** Every list and note as Settings and the sheet count them. */
function useLists(): readonly { readonly id: string; readonly mode: 'tasks' | 'note' }[] {
  return useFlint()
    .workspace.listInfos()
    .filter(({ space }) => space === undefined);
}

/** What can be done about the state it is in. */
function actionsFor(
  sync: SyncService,
  { phase, problem, provider, moving, moved, switchError, switchOther }: SyncView,
): {
  readonly label: string;
  readonly run: () => void;
  readonly primary?: boolean;
  /** Also while it is busy. */
  readonly always?: boolean;
}[] {
  const page = (url: string) => (): void => void Linking.openURL(url).catch(() => undefined);
  if (phase === 'setup' || phase === 'disconnected' || phase === 'signing-in') return [];
  if (phase === 'moving')
    return moving?.settled === false
      ? [{ label: 'Cancel', run: () => sync.cancelSwitch(), always: true }]
      : [];
  if (phase === 'moved' && moved)
    return [
      { label: 'Switch this phone too', run: () => void sync.follow(), primary: true },
      ...(switchOther ? [{ label: 'Use another account', run: () => void sync.follow(true) }] : []),
    ];
  if (switchError !== null && problem === null)
    return [
      {
        label: 'Try again',
        run: () => void sync.switchTo(otherPlace(provider)),
        primary: true,
      },
      { label: 'Not now', run: () => sync.cancelSwitch() },
    ];
  switch (problem?.kind) {
    case 'auth':
      return [{ label: 'Sign in again', run: () => void sync.connect(), primary: true }];
    case 'folder-gone':
      return [
        {
          label: `Restore it in ${DRIVE_NAMES[provider]}`,
          run: page(PAGES[provider].trash),
          primary: true,
        },
        {
          label: 'Start a new folder',
          run: () =>
            Alert.alert(
              `Start a new folder in ${DRIVE_NAMES[provider]}?`,
              'What syncs on this phone goes up into it. Your other devices sync with it once they start a new folder too.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Start a new folder', onPress: () => void sync.newFolder() },
              ],
            ),
        },
        { label: 'Try again', run: () => void sync.request() },
      ];
    case 'quota':
      return [
        { label: 'Free up space', run: page(PAGES[provider].storage), primary: true },
        { label: 'Try again', run: () => void sync.request() },
      ];
    default:
      return [
        { label: phase === 'synced' ? 'Sync now' : 'Try again', run: () => void sync.request() },
      ];
  }
}

const CHOICES: readonly {
  readonly choice: MobileChoice;
  readonly name: string;
  readonly what: string;
}[] = [
  {
    choice: 'nothing',
    name: 'Nothing',
    what: 'Flint syncs only on Wi-Fi. Changes from others, and reminders set on your PC, wait until then.',
  },
  {
    choice: 'text',
    name: 'Lists and notes',
    what: 'Tasks, lists and notes sync on any network. Pictures and files wait for Wi-Fi, or for Get now.',
  },
  {
    choice: 'everything',
    name: 'Everything',
    what: 'Pictures and files too. This can use a lot of data.',
  },
];

export const mobileChoice = (choice: MobileChoice): string =>
  CHOICES.find((each) => each.choice === choice)?.name ?? '';

/** D-224 Q3, mockup 24: what syncs on mobile data, for your own lists and for spaces alike. */
export function MobileSheet(props: { readonly onClose: () => void }): ReactElement {
  const { mobileView, chooseMobile } = useFlint();
  return (
    <Sheet label="On mobile data" onClose={props.onClose}>
      <Text style={styles.sheetTitle}>On mobile data</Text>
      <View accessibilityRole="radiogroup" style={styles.modes}>
        {CHOICES.map(({ choice, name, what }) => {
          const on = mobileView.choice === choice;
          return (
            <Pressable
              key={choice}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => {
                chooseMobile(choice);
                props.onClose();
              }}
              style={({ pressed }) => [styles.mode, on && styles.modeOn, pressed && styles.pressed]}
            >
              <View style={styles.grow}>
                <Text style={styles.choiceTitle}>{name}</Text>
                <Text style={[styles.small, styles.modeWhat]}>{what}</Text>
              </View>
              {on && <Icon name="check" size={18} color={color.textHighlight} weight={2.4} />}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

/** The cloud waits for Wi-Fi: why, and what can be done (mockup 24, screen 8). */
function WaitingSheet(props: {
  readonly onClose: () => void;
  readonly onMobile: () => void;
}): ReactElement {
  const { sync, spaces, mobile, syncView, now } = useFlint();
  const [busy, setBusy] = useState(false);
  return (
    <Sheet label="Sync" onClose={props.onClose}>
      <View style={styles.state}>
        <Icon name="cloudWait" size={24} />
        <View style={styles.grow}>
          <Text style={styles.sheetTitle}>{WAITS}</Text>
          <Text style={styles.small}>
            {syncView.lastSync === null
              ? 'Not synced yet'
              : `Last synced ${ago(syncView.lastSync, now.getTime())}`}
          </Text>
        </View>
      </View>
      <Text style={styles.text}>
        You’re on mobile data, and Flint is set to sync only on Wi-Fi. What you change here goes up
        as soon as you’re back on it.
      </Text>
      <Button
        primary
        label={busy ? 'Syncing…' : 'Sync once now'}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void mobile
            .once(() => Promise.all([sync.request(), spaces.sync.requestAll()]))
            .finally(() => setBusy(false));
        }}
      />
      <Button label="Change what syncs on mobile data" onPress={props.onMobile} />
    </Sheet>
  );
}

/** The state, what syncs, unresolved conflicts, and what to do when something is wrong. */
export function SyncSheet(props: {
  readonly onMobile: () => void;
  readonly onClose: () => void;
  readonly onSettings: () => void;
  readonly onOpen: (list: Pick<ListSummary, 'id' | 'mode'>) => void;
}): ReactElement {
  const { sync, syncView, now, workspace, mobileView } = useFlint();
  const lists = workspace.listInfos();
  const more = explanation(syncView);
  const conflicts = lists.filter(({ id }) => syncView.conflicts[id] !== undefined);
  const busy = markOf(syncView) === 'busy';
  if (markOf(syncView, mobileView.waits) === 'wait')
    return <WaitingSheet onClose={props.onClose} onMobile={props.onMobile} />;
  return (
    <Sheet label="Sync" onClose={props.onClose}>
      <View style={styles.state}>
        <Icon name={MARKS[markOf(syncView)]} size={24} color={color.textHeadingSoft} />
        <View style={styles.grow}>
          <Text style={styles.sheetTitle}>{stateLine(syncView, now.getTime())}</Text>
          {syncView.email !== null && (
            <Text style={styles.small}>
              {syncView.email} · {countsLine(syncView, lists)}
            </Text>
          )}
        </View>
      </View>
      {more !== null && <Text style={styles.text}>{more}</Text>}
      {conflicts.length > 0 && (
        <View>
          {conflicts.map(({ id, name, mode }) => {
            const count = syncView.conflicts[id] ?? 0;
            return (
              <SheetRow
                key={id}
                icon="cloudAlert"
                text={`${count} ${count === 1 ? 'conflict' : 'conflicts'} in ${shownName(name, now)}`}
                onPress={() => {
                  props.onClose();
                  props.onOpen({ id, mode });
                }}
              />
            );
          })}
        </View>
      )}
      {actionsFor(sync, syncView).map(({ label, run, primary, always = false }) => (
        <Button
          key={label}
          label={busy && !always ? 'Syncing…' : label}
          disabled={busy && !always}
          {...(primary && { primary })}
          onPress={run}
        />
      ))}
      <Button
        label="Sync settings"
        onPress={() => {
          props.onClose();
          props.onSettings();
        }}
      />
    </Sheet>
  );
}

/** Where your own lists sync through (D-197, D-223): the first question, before any sign-in. */
export function ConnectSheet(props: { readonly onClose: () => void }): ReactElement {
  const { sync } = useFlint();
  const place = (provider: SyncProvider, detail: string): ReactElement => (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        props.onClose();
        void sync.connect(provider);
      }}
      style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
    >
      <Icon name="cloud" size={20} color={color.textHeadingSoft} />
      <View style={styles.grow}>
        <Text style={styles.choiceTitle}>{DRIVE_NAMES[provider]}</Text>
        <Text style={styles.small}>{detail}</Text>
      </View>
      <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
    </Pressable>
  );
  return (
    <Sheet label="Where to sync" onClose={props.onClose}>
      <View>
        <Text style={styles.sheetTitle}>Sync your lists through</Text>
        <Text style={styles.small}>Use the one Flint on your PC syncs with.</Text>
      </View>
      {place('google', 'Flint sees only the files it made itself.')}
      {place('microsoft', 'Flint opens only a folder of its own. Signing in opens your browser.')}
      <Text style={styles.hint}>You can switch later in Settings.</Text>
    </Sheet>
  );
}

/** Switching to the other place (D-197): what happens, before it does. */
export function SwitchSheet(props: { readonly onClose: () => void }): ReactElement {
  const { sync, syncView, mobileView } = useFlint();
  const { provider, leftOther, synced, devices } = syncView;
  const to = otherPlace(provider);
  const [here, there] = [DRIVE_NAMES[provider], DRIVE_NAMES[to]];
  const others = devices.filter(({ device }) => device !== sync.device).map(({ device }) => device);
  const fact = (icon: IconName, text: string): ReactElement => (
    <View style={styles.fact}>
      <Icon name={icon} size={18} color={color.textIcon} />
      <Text style={[styles.text, styles.grow]}>{text}</Text>
    </View>
  );
  const count = `${synced.length} ${synced.length === 1 ? 'list or note' : 'lists and notes'}`;
  return (
    <Sheet label={`Switch to ${there}`} onClose={props.onClose}>
      <Text style={styles.sheetTitle}>Switch your lists to {there}?</Text>
      {leftOther && (
        <Text style={styles.text}>
          {there} still has your lists from when you left it. Your lists as they are now replace
          them; the old ones go to {there}’s trash.
        </Text>
      )}
      {fact('folder', `Flint copies your ${count} to ${there} and checks that they arrived.`)}
      {fact(
        'check',
        `Then this phone syncs there. What’s in ${here} stays, but is no longer updated.`,
      )}
      {mobileView.filesWait &&
        fact(
          'wifi',
          'Your pictures and files are copied too. On mobile data that can use a lot: better on Wi-Fi.',
        )}
      {others.length > 0 &&
        fact(
          'phone',
          `${others.join(', ')} ${others.length === 1 ? 'pauses, and offers' : 'pause, and offer'} to switch too.`,
        )}
      <Button
        primary
        label={
          mobileView.filesWait
            ? 'Switch on mobile data'
            : leftOther
              ? 'Switch and replace'
              : `Switch to ${there}`
        }
        onPress={() => {
          props.onClose();
          void sync.switchTo(to, mobileView.filesWait);
        }}
      />
      <Button label="Cancel" onPress={props.onClose} />
    </Sheet>
  );
}

/** What should sync? (D-161): asked right after connecting, and from Settings. */
export function WhatSyncsSheet(props: {
  readonly onClose: () => void;
  readonly onChoose: () => void;
}): ReactElement {
  const { sync, syncView, workspace } = useFlint();
  const { mode, email, folderPath, remoteOnly, synced } = syncView;
  const everything = (): void => {
    const start = (): void => {
      props.onClose();
      void sync.setMode('everything');
    };
    if (mode === 'everything') props.onClose();
    else if (mode === null) start();
    else {
      const here = workspace.syncEntries().filter(({ listId }) => !synced.includes(listId)).length;
      const things = (count: number): string =>
        `${count} ${count === 1 ? 'list or note' : 'lists and notes'}`;
      Alert.alert(
        'Sync everything on this phone?',
        `${things(here)} on this phone ${here === 1 ? 'starts' : 'start'} syncing, and ${things(remoteOnly.length)} from Drive ${remoteOnly.length === 1 ? 'comes' : 'come'} to this phone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sync everything', onPress: start },
        ],
      );
    }
  };
  const choice = (title: string, detail: string, on: boolean, run: () => void): ReactElement => (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      onPress={run}
      style={({ pressed }) => [styles.choice, on && styles.choiceOn, pressed && styles.pressed]}
    >
      <View style={styles.grow}>
        <Text style={styles.choiceTitle}>{title}</Text>
        <Text style={styles.small}>{detail}</Text>
      </View>
      {on && <Icon name="check" size={18} color={color.textHighlight} weight={2.4} />}
    </Pressable>
  );
  return (
    <Sheet label="What should sync?" onClose={props.onClose}>
      <View>
        <Text style={styles.sheetTitle}>What should sync?</Text>
        <Text style={styles.small}>
          {email} · {folderPath}
        </Text>
      </View>
      {choice(
        'Only what I choose',
        'Nothing syncs until you turn it on for a list, a note or a group.',
        mode === 'chosen',
        props.onChoose,
      )}
      {choice(
        'Everything',
        'All lists, notes and groups, and new ones too.',
        mode === 'everything',
        everything,
      )}
      <Text style={styles.hint}>You can change this any time in Settings.</Text>
    </Sheet>
  );
}

/** Stopping one list, note or group (D-161 Q6). */
export function StopSyncSheet(props: {
  readonly id: string;
  readonly name: string;
  /** For a group: how many lists it has. */
  readonly lists?: number;
  readonly onClose: () => void;
}): ReactElement {
  const { sync } = useFlint();
  const { id, name, lists } = props;
  const stop = (everywhere: boolean) => (): void => {
    props.onClose();
    void sync.stopItem(id, everywhere);
  };
  const what = lists === undefined ? 'It' : `It and its ${lists} ${lists === 1 ? 'list' : 'lists'}`;
  return (
    <Sheet label="Stop syncing" onClose={props.onClose}>
      <Text style={styles.sheetTitle}>Stop syncing “{name}”?</Text>
      <Text style={styles.text}>
        {what} {lists === undefined ? 'stays' : 'stay'} on this phone. Your other devices keep
        syncing {lists === undefined ? 'it' : 'them'}, unless you stop it everywhere: then it leaves
        Drive, and each device keeps its own copy.
      </Text>
      <Button primary label="Stop on this phone" onPress={stop(false)} />
      <Button label="Stop everywhere" onPress={stop(true)} />
    </Sheet>
  );
}

interface Choice {
  readonly id: string;
  readonly name: string;
  readonly kind: 'tasks' | 'note' | 'group' | 'drive';
  readonly group: string | null;
}

/** Choose what syncs: what is on this phone, and what your other devices sync that isn't. */
export function ChooseSync(props: { readonly onBack: () => void }): ReactElement {
  const { sync, syncView, workspace, now } = useFlint();
  const [ids, setIds] = useState<ReadonlySet<string>>(() =>
    // From Everything, what syncs now is what is chosen.
    syncView.mode === 'everything'
      ? new Set([...syncView.synced, ...syncView.syncedGroups])
      : new Set(syncView.chosen),
  );
  const here = useMemo<Choice[]>(() => {
    const infos = new Map(workspace.listInfos().map((list) => [list.id, list]));
    const entries = workspace.syncEntries().filter(({ skip }) => !skip);
    const row = ({ listId, name, group }: (typeof entries)[number]): Choice => ({
      id: listId,
      name,
      kind: infos.get(listId)?.mode ?? 'note',
      group,
    });
    const inbox = entries.filter(({ listId }) => listId === 'inbox').map(row);
    const loose = entries.filter(({ listId, group }) => listId !== 'inbox' && !group).map(row);
    const grouped = workspace
      .syncGroups()
      .flatMap(({ id, name }): Choice[] => [
        { id, name, kind: 'group', group: null },
        ...entries.filter(({ group }) => group === id).map(row),
      ]);
    return [...inbox, ...grouped, ...loose];
  }, [workspace]);
  const away = useMemo<Choice[]>(() => {
    const local = new Set(workspace.syncGroups().map(({ id }) => id));
    const { remoteOnly, remoteGroups } = syncView;
    const row = ({ listId, name, group }: (typeof remoteOnly)[number]): Choice => ({
      id: listId,
      name,
      kind: 'drive',
      group,
    });
    return [
      ...remoteGroups.flatMap(({ id, name }): Choice[] => {
        const lists = remoteOnly.filter(({ group }) => group === id).map(row);
        if (lists.length === 0) return [];
        return local.has(id) ? lists : [{ id, name, kind: 'group', group: null }, ...lists];
      }),
      ...remoteOnly.filter(({ group }) => group === null).map(row),
    ];
  }, [syncView, workspace]);

  const toggle = (id: string): void => {
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    setIds(next);
  };
  const rows = (choices: readonly Choice[]): ReactElement => (
    <View style={styles.card}>
      {choices.map(({ id, name, kind, group }, index) => {
        // A ticked group syncs all its lists.
        const implied = group !== null && ids.has(group);
        const on = implied || ids.has(id);
        return (
          <Pressable
            key={id}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on, disabled: implied }}
            accessibilityLabel={shownName(name, now)}
            disabled={implied}
            onPress={() => toggle(id)}
            style={({ pressed }) => [
              styles.row,
              index > 0 && styles.divider,
              group !== null && styles.indented,
              (pressed || implied) && styles.pressed,
            ]}
          >
            <Icon
              name={
                kind === 'group'
                  ? 'folder'
                  : kind === 'tasks'
                    ? 'lists'
                    : kind === 'drive'
                      ? 'cloud'
                      : 'note'
              }
              size={18}
              color={color.textHeadingSoft}
            />
            <Text numberOfLines={1} style={styles.rowText}>
              {shownName(name, now)}
            </Text>
            <View style={[styles.box, on && styles.boxOn]}>
              {on && <Icon name="check" size={14} color={color.strongFg} weight={3} />}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
  const count = [...here, ...away].filter(
    ({ id, kind, group }) =>
      kind !== 'group' && (ids.has(id) || (group !== null && ids.has(group))),
  ).length;

  return (
    <View style={styles.grow}>
      <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
        </View>
        <Text accessibilityRole="header" style={styles.title}>
          Choose what syncs
        </Text>
        <View style={styles.label}>
          <Label>On this phone</Label>
        </View>
        {rows(here)}
        {away.length > 0 && (
          <Animated.View
            entering={FadeIn.duration(duration.state)}
            layout={LinearTransition.duration(duration.state)}
          >
            <View style={styles.label}>
              <Label>In Drive, not on this phone</Label>
            </View>
            {rows(away)}
          </Animated.View>
        )}
        {away.length === 0 && syncView.lastSync === null && (
          <Text style={styles.hint}>
            {syncView.phase === 'syncing'
              ? 'Looking for what your other devices sync…'
              : 'What your other devices sync shows here after the first sync.'}
          </Text>
        )}
      </ScrollView>
      <View style={styles.foot}>
        <Button
          primary
          label={
            count === 0
              ? 'Sync nothing yet'
              : `Sync ${count} ${count === 1 ? 'list or note' : 'lists and notes'}`
          }
          onPress={() => {
            props.onBack();
            void sync.setMode('chosen', [...ids]);
          }}
        />
      </View>
    </View>
  );
}

/** Settings' Sync card. */
export function SyncCard(props: {
  readonly onConnect: () => void;
  readonly onSwitch: () => void;
  readonly onWhat: () => void;
  readonly onChoose: () => void;
}): ReactElement {
  const { sync, syncView, now, mobile, mobileView } = useFlint();
  const lists = useLists();
  const { email, phase, mode, folderPath, connectError, devices, provider, switchError } = syncView;
  const drive = DRIVE_NAMES[provider];
  const waiting = phase === 'signing-in';
  if (email === null)
    return (
      <View style={[styles.card, styles.connect]}>
        <Text style={styles.choiceTitle}>Sync your lists</Text>
        <Text style={styles.small}>
          Keep chosen lists and notes in step across your devices, through your own Google Drive or
          OneDrive. There is no Flint server.
        </Text>
        {connectError !== null && <Text style={styles.problem}>{connectError}</Text>}
        <Button
          primary
          label={waiting ? stateLine(syncView, now.getTime()) : 'Set up sync'}
          disabled={waiting}
          onPress={props.onConnect}
        />
      </View>
    );
  const others = devices.filter(({ device }) => device !== sync.device);
  const busy = markOf(syncView) === 'busy';
  // Something is said about it, and mostly there is something to do.
  const attention =
    phase === 'moving' ||
    (phase !== 'setup' && (markOf(syncView) === 'alert' || switchError !== null));
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <View style={styles.letter}>
          <Text style={styles.letterText}>{email.charAt(0).toUpperCase()}</Text>
        </View>
        <View style={styles.grow}>
          <Text numberOfLines={1} style={styles.body}>
            {email}
          </Text>
          <Text style={styles.small}>{folderPath}</Text>
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={mode === null || busy || phase === 'moved'}
        onPress={props.onSwitch}
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.body, styles.grow]}>Where</Text>
        <Text style={styles.value}>{drive}</Text>
        <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={props.onWhat}
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.body, styles.grow]}>What syncs</Text>
        <Text style={styles.value}>
          {mode === 'everything'
            ? 'Everything'
            : mode === 'chosen'
              ? 'Only what I choose'
              : 'Choose'}
        </Text>
        <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
      </Pressable>
      {mode === 'chosen' && (
        <Pressable
          accessibilityRole="button"
          onPress={props.onChoose}
          style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
        >
          <View style={styles.grow}>
            <Text style={styles.body}>Chosen items</Text>
            <Text style={styles.small}>{countsLine(syncView, lists)}</Text>
          </View>
          <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
        </Pressable>
      )}
      {mode !== null && (
        <View style={[styles.row, styles.divider]}>
          <View style={styles.grow}>
            <Text style={styles.body}>
              {markOf(syncView, mobileView.waits) === 'wait'
                ? WAITS
                : stateLine(syncView, now.getTime())}
            </Text>
            <Text style={styles.small}>
              {attention ? (explanation(syncView) ?? '') : countsLine(syncView, lists)}
            </Text>
          </View>
          {!attention && (
            <Button
              size="small"
              label={busy ? 'Syncing…' : mobileView.waits ? 'Sync once now' : 'Sync now'}
              disabled={busy}
              onPress={() => void mobile.once(() => sync.request())}
            />
          )}
        </View>
      )}
      {attention && (
        <View style={styles.actions}>
          {actionsFor(sync, syncView).map(({ label, run, primary }) => (
            <Button key={label} label={label} {...(primary && { primary })} onPress={run} />
          ))}
        </View>
      )}
      {others.length > 0 && (
        <View style={[styles.row, styles.divider]}>
          <View style={styles.grow}>
            <Text style={styles.body}>Other devices</Text>
            {others.map(({ device, name, version, seen }) => (
              <Text key={device} style={styles.small}>
                {device} · {`${name} ${version}`.trim()}
                {seen > 0
                  ? ` · ${new Date(seen).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
                  : ''}
              </Text>
            ))}
          </View>
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        onPress={() =>
          Alert.alert(
            `Disconnect from ${drive}?`,
            `On this phone only: your lists stay here and in ${drive}, and your other devices keep syncing.`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Disconnect', style: 'destructive', onPress: () => void sync.disconnect() },
            ],
          )
        }
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={styles.quiet}>Disconnect</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  pressed: { opacity: 0.6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lineText: { flexShrink: 1, fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  state: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 4 },
  modes: { gap: 2, marginHorizontal: -6 },
  mode: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: radius.bar,
  },
  modeOn: { backgroundColor: color.groundTile },
  modeWhat: { lineHeight: 18 },
  sheetTitle: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
  small: {
    marginTop: 2,
    fontFamily: font.regular,
    fontSize: size.meta,
    lineHeight: 16,
    color: color.textMuted,
  },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 2 },
  hint: {
    marginHorizontal: 4,
    marginTop: 10,
    fontFamily: font.regular,
    fontSize: 13,
    lineHeight: 19,
    color: color.textMuted,
  },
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
  choiceOn: { borderColor: color.accent },
  choiceTitle: { fontFamily: font.semibold, fontSize: 15.5, color: color.textPrimary },
  page: { paddingHorizontal: 16, paddingBottom: 24 },
  header: { marginLeft: -12, paddingTop: 10 },
  title: {
    marginHorizontal: 4,
    marginTop: 4,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  label: { marginTop: 20, marginBottom: 8, marginHorizontal: 4 },
  card: {
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
    overflow: 'hidden',
  },
  connect: { gap: 10, padding: 16 },
  problem: { fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, color: color.textPrimary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  indented: { paddingLeft: 40 },
  divider: { borderTopWidth: 1, borderTopColor: color.edgeDivider },
  rowText: { flex: 1, fontFamily: font.regular, fontSize: 16, color: color.textBody },
  body: { fontFamily: font.regular, fontSize: 15.5, color: color.textBody },
  quiet: { fontFamily: font.regular, fontSize: 15.5, color: color.textSecondary },
  // 8 px before the chevron (mockup 14), in a row with 12 px between its parts.
  value: { marginRight: -4, fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  actions: { gap: 10, paddingHorizontal: 16, paddingBottom: 14 },
  box: {
    width: 24,
    height: 24,
    borderRadius: radius.check,
    borderWidth: 1.5,
    borderColor: color.checkboxBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: color.accent, borderColor: color.accent },
  letter: {
    width: 36,
    height: 36,
    borderRadius: radius.button,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
  },
  letterText: { fontFamily: font.semibold, fontSize: 16, color: color.strongFg },
  foot: { paddingHorizontal: 16, paddingVertical: 12 },
});
