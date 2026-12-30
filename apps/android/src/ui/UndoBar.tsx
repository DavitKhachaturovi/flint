import { type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useFlint } from '../flint';
import { color, duration, font, radius, shadow } from '../theme';
import { Come } from './presence';

/** MOB-10: what was just done, and Undo, for about 5 seconds. */
export function UndoBar(props: { readonly bottom: number }): ReactElement | null {
  const { notice, undo, dismiss } = useFlint();
  return (
    <Come on={notice !== null} fresh way="rise" style={[styles.place, { bottom: props.bottom }]}>
      <View accessibilityLiveRegion="polite" style={styles.bar}>
        {/* The next one in its place: only the words change. */}
        <Animated.Text
          key={notice?.id}
          entering={FadeIn.duration(duration.fast)}
          numberOfLines={3}
          style={styles.text}
        >
          {notice?.text}
        </Animated.Text>
        <Pressable
          accessibilityRole="button"
          hitSlop={6}
          onPress={notice?.undo ? undo : (notice?.way?.run ?? dismiss)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Text style={styles.actionText}>
            {notice?.undo ? 'Undo' : (notice?.way?.label ?? 'OK')}
          </Text>
        </Pressable>
      </View>
    </Come>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', left: 12, right: 12 },
  bar: {
    minHeight: 54,
    borderRadius: radius.bar,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    paddingRight: 8,
    backgroundColor: color.groundTile,
    boxShadow: shadow.undo,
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
