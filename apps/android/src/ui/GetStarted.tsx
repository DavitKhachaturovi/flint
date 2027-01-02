import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { LinearTransition, useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { useQuickPlaces } from '../quick-places';
import { color, duration, font, radius, shadow } from '../theme';
import {
  GUIDE_POINTS,
  guideNow,
  isGuideOver,
  nextPoint,
  withPoint,
  type Guide,
  type GuidePoint,
} from '../workspace/guide';
import { Icon } from './icons';
import { Button, IconButton } from './parts';
import { Reveal } from './presence';

const TITLES: Readonly<Record<GuidePoint, string>> = {
  sync: 'Bring your lists from your PC',
  write: 'Write without opening Flint',
  typing: 'Set everything while typing',
  spaces: 'Keep home and work apart',
};

const Typed = (props: { readonly children: string }): ReactElement => (
  <Text style={styles.typed}>{props.children}</Text>
);

/** An arrow that turns down while what it belongs to is open. */
function Turning(props: { readonly open: boolean; readonly size: number }): ReactElement {
  const { open } = props;
  const turn = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(open ? '90deg' : '0deg', { duration: duration.base }) }],
  }));
  return (
    <Animated.View style={turn}>
      <Icon name="chevron" size={props.size} color={color.textFaint} weight={2.4} />
    </Animated.View>
  );
}

/**
 * MOB-12, D-233 (mockup 30): what nobody finds by themselves, as a card in Inbox on a new phone. Each
 * point has the button that does it; once there are tasks the card is one line over them.
 */
export function GetStarted(props: {
  readonly guide: Guide | null;
  readonly onGuide: (guide: Guide) => void;
  /** Grows each time Settings asks for it again: it opens. */
  readonly asked: number;
  /** Not while tasks are being marked. */
  readonly hidden: boolean;
  readonly synced: boolean;
  /** Inbox has tasks: the card makes room for them. */
  readonly tasks: boolean;
  readonly onSync: () => void;
  readonly onCapture: () => void;
  readonly onSpaces: () => void;
}): ReactElement {
  const { onGuide } = props;
  const places = useQuickPlaces();
  const guide = guideNow(props.guide, {
    synced: props.synced,
    placed: places.there.tile || places.there.bar,
  });
  // What was done elsewhere is kept, also if it is undone later.
  useEffect(() => {
    if (guide && guide !== props.guide) onGuide(guide);
  }, [guide, props.guide, onGuide]);
  const [folded, setFolded] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<GuidePoint | 'none' | null>(null);
  const { asked } = props;
  useEffect(() => {
    if (asked > 0) setFolded(false);
  }, [asked]);
  const small = folded ?? props.tasks;
  const done = guide?.done ?? [];
  // One more is done: on to the next that is left.
  useEffect(() => setChosen(null), [done.length]);
  const open = chosen ?? (guide && nextPoint(guide));
  const did = (point: GuidePoint, then: () => void): void => {
    if (guide) onGuide(withPoint(guide, point));
    setChosen(null);
    then();
  };
  const about: Readonly<Record<GuidePoint, { text: ReactNode; buttons: ReactNode }>> = {
    sync: {
      text: 'Flint syncs through your own Google Drive or OneDrive. You choose what goes there.',
      buttons: <Button primary label="Set up sync" onPress={props.onSync} />,
    },
    write: {
      text: 'From your home screen, or by swiping down from the top, even while the phone is locked.',
      buttons: (
        <>
          {!places.there.bar && (
            <Button primary label="Add the write bar" onPress={places.addBar} />
          )}
          {!places.there.tile && <Button label="Add the tile" onPress={places.addTile} />}
        </>
      ),
    },
    typing: {
      text: (
        <>
          <Typed>!h</Typed> makes it important, <Typed>@15:00</Typed> reminds you,{' '}
          <Typed>##Work</Typed> sends it to a list.
        </>
      ),
      buttons: <Button primary label="Try it" onPress={() => did('typing', props.onCapture)} />,
    },
    spaces: {
      text: 'Spaces have their own lists, only for you or shared with others. Tap the title in Lists to switch.',
      buttons: <Button primary label="Show me" onPress={() => did('spaces', props.onSpaces)} />,
    },
  };
  return (
    <Reveal on={!props.hidden && !isGuideOver(guide)}>
      <View style={styles.card}>
        <View style={styles.head}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Get started, ${done.length} of ${GUIDE_POINTS.length} done`}
            accessibilityState={{ expanded: !small }}
            onPress={() => setFolded(!small)}
            style={({ pressed }) => [styles.headPress, pressed && styles.pressed]}
          >
            <Text style={styles.title}>Get started</Text>
            <Text style={styles.count}>
              {done.length} of {GUIDE_POINTS.length}
            </Text>
            <Turning open={!small} size={13} />
          </Pressable>
          <IconButton
            icon="close"
            label="Close Get started"
            size={17}
            onPress={() => guide && onGuide({ ...guide, closed: true })}
          />
        </View>
        <Reveal on={!small}>
          <View style={styles.track}>
            <Animated.View
              layout={LinearTransition.duration(duration.state)}
              style={[styles.bar, { width: `${(done.length / GUIDE_POINTS.length) * 100}%` }]}
            />
          </View>
          {GUIDE_POINTS.map((point) => {
            const ticked = done.includes(point);
            return (
              <View key={point} style={styles.point}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${TITLES[point]}${ticked ? ', done' : ''}`}
                  accessibilityState={{ expanded: open === point }}
                  onPress={() => setChosen(open === point ? 'none' : point)}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <View style={[styles.round, ticked && styles.ticked]}>
                    {ticked && <Icon name="check" size={12} color={color.strongFg} weight={2.8} />}
                  </View>
                  <Text style={[styles.name, ticked && styles.past]}>{TITLES[point]}</Text>
                  <Turning open={open === point} size={12} />
                </Pressable>
                <Reveal on={open === point}>
                  <View style={styles.about}>
                    <Text style={styles.text}>{about[point].text}</Text>
                    <View style={styles.buttons}>{about[point].buttons}</View>
                  </View>
                </Reveal>
              </View>
            );
          })}
        </Reveal>
      </View>
    </Reveal>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 1,
    marginTop: 2,
    marginBottom: 16,
    borderRadius: radius.card,
    boxShadow: shadow.card,
    backgroundColor: color.groundCard,
    overflow: 'hidden',
  },
  head: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  headPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 54,
    paddingLeft: 18,
    paddingRight: 4,
  },
  pressed: { opacity: 0.6 },
  title: { flex: 1, fontFamily: font.semibold, fontSize: 16.5, color: color.textPrimary },
  count: { fontFamily: font.mono, fontSize: 12.5, color: color.textMuted },
  track: {
    height: 4,
    marginHorizontal: 18,
    marginBottom: 10,
    borderRadius: 2,
    backgroundColor: color.groundTile,
    overflow: 'hidden',
  },
  bar: { height: 4, borderRadius: 2, backgroundColor: color.strongBg },
  point: { borderTopWidth: 1, borderColor: color.edgeDivider },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 54,
    paddingHorizontal: 18,
  },
  round: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: color.checkboxBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ticked: { borderWidth: 0, backgroundColor: color.accent },
  name: { flex: 1, fontFamily: font.regular, fontSize: 15.5, color: color.textBody },
  past: { color: color.textMuted },
  about: { paddingLeft: 54, paddingRight: 18, paddingBottom: 16, gap: 12 },
  text: { fontFamily: font.regular, fontSize: 14, lineHeight: 21, color: color.textSecondary },
  typed: { fontFamily: font.mono, fontSize: 13, color: color.textPrimary },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
