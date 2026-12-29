import { useEffect, useMemo, useState, type ReactElement } from 'react';
import {
  Alert,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { SLOW_SYNC_MS, settledPhase, shownPhase } from '@flint/core/sync';
import { flintSystem } from '../../modules/flint-system';
import { useFlint } from '../flint';
import type { SyncService, SyncView } from '../sync/service';
import { countsLine, explanation, markOf, stateLine, type SyncMark } from '../sync/words';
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
};
const TRASH_URL = 'https://drive.google.com/drive/trash';
const STORAGE_URL = 'https://one.google.com/storage';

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

/** The cloud in a header: how sync is, for a glance. */
export function SyncButton(props: { readonly onPress: () => void }): ReactElement {
  const { syncView, now } = useFlint();
  const shown = { ...syncView, phase: useSteadyPhase(syncView.phase) };
  const mark = markOf(shown);
  return (
    <Animated.View key={mark} entering={FadeIn.duration(duration.base)}>
      <IconButton
        icon={MARKS[mark]}
        label={mark === 'none' ? 'Sync' : `Sync: ${stateLine(shown, now.getTime())}`}
        {...(mark === 'alert' && { tint: color.textHighlight })}
        onPress={props.onPress}
      />
    </Animated.View>
  );
}

/** Today's header line: "Synced 2 min ago" (mockup 14); nothing while Drive isn't connected. */
export function SyncLine(props: { readonly onPress: () => void }): ReactElement | null {
  const { syncView, now } = useFlint();
  const shown = { ...syncView, phase: useSteadyPhase(syncView.phase) };
  if (syncView.phase === 'disconnected') return null;
  const mark = markOf(shown);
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
          {stateLine(shown, now.getTime(), true)}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

/** Every list and note as Settings and the sheet count them. */
function useLists(): readonly { readonly id: string; readonly mode: 'tasks' | 'note' }[] {
  return useFlint().workspace.listInfos();
}

/** What can be done about the state it is in. */
function actionsFor(
  sync: SyncService,
  { phase, problem }: SyncView,
): { readonly label: string; readonly run: () => void; readonly primary?: boolean }[] {
  const page = (url: string) => (): void => void Linking.openURL(url).catch(() => undefined);
  if (phase === 'setup' || phase === 'disconnected' || phase === 'signing-in') return [];
  switch (problem?.kind) {
    case 'auth':
      return [{ label: 'Sign in again', run: () => void sync.connect(), primary: true }];
    case 'folder-gone':
      return [
        { label: 'Restore it in Drive', run: page(TRASH_URL), primary: true },
        {
          label: 'Start a new folder',
          run: () =>
            Alert.alert(
              'Start a new folder in Drive?',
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
        { label: 'Free up space', run: page(STORAGE_URL), primary: true },
        { label: 'Try again', run: () => void sync.request() },
      ];
    default:
      return [
        { label: phase === 'synced' ? 'Sync now' : 'Try again', run: () => void sync.request() },
      ];
  }
}

/** The state, what syncs, unresolved conflicts, and what to do when something is wrong. */
export function SyncSheet(props: {
  readonly onClose: () => void;
  readonly onSettings: () => void;
  readonly onOpen: (list: Pick<ListSummary, 'id' | 'mode'>) => void;
}): ReactElement {
  const { sync, syncView, now, workspace } = useFlint();
  const lists = workspace.listInfos();
  const more = explanation(syncView);
  const conflicts = lists.filter(({ id }) => syncView.conflicts[id] !== undefined);
  const busy = syncView.phase === 'syncing' || syncView.phase === 'signing-in';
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
      {actionsFor(sync, syncView).map(({ label, run, primary }) => (
        <Button
          key={label}
          label={busy ? 'Syncing…' : label}
          disabled={busy}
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
/**
 * While the phone sleeps, Android holds the background sync back, unless the user lets Flint work
 * then (MOB-13): said while it isn't so, with the way to Flint's page in Android's settings.
 */
function AsleepRow(): ReactElement | null {
  const [allowed, setAllowed] = useState(() => flintSystem.worksAsleep());
  useEffect(() => {
    const state = AppState.addEventListener('change', () => setAllowed(flintSystem.worksAsleep()));
    return () => state.remove();
  }, []);
  if (allowed) return null;
  return (
    <Animated.View
      entering={FadeIn.duration(duration.state)}
      exiting={FadeOut.duration(duration.fast)}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => void Linking.openSettings()}
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <View style={styles.grow}>
          <Text style={styles.body}>While the phone sleeps</Text>
          <Text style={styles.small}>
            Android holds sync back, so a new reminder from your PC can come late. To allow it, open
            Battery and choose Unrestricted.
          </Text>
        </View>
        <Icon name="chevron" size={12} color={color.textSecondary} weight={2.4} />
      </Pressable>
    </Animated.View>
  );
}

export function SyncCard(props: {
  readonly onWhat: () => void;
  readonly onChoose: () => void;
}): ReactElement {
  const { sync, syncView, now } = useFlint();
  const lists = useLists();
  const { email, phase, mode, folderPath, connectError, devices } = syncView;
  const waiting = phase === 'signing-in';
  if (email === null)
    return (
      <View style={[styles.card, styles.connect]}>
        <Text style={styles.choiceTitle}>Sync with Google Drive</Text>
        <Text style={styles.small}>
          Keep chosen lists and notes in step across your devices, through your own Drive. There is
          no Flint server.
        </Text>
        {connectError !== null && <Text style={styles.problem}>{connectError}</Text>}
        <Button
          primary
          label={waiting ? 'Waiting for Google…' : 'Connect Google Drive'}
          disabled={waiting}
          onPress={() => void sync.connect()}
        />
      </View>
    );
  const others = devices.filter(({ device }) => device !== sync.device);
  const busy = phase === 'syncing' || waiting;
  const attention = markOf(syncView) === 'alert' && phase !== 'setup';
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
          <Text style={styles.small}>Google Drive · {folderPath}</Text>
        </View>
      </View>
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
            <Text style={styles.body}>{stateLine(syncView, now.getTime())}</Text>
            <Text style={styles.small}>
              {attention ? (explanation(syncView) ?? '') : countsLine(syncView, lists)}
            </Text>
          </View>
          {!attention && (
            <Button
              size="small"
              label={busy ? 'Syncing…' : 'Sync now'}
              disabled={busy}
              onPress={() => void sync.request()}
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
      {mode !== null && <AsleepRow />}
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
            'Disconnect from Google Drive?',
            'On this phone only: your lists stay here and in Drive, and your other devices keep syncing.',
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
  sheetTitle: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
  small: {
    marginTop: 2,
    fontFamily: font.regular,
    fontSize: size.meta,
    lineHeight: 16,
    color: color.textMuted,
  },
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
