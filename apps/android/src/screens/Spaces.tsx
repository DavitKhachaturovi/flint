import type { SpaceOffer } from '@flint/core/space-sync';
import { PERSONAL_SPACE } from '@flint/core/spaces';
import { useState, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { tick, useFlint } from '../flint';
import { driveOf, spaceLine, switcherLine, withPeople } from '../spaces/words';
import { DRIVE_NAMES } from '../sync/service';
import { join } from '../sync/words';
import { color, font, radius, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button } from '../ui/parts';
import { Come, Rows } from '../ui/presence';
import { Sheet } from '../ui/Sheet';
import { SpaceLetter } from '../ui/SpaceLetter';

/** Whether there is anything to switch between: without it the tabs keep their names. */
export function useSpaces(): {
  readonly any: boolean;
  /** The name of the space shown; null: your own. */
  readonly name: string | null;
} {
  const { spaces, space } = useFlint();
  return {
    any: spaces.view.length > 0 || spaces.offers.length > 0,
    name: spaces.view.find(({ id }) => id === space)?.name ?? null,
  };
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
export function SpacesSheet(props: { readonly onClose: () => void }): ReactElement {
  const { spaces, space, showSpace, say, syncView } = useFlint();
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
      <ScrollView style={styles.list}>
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
              alert={each.status?.phase === 'attention'}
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
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  line: { paddingHorizontal: 20, paddingBottom: 12 },
  linePart: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dim: { opacity: 0.6 },
  lineText: { fontFamily: font.regular, fontSize: 13, color: color.textSecondary },
  wrong: { color: color.textHighlight },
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
