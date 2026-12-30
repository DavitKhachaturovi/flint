import { type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { spaceLetter } from '../spaces/words';
import { color, font } from '../theme';
import { Icon } from './icons';

const SIDES = { small: 16, title: 32, row: 44 } as const;
const LETTERS = { small: 9.5, title: 14, row: 16 } as const;
const CORNERS = { small: 5, title: 9, row: 12 } as const;

/** SPACE-03: a space's letter, wherever something from another space shows; a person: your own. */
export function SpaceLetter(props: {
  /** Null: your own lists. */
  readonly name: string | null;
  readonly size?: keyof typeof SIDES;
}): ReactElement {
  const { name, size = 'small' } = props;
  const side = SIDES[size];
  return (
    <View
      {...(name !== null && { accessibilityLabel: name })}
      style={[styles.square, { width: side, height: side, borderRadius: CORNERS[size] }]}
    >
      {name === null ? (
        <Icon name="person" size={side * 0.54} />
      ) : (
        <Text allowFontScaling={false} style={[styles.letter, { fontSize: LETTERS[size] }]}>
          {spaceLetter(name)}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  square: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeFloat,
  },
  letter: { includeFontPadding: false, fontFamily: font.semibold, color: color.textHighlight },
});
