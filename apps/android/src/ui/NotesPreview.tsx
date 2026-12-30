import { traceLineKinds } from '@flint/core/shorthand';
import { useContext, useEffect, useState, type ReactElement } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { flintSystem } from '../../modules/flint-system';
import { color, duration, font, radius } from '../theme';
import { noteParts, type Block, type Part, type Span } from '../workspace/note-blocks';
import { Icon } from './icons';
import { useLateFile } from './look-again';
import { Button } from './parts';
import { SpaceFolder, useHere } from './space-folder';
import { useWaiting } from './waiting';

/** A text as it reads (TASK-05): headings, lists, code, links and files; the editor has the rest. */
export function NotesPreview(props: {
  readonly text: string;
  /** Opens a picture in the viewer, another file in its app; without it nothing can be pressed. */
  readonly onOpenFile?: (link: string) => void;
  /** It stands in for the editor until that shows: every line where the editor has it. */
  readonly page?: boolean;
}): ReactElement {
  return (
    <View>
      {noteParts(props.text).map((part, index, all) => (
        <View
          key={index}
          style={
            props.page
              ? pageSpace(part, index === 0)
              : { marginTop: spaceBefore(all[index - 1]?.block, part.block) }
          }
        >
          <BlockView
            block={part.block}
            level={props.page ? part.level : 0}
            onOpenFile={props.onOpenFile}
          />
        </View>
      ))}
    </View>
  );
}

const LINE = 25.6;
/** Headings as the editor has them on the phone (NoteEditorDom); the others are as its text. */
const HEADINGS = [
  null,
  { fontSize: 23.2, lineHeight: 37.12 },
  { fontSize: 19, lineHeight: 30.4 },
  { fontSize: 16.8, lineHeight: 26.88 },
];

function pageSpace({ blank, level }: Part, first: boolean): ViewStyle {
  return {
    marginTop: blank * LINE,
    paddingTop: first && blank === 0 && (level === 1 || level === 2) ? 8 : 0,
    paddingBottom: level === 2 ? 4 : 0,
  };
}

/** The room above a block (mockup 14): parts of a text stand apart, a list stays together. */
function spaceBefore(before: Block | undefined, { kind }: Block): number {
  if (!before) return 0;
  if (kind === 'item') return before.kind === 'item' ? 0 : 6;
  if (kind === 'text' && (before.kind === 'text' || before.kind === 'heading')) return 6;
  return 14;
}

const LOCATION = /[\w@$./\\-]{1,200}\.\w{1,8}:\d+(?::\d+)?/;

/** Code, not wrapped; a stack trace as on the PC (UI-06): its error bright, `file:line` lighter. */
function Code(props: { readonly text: string }): ReactElement {
  const lines = props.text.split('\n');
  const kinds = traceLineKinds(lines);
  const trace = kinds.includes('frame');
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.code}>
      <Text style={[styles.codeText, trace && styles.codeFrame]}>
        {lines.map((line, index) => {
          const end = index < lines.length - 1 ? '\n' : '';
          if (trace && kinds[index] === 'exception')
            return (
              <Text key={index} style={styles.codeError}>
                {line + end}
              </Text>
            );
          const place = trace && kinds[index] === 'frame' ? LOCATION.exec(line) : null;
          if (!place) return line + end;
          return (
            <Text key={index}>
              {line.slice(0, place.index)}
              <Text style={styles.codePlace}>{place[0]}</Text>
              {line.slice(place.index + place[0].length) + end}
            </Text>
          );
        })}
      </Text>
    </ScrollView>
  );
}

/** Inline code this short is a tile of its own; longer, it wraps with the text. */
const TILE_AT_MOST = 28;

function Spans(props: { readonly spans: readonly Span[]; readonly active: boolean }): ReactElement {
  return (
    <>
      {props.spans.map(({ text, bold, code, href }, index) =>
        code && text.length <= TILE_AT_MOST ? (
          <View key={index} style={styles.tilePlace}>
            <View style={styles.tile}>
              <Text style={styles.tileText}>{text}</Text>
            </View>
          </View>
        ) : (
          <Text
            key={index}
            style={[bold && styles.bold, code && styles.inline, href !== undefined && styles.link]}
            {...(href !== undefined &&
              props.active &&
              /^(https?|mailto|tel):/i.test(href) && {
                accessibilityRole: 'link',
                onPress: () => void Linking.openURL(href).catch(() => undefined),
              })}
          >
            {text}
          </Text>
        ),
      )}
    </>
  );
}

function BlockView(props: {
  readonly block: Block;
  readonly level: number;
  readonly onOpenFile: ((link: string) => void) | undefined;
}): ReactElement {
  const { block, onOpenFile } = props;
  const active = onOpenFile !== undefined;
  switch (block.kind) {
    case 'heading':
      return (
        <Text style={[styles.heading, HEADINGS[props.level]]}>
          <Spans spans={block.spans} active={active} />
        </Text>
      );
    case 'text':
      return (
        <Text style={styles.text}>
          <Spans spans={block.spans} active={active} />
        </Text>
      );
    case 'code':
      return <Code text={block.text} />;
    case 'item': {
      const { mark } = block;
      return (
        <View style={[styles.item, { paddingLeft: block.depth * 18 }]}>
          {typeof mark === 'string' ? (
            mark === '•' ? (
              <View style={styles.bullet} />
            ) : (
              <Text style={styles.number}>{mark}</Text>
            )
          ) : (
            <View style={[styles.box, mark.done && styles.boxDone]}>
              {mark.done && <Icon name="check" size={11} color={color.strongFg} weight={3.2} />}
            </View>
          )}
          <Text
            style={[
              styles.text,
              styles.itemText,
              typeof mark !== 'string' && mark.done && styles.done,
            ]}
          >
            <Spans spans={block.spans} active={active} />
          </Text>
        </View>
      );
    }
    case 'file':
      return <FileView {...block} onOpen={onOpenFile} />;
  }
}

/** MOB-09: a picture, a video's first frame, another file as a chip. */
export function FileView(props: {
  readonly link: string;
  readonly name: string;
  readonly type: 'image' | 'video' | 'file' | 'away';
  readonly onOpen: ((link: string) => void) | undefined;
}): ReactElement {
  const { name, type, onOpen } = props;
  const link = useHere(props.link);
  const [source, setSource] = useState<string | null>(
    type === 'image' ? `${flintSystem.root}/${link}` : null,
  );
  const [ratio, setRatio] = useState(4 / 3);
  const { missing, waiting, found, lost } = useLateFile(link);
  const wifi = useWaiting(useContext(SpaceFolder), missing);
  useEffect(() => {
    if (type !== 'video') return;
    flintSystem.firstFrame(decodeURIComponent(link)).then(setSource, lost);
  }, [found, link, lost, type]);

  if (missing && type !== 'away' && wifi)
    return (
      <Animated.View entering={FadeIn.duration(duration.state)} style={styles.wifi}>
        <Icon name="wifi" size={18} color={color.textSecondary} />
        <View style={styles.wifiWords}>
          <Text style={styles.wifiTitle}>
            {wifi.share === null
              ? 'Waiting for Wi-Fi'
              : wifi.share === 0
                ? 'Loading…'
                : `Loading… ${Math.round(wifi.share * 100)}%`}
          </Text>
          <Text style={styles.wifiWhat}>
            {name} · {wifi.what}
          </Text>
        </View>
        {wifi.share === null ? (
          <Button
            size="small"
            label="Get now"
            hint={`Get ${name} on mobile data`}
            onPress={() => void wifi.get()}
          />
        ) : (
          <View
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(wifi.share * 100) }}
            style={styles.bar}
          >
            <View style={[styles.barDone, { width: `${Math.max(3, wifi.share * 100)}%` }]} />
          </View>
        )}
      </Animated.View>
    );
  // Perhaps only on its way (D-222): the empty card, its words after a while.
  if (missing && waiting && type !== 'away')
    return (
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={[styles.away, styles.blank]}
      >
        {name} · not found
      </Text>
    );
  if (type === 'away' || missing)
    return (
      <Animated.Text
        {...(missing && { entering: FadeIn.duration(duration.state) })}
        style={styles.away}
      >
        {name} · {type === 'away' ? 'only on a PC' : 'not found'}
      </Animated.Text>
    );
  if (source === null)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}`}
        disabled={!onOpen}
        onPress={() => onOpen?.(link)}
        style={({ pressed }) => [styles.file, pressed && styles.pressed]}
      >
        <Icon name="file" size={16} />
        <Text numberOfLines={1} style={styles.fileName}>
          {name}
        </Text>
      </Pressable>
    );
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`Open ${name}`}
      disabled={!onOpen}
      onPress={() => onOpen?.(link)}
      style={({ pressed }) => [styles.picture, { aspectRatio: ratio }, pressed && styles.pressed]}
    >
      <Animated.Image
        source={{ uri: source }}
        {...(found > 0 && { entering: FadeIn.duration(duration.state) })}
        // The original stays as it is; the phone draws a copy its own size.
        resizeMethod="resize"
        resizeMode="cover"
        onLoad={({ nativeEvent }) => {
          const { width, height } = nativeEvent.source;
          if (width > 0 && height > 0) setRatio(Math.max(0.6, Math.min(3, width / height)));
        }}
        onError={lost}
        style={StyleSheet.absoluteFill}
      />
      {type === 'video' && (
        <View style={styles.play}>
          <View style={styles.playMark} />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  text: { fontFamily: font.regular, fontSize: 16, lineHeight: 25.6, color: color.textBody },
  heading: {
    fontFamily: font.semibold,
    fontSize: 16,
    lineHeight: 25.6,
    color: color.textHighlight,
  },
  bold: { fontFamily: font.semibold, color: color.textHighlight },
  // A view in a text stands on its line: moved down so that its words do, and low enough that the
  // line stays as high as the others.
  tilePlace: { height: 17, justifyContent: 'center', transform: [{ translateY: 4 }] },
  tile: {
    height: 21,
    marginVertical: -2,
    justifyContent: 'center',
    paddingHorizontal: 5,
    borderRadius: 5,
    backgroundColor: color.groundTile,
  },
  tileText: { fontFamily: font.mono, fontSize: 14, lineHeight: 18, color: color.textBody },
  inline: { fontFamily: font.mono, fontSize: 14, backgroundColor: color.groundTile },
  link: {
    color: color.textHighlight,
    textDecorationLine: 'underline',
    textDecorationColor: color.checkboxBorder,
  },
  item: { flexDirection: 'row', gap: 12 },
  itemText: { flex: 1 },
  done: {
    color: color.textFaint,
    textDecorationLine: 'line-through',
    textDecorationColor: color.checkboxBorder,
  },
  bullet: { width: 6, height: 6, marginTop: 10, borderRadius: 2, backgroundColor: color.accent },
  number: {
    minWidth: 16,
    marginTop: 2,
    fontFamily: font.mono,
    fontSize: 13,
    lineHeight: 21,
    color: color.accent,
  },
  box: {
    width: 20,
    height: 20,
    marginTop: 3,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: color.checkboxBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxDone: { backgroundColor: color.accent, borderColor: color.accent },
  code: {
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
  },
  codeText: {
    padding: 11,
    fontFamily: font.mono,
    fontSize: 12,
    lineHeight: 19.8,
    color: color.textIcon,
  },
  codeFrame: { color: color.textMuted },
  codeError: { fontWeight: '600', color: color.textHighlight },
  codePlace: { color: color.textIcon },
  picture: {
    width: '100%',
    marginVertical: 4,
    overflow: 'hidden',
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
  },
  play: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  playMark: {
    width: 0,
    height: 0,
    marginLeft: 6,
    borderTopWidth: 20,
    borderBottomWidth: 20,
    borderLeftWidth: 30,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: color.textHighlight,
  },
  file: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    marginVertical: 4,
    paddingHorizontal: 14,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  fileName: { flexShrink: 1, fontFamily: font.regular, fontSize: 14.5, color: color.textPrimary },
  blank: { color: 'transparent' },
  // D-224 Q3, mockup 24: said calmly, with a way to have it at once.
  wifi: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
  // Along the card's lower edge.
  bar: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 6,
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: color.groundAction,
  },
  barDone: { height: 3, borderRadius: 2, backgroundColor: color.textPrimary },
  wifiWords: { flex: 1, minWidth: 0 },
  wifiTitle: { fontFamily: font.medium, fontSize: 14.5, color: color.textBody },
  wifiWhat: { marginTop: 2, fontFamily: font.regular, fontSize: 12.5, color: color.textMuted },
  away: {
    marginVertical: 4,
    padding: 12,
    borderRadius: radius.row,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color.edgeChip,
    fontFamily: font.regular,
    fontSize: 14,
    color: color.textMuted,
  },
  pressed: { opacity: 0.7 },
});
