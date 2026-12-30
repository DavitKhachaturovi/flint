import { memo, useId, useMemo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { flintSystem } from '../../modules/flint-system';
import { color, duration, font, radius, shadow } from '../theme';
import { noteBlocks, type Block, type Span } from '../workspace/note-blocks';
import { Icon } from './icons';
import { useLateFile } from './look-again';
import { Mark } from './parts';
import { useHere } from './space-folder';

/** What fits on a card, and a little more. */
const BLOCKS = 9;

/** The picture a note starts with; its place stays free while its file is still to come. */
function Top(props: { readonly link: string }): ReactElement {
  const link = useHere(props.link);
  const { missing, found, lost } = useLateFile(link);
  if (missing) return <View style={styles.picture} />;
  return (
    <Animated.Image
      source={{ uri: `${flintSystem.root}/${link}` }}
      {...(found > 0 && { entering: FadeIn.duration(duration.state) })}
      resizeMethod="resize"
      resizeMode="cover"
      onError={lost}
      style={styles.picture}
    />
  );
}

/**
 * MOB-18, mockup 21: a note as a sheet of paper with the start of its text, small, and under it its
 * name and day. A picture it starts with fills the top.
 */
export const NoteCard = memo(function NoteCard(props: {
  readonly name: string;
  readonly day: string;
  /** Said when it doesn't sync while the rest does. */
  readonly where: string | null;
  readonly conflict: boolean;
  readonly text: string;
  /** NOTE-11: only a padlock on its sheet. */
  readonly locked: boolean;
  /** Marked or not, while editing (MOB-19); a card has no handle, as cards go by month. */
  readonly selected?: boolean | undefined;
  readonly onPress: () => void;
  readonly onHold: () => void;
}): ReactElement {
  const { name, day, where, text, selected } = props;
  const editing = selected !== undefined;
  const blocks = useMemo(() => noteBlocks(text).slice(0, BLOCKS), [text]);
  const fade = useId();
  const [first] = blocks;
  const top = first?.kind === 'file' && first.type === 'image' ? first : null;
  return (
    <Pressable
      accessibilityRole={editing ? 'checkbox' : 'button'}
      accessibilityLabel={`${name}, ${props.locked ? 'locked, ' : ''}${day}`}
      {...(editing
        ? { accessibilityState: { checked: selected } }
        : {
            accessibilityActions: [{ name: 'longpress', label: 'More' }],
            onAccessibilityAction: props.onHold,
            onLongPress: props.onHold,
          })}
      onPress={props.onPress}
      style={({ pressed }) => [styles.note, pressed && styles.pressed]}
    >
      <View style={styles.paper}>
        <View style={styles.sheet}>
          {top && <Top link={top.link} />}
          {/* Under the mark while editing, unless a picture is there. */}
          <Animated.View
            layout={LinearTransition.duration(duration.base)}
            style={[styles.text, editing && !top && styles.textUnder]}
          >
            {blocks.length === 0 && !props.locked && (
              <Text style={styles.nothing}>Nothing written yet</Text>
            )}
            {(top ? blocks.slice(1) : blocks).map((block, index) => (
              <Small key={index} block={block} />
            ))}
          </Animated.View>
          {props.locked && (
            <Animated.View entering={FadeIn.duration(duration.state)} style={styles.locked}>
              <Icon name="lock" size={28} color={color.textMuted} weight={1.7} />
            </Animated.View>
          )}
          <Svg style={styles.fade} width="100%" height={FADE} pointerEvents="none">
            <Defs>
              <LinearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color.groundCard} stopOpacity="0" />
                <Stop offset="1" stopColor={color.groundCard} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height={FADE} fill={`url(#${fade})`} />
          </Svg>
        </View>
        {editing && (
          <View style={[styles.mark, selected && styles.markOn]}>
            <Mark on={selected} />
          </View>
        )}
      </View>
      <View style={styles.nameLine}>
        <Text numberOfLines={1} style={styles.name}>
          {name}
        </Text>
        {props.conflict && <Icon name="cloudAlert" size={16} color={color.textHighlight} />}
      </View>
      <Text numberOfLines={1} style={styles.day}>
        {where === null ? day : `${day} · ${where}`}
      </Text>
    </Pressable>
  );
});

const read = (spans: readonly Span[]): string => spans.map(({ text }) => text).join('');

function Small(props: { readonly block: Block }): ReactElement {
  const { block } = props;
  switch (block.kind) {
    case 'heading':
      return (
        <Text numberOfLines={2} style={styles.heading}>
          {read(block.spans)}
        </Text>
      );
    case 'text':
      return <Text style={styles.body}>{read(block.spans)}</Text>;
    case 'code':
      return (
        <Text numberOfLines={5} style={styles.code}>
          {block.text}
        </Text>
      );
    case 'item': {
      const { mark } = block;
      const done = typeof mark === 'object' && mark.done;
      return (
        <View style={[styles.item, { paddingLeft: block.depth * 12 }]}>
          {typeof mark === 'string' ? (
            <Text style={styles.body}>{mark}</Text>
          ) : (
            <View style={[styles.box, done && styles.boxOn]}>
              {done && <Icon name="check" size={9} color={color.strongFg} weight={3.6} />}
            </View>
          )}
          <Text numberOfLines={2} style={[styles.body, styles.itemText, done && styles.done]}>
            {read(block.spans)}
          </Text>
        </View>
      );
    }
    case 'file':
      return (
        <View style={styles.item}>
          <Icon
            name={block.type === 'image' ? 'image' : 'file'}
            size={13}
            color={color.textMuted}
          />
          <Text numberOfLines={1} style={[styles.body, styles.itemText]}>
            {block.type === 'image' ? 'Picture' : block.name}
          </Text>
        </View>
      );
  }
}

const FADE = 44;
const styles = StyleSheet.create({
  locked: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  // On a ground of its own: a picture may be under it.
  mark: {
    position: 'absolute',
    left: 10,
    top: 10,
    borderRadius: 12,
    backgroundColor: color.groundFloat,
  },
  textUnder: { paddingTop: 42 },
  markOn: { backgroundColor: color.strongBg },
  note: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.6 },
  paper: {
    height: 196,
    borderRadius: radius.card,
    backgroundColor: color.groundCard,
    boxShadow: shadow.card,
  },
  // The shadow is the paper's; what is on it ends at its corners.
  sheet: { flex: 1, overflow: 'hidden', borderRadius: radius.card },
  picture: { height: 104, backgroundColor: color.groundTile },
  text: { gap: 5, paddingHorizontal: 14, paddingTop: 13 },
  nothing: { fontFamily: font.regular, fontSize: 12.5, color: color.textFaint },
  heading: {
    fontFamily: font.semibold,
    fontSize: 13,
    lineHeight: 18.5,
    color: color.textPrimary,
  },
  body: { fontFamily: font.regular, fontSize: 12.5, lineHeight: 18.5, color: color.textSecondary },
  code: {
    padding: 7,
    borderRadius: 8,
    fontFamily: font.mono,
    fontSize: 11,
    lineHeight: 15.5,
    color: color.textIcon,
    backgroundColor: color.groundWell,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  itemText: { flex: 1 },
  box: {
    width: 14,
    height: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
    borderWidth: 1.3,
    borderColor: color.checkboxBorder,
  },
  boxOn: { borderColor: color.accent, backgroundColor: color.accent },
  done: { color: color.textFaint, textDecorationLine: 'line-through' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 9,
    marginHorizontal: 4,
  },
  name: { flexShrink: 1, fontFamily: font.medium, fontSize: 14.5, color: color.textPrimary },
  day: {
    marginTop: 2,
    marginHorizontal: 4,
    fontFamily: font.mono,
    fontSize: 12,
    color: color.textMuted,
  },
});
