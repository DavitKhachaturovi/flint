import type { Token } from '@flint/core/shorthand';
import { type ReactElement } from 'react';
import { StyleSheet, Text } from 'react-native';
import { color, font } from '../theme';

/** The text as typed, the shorthand that counts in the mono font on a tile (CAP-04). */
export function Shorthand(props: {
  readonly text: string;
  readonly tokens: readonly Token[];
  /** The shorthand's size, a little under the text's. */
  readonly size: number;
}): ReactElement {
  const { text, tokens, size } = props;
  const parts: ReactElement[] = [];
  let at = 0;
  for (const token of tokens) {
    if (token.role !== 'winner') continue;
    parts.push(<Text key={at}>{text.slice(at, token.start)}</Text>);
    parts.push(
      <Text key={`t${token.start}`} style={[styles.token, { fontSize: size }]}>
        {text.slice(token.start, token.end)}
      </Text>,
    );
    at = token.end;
  }
  parts.push(<Text key={at}>{text.slice(at)}</Text>);
  return <Text>{parts}</Text>;
}

const styles = StyleSheet.create({
  token: { fontFamily: font.mono, color: color.accent, backgroundColor: color.groundTile },
});
