import { titlePlain } from '@flint/core/markdown';
import { type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { color, font, radius } from '../theme';

/** A task's notes as they read (TASK-05): headings, lists, code and paragraphs; the editor has all. */
export function NotesPreview(props: { readonly text: string }): ReactElement {
  const blocks: ReactElement[] = [];
  let code: string[] | null = null;
  for (const [index, line] of props.text.split(/\r?\n/).entries()) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (code) {
        blocks.push(
          <Text key={index} style={styles.code}>
            {code.join('\n')}
          </Text>,
        );
        code = null;
      } else code = [];
    } else if (code) code.push(line);
    else {
      const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(line)?.[1];
      const item = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?:\[( |x|X)\]\s+)?(.*)$/.exec(line);
      if (heading !== undefined)
        blocks.push(
          <Text key={index} style={styles.heading}>
            {titlePlain(heading)}
          </Text>,
        );
      else if (item)
        blocks.push(
          <View key={index} style={[styles.item, { paddingLeft: (item[1] ?? '').length * 6 }]}>
            <Text style={styles.bullet}>
              {item[3] !== undefined
                ? item[3] === ' '
                  ? '☐'
                  : '☑'
                : item[2]
                  ? `${item[2]}.`
                  : '•'}
            </Text>
            <Text style={[styles.text, styles.itemText]}>{titlePlain(item[4] ?? '')}</Text>
          </View>,
        );
      else if (line.trim() !== '')
        blocks.push(
          <Text key={index} style={styles.text}>
            {titlePlain(line.trim())}
          </Text>,
        );
    }
  }
  if (code)
    blocks.push(
      <Text key="open" style={styles.code}>
        {code.join('\n')}
      </Text>,
    );
  return <View style={styles.blocks}>{blocks}</View>;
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
  item: { flexDirection: 'row', gap: 10 },
  itemText: { flex: 1 },
  bullet: { minWidth: 12, fontSize: 16, lineHeight: 25.6, color: color.accent },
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
});
