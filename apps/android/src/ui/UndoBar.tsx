import { type ReactElement } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius } from '../theme';

/** MOB-10: what was just done, and Undo, for about 5 seconds. */
export function UndoBar(props: { readonly bottom: number }): ReactElement | null {
  const { notice, undo, dismiss } = useFlint();
  if (!notice) return null;
  return (
    <Animated.View
      key={notice.id}
      entering={FadeInDown.duration(duration.base)}
      exiting={FadeOutDown.duration(duration.base)}
      accessibilityLiveRegion="polite"
      style={[styles.bar, { bottom: props.bottom }]}
    >
      <Text numberOfLines={2} style={styles.text}>
        {notice.text}
      </Text>
      <Pressable
        accessibilityRole="button"
        hitSlop={6}
        onPress={notice.undo ? undo : dismiss}
        style={({ pressed }) => [styles.action, pressed && styles.pressed]}
      >
        <Text style={styles.actionText}>{notice.undo ? 'Undo' : 'OK'}</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 12,
    right: 12,
    minHeight: 54,
    borderRadius: radius.bar,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    paddingRight: 8,
    backgroundColor: color.groundTile,
    borderWidth: 1,
    borderColor: color.edgeChip,
    boxShadow: '0 10px 24px -6px rgba(0, 0, 0, 0.7)',
  },
  text: { flex: 1, fontFamily: font.regular, fontSize: 15, color: color.textPrimary },
  action: {
    height: 40,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radius.button,
  },
  pressed: { backgroundColor: color.groundAction },
  actionText: { fontFamily: font.semibold, fontSize: 15, color: color.textHighlight },
});
