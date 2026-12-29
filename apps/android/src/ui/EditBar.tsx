import { type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, type GestureType } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { color, duration, font } from '../theme';
import { IconButton } from './parts';

/** The edit mode (MOB-19): marks on the left, handles on the right, one way for tasks and lists. */

/** The header's way in. */
export function EditButton(props: { readonly onPress: () => void }): ReactElement {
  return <Word label="Edit" onPress={props.onPress} />;
}

export function Word(props: {
  readonly label: string;
  readonly hint?: string;
  readonly strong?: boolean;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      {...(props.hint !== undefined && { accessibilityLabel: props.hint })}
      onPress={props.onPress}
      style={({ pressed }) => [styles.word, pressed && styles.pressed]}
    >
      <Text style={[styles.wordText, props.strong && styles.strong]}>{props.label}</Text>
    </Pressable>
  );
}

/** The header while editing: ×, how many are marked, All. */
export function EditBar(props: {
  readonly count: number;
  readonly onEnd: () => void;
  readonly onAll: () => void;
  readonly style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { count } = props;
  return (
    <Animated.View entering={FadeIn.duration(duration.base)} style={[styles.bar, props.style]}>
      <IconButton icon="close" label="Stop editing" onPress={props.onEnd} />
      <Text accessibilityLiveRegion="polite" accessibilityRole="header" style={styles.count}>
        {count === 0 ? 'Edit' : `${count} selected`}
      </Text>
      <Word label="All" hint="Select all" strong onPress={props.onAll} />
    </Animated.View>
  );
}

/** Three lines at a row's end: it drags at once, nothing has to be held (ReorderRow's `drag`). */
export function Handle(props: { readonly drag?: GestureType }): ReactElement {
  const bars = (
    <Animated.View
      collapsable={false}
      entering={FadeIn.duration(duration.base)}
      exiting={FadeOut.duration(duration.fast)}
      importantForAccessibility="no-hide-descendants"
      style={styles.handle}
    >
      <Animated.View style={styles.line} />
      <Animated.View style={styles.line} />
      <Animated.View style={styles.line} />
    </Animated.View>
  );
  // The lifted copy's follows nobody's finger.
  return props.drag ? <GestureDetector gesture={props.drag}>{bars}</GestureDetector> : bars;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  word: { height: 44, justifyContent: 'center', paddingHorizontal: 10 },
  wordText: { fontFamily: font.medium, fontSize: 15, color: color.textIcon },
  strong: { fontFamily: font.semibold, color: color.textHighlight },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  count: {
    flex: 1,
    marginLeft: 4,
    fontFamily: font.semibold,
    fontSize: 20,
    color: color.textHighlight,
  },
  // As high as its row, so that it can't be missed; 48 px wide.
  handle: {
    width: 48,
    minHeight: 48,
    alignSelf: 'stretch',
    marginVertical: -12,
    marginRight: -12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  line: { width: 20, height: 2, borderRadius: 1, backgroundColor: color.textMuted },
});
