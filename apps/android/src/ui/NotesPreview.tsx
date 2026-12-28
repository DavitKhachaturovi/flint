import { useEffect, useState, type ReactElement } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { flintSystem } from '../../modules/flint-system';
import { color, font, radius } from '../theme';
import { noteBlocks, type Block, type Span } from '../workspace/note-blocks';
import { Icon } from './icons';

/** A text as it reads (TASK-05): headings, lists, code, links and files; the editor has the rest. */
export function NotesPreview(props: {
  readonly text: string;
  /** Opens a picture in the viewer, another file in its app; without it nothing can be pressed. */
  readonly onOpenFile?: (link: string) => void;
}): ReactElement {
  return (
    <View style={styles.blocks}>
      {noteBlocks(props.text).map((block, index) => (
        <BlockView key={index} block={block} onOpenFile={props.onOpenFile} />
      ))}
    </View>
  );
}

function Spans(props: { readonly spans: readonly Span[]; readonly active: boolean }): ReactElement {
  return (
    <>
      {props.spans.map(({ text, bold, code, href }, index) => (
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
      ))}
    </>
  );
}

function BlockView(props: {
  readonly block: Block;
  readonly onOpenFile: ((link: string) => void) | undefined;
}): ReactElement {
  const { block, onOpenFile } = props;
  const active = onOpenFile !== undefined;
  switch (block.kind) {
    case 'heading':
      return (
        <Text style={styles.heading}>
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
      return <Text style={styles.code}>{block.text}</Text>;
    case 'item': {
      const { mark } = block;
      return (
        <View style={[styles.item, { paddingLeft: block.depth * 18 }]}>
          {typeof mark === 'string' ? (
            <Text style={styles.bullet}>{mark}</Text>
          ) : (
            <View style={[styles.box, mark.done && styles.boxDone]}>
              {mark.done && <Icon name="check" size={11} color={color.strongFg} weight={3.2} />}
            </View>
          )}
          <Text style={[styles.text, styles.itemText]}>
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
  const { link, name, type, onOpen } = props;
  const [source, setSource] = useState<string | null>(
    type === 'image' ? `${flintSystem.root}/${link}` : null,
  );
  const [ratio, setRatio] = useState(4 / 3);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (type !== 'video') return;
    flintSystem.firstFrame(decodeURIComponent(link)).then(setSource, () => setMissing(true));
  }, [link, type]);

  if (type === 'away' || missing)
    return (
      <Text style={styles.away}>
        {name} · {type === 'away' ? 'only on a PC' : 'not found'}
      </Text>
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
      <Image
        source={{ uri: source }}
        // The original stays as it is; the phone draws a copy its own size.
        resizeMethod="resize"
        resizeMode="cover"
        onLoad={({ nativeEvent }) => {
          const { width, height } = nativeEvent.source;
          if (width > 0 && height > 0) setRatio(Math.max(0.6, Math.min(3, width / height)));
        }}
        onError={() => setMissing(true)}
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
  blocks: { gap: 6 },
  text: { fontFamily: font.regular, fontSize: 16, lineHeight: 25.6, color: color.textBody },
  heading: {
    marginTop: 8,
    fontFamily: font.semibold,
    fontSize: 16,
    lineHeight: 24,
    color: color.textHighlight,
  },
  bold: { fontFamily: font.semibold, color: color.textHighlight },
  inline: { fontFamily: font.mono, fontSize: 14, backgroundColor: color.groundTile },
  link: {
    color: color.textHighlight,
    textDecorationLine: 'underline',
    textDecorationColor: color.checkboxBorder,
  },
  item: { flexDirection: 'row', gap: 10 },
  itemText: { flex: 1 },
  bullet: { minWidth: 12, fontSize: 16, lineHeight: 25.6, color: color.accent },
  box: {
    width: 18,
    height: 18,
    marginTop: 4,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: color.checkboxBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxDone: { backgroundColor: color.accent, borderColor: color.accent },
  code: {
    marginVertical: 6,
    padding: 12,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
    fontFamily: font.mono,
    fontSize: 12,
    lineHeight: 20,
    color: color.textMuted,
  },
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
