import type { SpaceOffer } from '@flint/core/space-sync';
import { PERSONAL_SPACE } from '@flint/core/spaces';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { tick, useFlint } from '../flint';
import { driveOf, spaceLine, switcherLine, withPeople } from '../spaces/words';
import { DRIVE_NAMES } from '../sync/service';
import { join } from '../sync/words';
import { color, font, radius, size } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { Button } from '../ui/parts';
import { Come, Reveal, Rows } from '../ui/presence';
import { Sheet, SheetScroll } from '../ui/Sheet';
import { SpaceLetter } from '../ui/SpaceLetter';
import { megabytes } from '../ui/waiting';

/** The name of the space Lists and Notes show; null: your own. */
export function useSpaceName(): string | null {
  const { spaces, space } = useFlint();
  return spaces.view.find(({ id }) => id === space)?.name ?? null;
}

/** What deleting lists says: who else loses them (SPACE-04). They can be in one space only. */
export function useDeleteText(): (ids: readonly string[], one: boolean) => string {
  const { workspace, spaces, syncView } = useFlint();
  return (ids, one) => {
    const it = one ? 'It goes' : 'They go';
    const home = spaces.view.find(({ id }) => id === workspace.spaceOf(ids[0] ?? ''));
    if (home && home.people.length > 0)
      return `Also for ${join(home.people)}. ${it} to ${home.name}’s Trash for 30 days.`;
    if (!home && ids.some((id) => syncView.synced.includes(id)))
      return one
        ? 'On all your devices. It goes to Trash for 30 days.'
        : 'What is synced goes on all your devices. They go to Trash for 30 days.';
    return `${it} to Trash for 30 days.`;
  };
}

/** SPACE-07: where a list or note can go: your own lists, or another space. */
export function MoveToSpaceSheet(props: {
  readonly id: string;
  readonly name: string;
  /** To a space others are in, or out of one: asked first (`MoveQuestion`). */
  readonly onAsk: (to: string) => void;
  readonly onMove: (to: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { workspace, spaces, moves } = useFlint();
  const from = workspace.spaceOf(props.id);
  const targets = workspace.spaces().filter(({ id }) => id !== from);
  return (
    <Sheet label="Move to a space" onClose={props.onClose}>
      <Text numberOfLines={2} style={styles.title}>
        Move “{props.name}” to
      </Text>
      <SheetScroll style={styles.list}>
        {targets.map(({ id, name }) => {
          const problem = moves.problem(props.id, id);
          const { to, from: left } = moves.plan(props.id, id);
          const own = id === PERSONAL_SPACE;
          return (
            <SpaceRow
              key={id}
              name={own ? null : name}
              title={own ? 'Personal' : name}
              detail={
                problem ??
                (to.people.length > 0
                  ? `Shares it with ${join(to.people)}`
                  : own
                    ? 'Only you'
                    : withPeople(spaces.view.find((each) => each.id === id)?.people ?? []))
              }
              {...(problem === null && {
                onPress: () =>
                  to.people.length > 0 || left.people.length > 0 || workspace.isLocked(props.id)
                    ? props.onAsk(id)
                    : props.onMove(id),
              })}
            />
          );
        })}
      </SheetScroll>
    </Sheet>
  );
}

/** Before a move that others see: who gets it, or who keeps a copy (mockup 24, screen 7). */
export function MoveQuestion(props: {
  readonly id: string;
  readonly name: string;
  readonly to: string;
  readonly onMove: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { workspace, moves, syncView } = useFlint();
  const [plan] = useState(() => moves.plan(props.id, props.to));
  const [locked] = useState(() => workspace.isLocked(props.id));
  const [what, setWhat] = useState<Awaited<ReturnType<typeof workspace.moveContents>> | null>(null);
  useEffect(() => {
    workspace.moveContents(props.id).then(setWhat, () => undefined);
  }, [props.id, workspace]);
  const { to, from } = plan;
  const shares = to.people.length > 0;
  const its =
    what === null || what.mode === 'note'
      ? 'it'
      : what.tasks === 1
        ? 'its 1 task'
        : `its ${what.tasks} tasks`;
  const files =
    what === null || what.files === 0
      ? ''
      : `, and ${to.people.length === 1 ? 'gets' : 'get'} its ${
          what.files === 1 ? 'picture or file' : `${what.files} pictures and files`
        } (${megabytes(what.bytes)})`;
  const fact = (icon: IconName, text: string): ReactElement => (
    <View style={styles.fact}>
      <Icon name={icon} size={18} color={color.textIcon} />
      <Text style={styles.factText}>{text}</Text>
    </View>
  );
  return (
    <Sheet label="Move to a space" onClose={props.onClose}>
      <Text style={styles.title}>
        {shares
          ? `Share “${props.name}” with ${join(to.people)}?`
          : from.people.length > 0
            ? `Take “${props.name}” out of ${from.name}?`
            : `Move “${props.name}” to ${to.name}?`}
      </Text>
      <View style={styles.facts}>
        {fact('folder', `It moves from ${from.name} into ${to.name}.`)}
        {shares && fact('person', `${join(to.people)} can see, change and delete ${its}${files}.`)}
        {from.people.length > 0 &&
          fact(
            'cloudOff',
            from.people.length === 1
              ? `${join(from.people)} keeps their copy, which stops syncing.`
              : `${join(from.people)} keep their copies, which stop syncing.`,
          )}
        {from.name === 'Personal' &&
          syncView.synced.includes(props.id) &&
          fact('phone', `Your other devices get it through ${to.name} from now on.`)}
        {locked && fact('lockOpen', 'Its lock comes off: in a space it would hide nothing.')}
        {shares && fact('bell', 'Your pins and reminders in it stay yours.')}
      </View>
      <Button
        primary
        label={shares ? 'Move and share' : from.people.length > 0 ? 'Move out' : 'Move'}
        onPress={props.onMove}
      />
      <Button label="Cancel" onPress={props.onClose} />
    </Sheet>
  );
}

/** Under the title: who is in the space, and how its sync is (mockup 24, screen 1). */
export function SpaceLine(props: { readonly onPress: (id: string) => void }): ReactElement {
  const { spaces, space, now, mobileView } = useFlint();
  const shown = spaces.view.find(({ id }) => id === space);
  const wrong = shown?.status?.phase === 'attention' ? shown.status.problem : null;
  return (
    <Come on={shown !== undefined} style={styles.line}>
      {shown && (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={`Opens ${shown.name}`}
          hitSlop={{ top: 6, bottom: 10 }}
          onPress={() => props.onPress(shown.id)}
          style={({ pressed }) => [styles.linePart, pressed && styles.dim]}
        >
          {wrong !== null && <Icon name="cloudAlert" size={16} color={color.textHighlight} />}
          <Text style={[styles.lineText, wrong !== null && styles.wrong]}>
            {wrong !== null
              ? `${withPeople(shown.people)} · ${wrong}`
              : mobileView.waits
                ? `${withPeople(shown.people)} · waiting for Wi-Fi`
                : spaceLine(shown, now.getTime())}
          </Text>
        </Pressable>
      )}
    </Come>
  );
}

function SpaceRow(props: {
  readonly name: string | null;
  readonly title: string;
  readonly detail: string;
  readonly on?: boolean;
  readonly alert?: boolean;
  readonly onPress?: () => void;
  readonly children?: ReactElement;
}): ReactElement {
  const content = (
    <>
      <SpaceLetter name={props.name} size="row" />
      <View style={styles.grow}>
        <Text numberOfLines={1} style={styles.name}>
          {props.title}
        </Text>
        <Text numberOfLines={2} style={styles.detail}>
          {props.detail}
        </Text>
      </View>
      {props.alert && <Icon name="cloudAlert" size={18} color={color.textHighlight} />}
      {props.on && <Icon name="check" size={18} color={color.textHighlight} weight={2.4} />}
      {props.children}
    </>
  );
  if (!props.onPress) return <View style={styles.row}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.on ?? false }}
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, props.on && styles.rowOn, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

/** SPACE-11, mockup 24: your own lists and the spaces; those not here yet wait to be added. */
export function SpacesSheet(props: {
  readonly onClose: () => void;
  /** An account in Settings, or null for another one. */
  readonly onAccount: (key: string | null) => void;
  /** Join with a link that came some other way (SPACE-06). */
  readonly onJoin: () => void;
  readonly onNew: () => void;
}): ReactElement {
  const { spaces, space, showSpace, say, syncView, accounts } = useFlint();
  // Microsoft's spaces are off until they are turned on, as it then opens all its files (Q2).
  const off = accounts.list().find((account) => !account.spaces);
  const none = spaces.view.length === 0 && spaces.offers.length === 0;
  const [adding, setAdding] = useState<string | null>(null);
  const choose = (id: string) => (): void => {
    tick();
    showSpace(id);
    props.onClose();
  };
  const add = (offer: SpaceOffer): void => {
    if (adding !== null) return;
    setAdding(offer.space);
    spaces
      .add(offer)
      .then(
        () => {
          showSpace(offer.space);
          props.onClose();
        },
        () => say(`${offer.name} couldn’t be added. Try again.`),
      )
      .finally(() => setAdding(null));
  };
  return (
    <Sheet label="Spaces" onClose={props.onClose}>
      <Text style={styles.title}>Spaces</Text>
      <SheetScroll style={styles.list}>
        <SpaceRow
          name={null}
          title="Personal"
          detail={
            syncView.email === null
              ? 'Only you · only on this phone'
              : `Only you · ${DRIVE_NAMES[syncView.provider]}`
          }
          on={space === PERSONAL_SPACE}
          onPress={choose(PERSONAL_SPACE)}
        />
        <Rows items={spaces.view}>
          {({ item: each }) => (
            <SpaceRow
              name={each.name}
              title={each.name}
              detail={switcherLine(each)}
              on={each.id === space}
              alert={each.status?.phase === 'attention' || each.conflicts > 0}
              onPress={choose(each.id)}
            />
          )}
        </Rows>
        {spaces.offers.length > 0 && <Text style={styles.cap}>Not on this phone</Text>}
        <Rows items={spaces.offers.map((offer) => ({ id: offer.space, offer }))}>
          {({ item: { offer } }) => (
            <SpaceRow
              name={offer.name}
              title={offer.name}
              detail={`${offer.own ? withPeople([]) : 'Shared with you'} · ${driveOf(offer.account)}`}
            >
              <Button
                size="small"
                label={adding === offer.space ? 'Adding…' : 'Add'}
                hint={`Add ${offer.name} to this phone`}
                disabled={adding !== null}
                onPress={() => add(offer)}
              />
            </SpaceRow>
          )}
        </Rows>
        {none && (
          <Text style={styles.none}>
            {off
              ? `The spaces of ${off.address} are off on this phone.`
              : 'Spaces keep lists apart, or share them with others.'}
          </Text>
        )}
        {off && (
          <View style={styles.turnOn}>
            <Button
              label={`Turn on spaces in ${driveOf(off.key)}`}
              {...(none && { primary: true })}
              onPress={() => props.onAccount(off.key)}
            />
          </View>
        )}
        {none && (
          <View style={styles.turnOn}>
            <Button label="Add an account…" onPress={() => props.onAccount(null)} />
          </View>
        )}
        {(
          [
            ['plus', 'New space', props.onNew],
            ['link', 'Join with a link', props.onJoin],
          ] as const
        ).map(([icon, label, go]) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            onPress={go}
            style={({ pressed }) => [styles.act, pressed && styles.pressed]}
          >
            <View style={styles.actIcon}>
              <Icon name={icon} size={20} color={color.textSecondary} />
            </View>
            <Text style={styles.name}>{label}</Text>
          </Pressable>
        ))}
      </SheetScroll>
    </Sheet>
  );
}

/**
 * SPACE-08 (mockup 25, screen 12): the space shown ended, or you were taken out. Nothing was deleted,
 * and it stays as it is until this is answered.
 */
export function EndedNotice(props: {
  readonly onLeave: (id: string, keep: 'personal' | 'remove') => void;
  readonly onHost: (id: string) => void;
}): ReactElement {
  const { spaces, space: id, leaveSpace, showSpace, say } = useFlint();
  const [busy, setBusy] = useState(false);
  const space = spaces.view.find((each) => each.id === id);
  const ended = space?.ended ?? null;
  // Nothing goes and nobody is touched: done without a question.
  const keep = (): void => {
    if (busy || !space) return;
    setBusy(true);
    leaveSpace(id, 'space', false, space.owned)
      .then(
        (own) => {
          if (own !== null) showSpace(own);
          say(`${space.name} is a space of your own now, only on this phone`);
        },
        (error: unknown) =>
          say(error instanceof Error ? error.message : 'That didn’t work. Try again.'),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Reveal on={ended !== null}>
      {space && ended && (
        <View style={styles.ended}>
          <Text style={styles.title}>
            {ended.by === null
              ? `${space.name}’s files are gone from your ${space.account === null ? 'drive' : driveOf(space.account)}`
              : `${ended.by} stopped sharing ${space.name} with you`}
          </Text>
          <Text style={styles.endedText}>
            Your copy stays on this phone as it was, and no longer syncs. Nothing in it was deleted.
          </Text>
          <Button primary label="Keep it as my own space" disabled={busy} onPress={keep} />
          <Button
            label="Move its lists to Personal"
            onPress={() => props.onLeave(id, 'personal')}
          />
          <Button label="Share it again from my account" onPress={() => props.onHost(id)} />
          <Button label="Remove it from this phone" onPress={() => props.onLeave(id, 'remove')} />
        </View>
      )}
    </Reveal>
  );
}

const styles = StyleSheet.create({
  ended: {
    marginHorizontal: 16,
    marginBottom: 14,
    padding: 16,
    gap: 8,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundCard,
  },
  endedText: {
    marginBottom: 6,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 21,
    color: color.textSecondary,
  },
  line: { paddingHorizontal: 20, paddingBottom: 12 },
  linePart: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dim: { opacity: 0.6 },
  lineText: { fontFamily: font.regular, fontSize: 13, color: color.textSecondary },
  wrong: { color: color.textHighlight },
  facts: { gap: 6, paddingBottom: 4 },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 3 },
  factText: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 22,
    color: color.textSecondary,
  },
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  list: { maxHeight: 460, marginHorizontal: -6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 66,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.bar,
  },
  rowOn: { backgroundColor: color.groundTile },
  pressed: { backgroundColor: color.groundAction },
  grow: { flex: 1, minWidth: 0 },
  name: { fontFamily: font.medium, fontSize: size.body, color: color.textPrimary },
  detail: { marginTop: 3, fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  none: {
    marginTop: 6,
    marginHorizontal: 12,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 20,
    color: color.textSecondary,
  },
  turnOn: { marginTop: 12, marginHorizontal: 6 },
  act: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 54,
    paddingHorizontal: 12,
    borderRadius: radius.bar,
  },
  actIcon: { width: 44, alignItems: 'center' },
  cap: {
    marginTop: 16,
    marginBottom: 4,
    marginHorizontal: 12,
    fontFamily: font.regular,
    fontSize: size.label,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: color.textMuted,
  },
});
