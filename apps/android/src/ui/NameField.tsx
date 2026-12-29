import { useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { color, duration, font, radius, shadow } from '../theme';
import { Icon, type IconName } from './icons';

/** A name typed where a menu's row is, its icon before it; what is wrong with it is said under it. */
export function NameField(props: {
  readonly icon: IconName;
  readonly name?: string;
  readonly placeholder: string;
  /** What a screen reader calls the button at its end. */
  readonly action: string;
  /** Why it can't be used, or null. */
  readonly problem: (name: string) => string | null;
  readonly onDone: (name: string) => void;
}): ReactElement {
  const [name, setName] = useState(props.name ?? '');
  const [tried, setTried] = useState(false);
  const problem = props.problem(name);
  const done = (): void => {
    setTried(true);
    if (problem === null) props.onDone(name.trim());
  };
  return (
    <View>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Icon name={props.icon} />
        </View>
        <TextInput
          autoFocus
          selectTextOnFocus={props.name !== undefined}
          accessibilityLabel={props.placeholder}
          placeholder={props.placeholder}
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          returnKeyType="done"
          submitBehavior="submit"
          value={name}
          onChangeText={setName}
          onSubmitEditing={done}
          style={styles.field}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.action}
          accessibilityState={{ disabled: problem !== null }}
          hitSlop={4}
          onPress={done}
          style={({ pressed }) => [styles.done, (pressed || problem !== null) && styles.faded]}
        >
          <Icon name="check" size={18} color={color.strongFg} weight={2.6} />
        </Pressable>
      </View>
      {problem !== null && (tried || name.trim() !== '') && (
        <Animated.View
          entering={FadeIn.duration(duration.fast)}
          exiting={FadeOut.duration(duration.fast)}
        >
          <Text style={styles.problem}>{problem}</Text>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // As a sheet's row, so the icon and the text stay where they were.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 52,
    marginHorizontal: -6,
    paddingHorizontal: 10,
  },
  icon: { width: 22, alignItems: 'center' },
  field: {
    flex: 1,
    padding: 0,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.textHighlight,
  },
  done: {
    width: 40,
    height: 40,
    borderRadius: radius.row,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
    boxShadow: shadow.primary,
  },
  faded: { opacity: 0.5 },
  problem: {
    marginLeft: 40,
    marginBottom: 6,
    fontFamily: font.regular,
    fontSize: 13.5,
    color: color.textSecondary,
  },
});
