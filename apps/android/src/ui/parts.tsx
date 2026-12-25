import { type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';
import { color, duration, font, radius, size } from '../theme';
import { Icon, type IconName } from './icons';

/** The small pieces every screen is made of (docs/09 §12, mockup 14). */

export function IconButton(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly size?: number;
  readonly tint?: string;
  readonly on?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      {...(props.on !== undefined && { accessibilityState: { selected: props.on } })}
      onPress={props.onPress}
      style={({ pressed }) => [styles.icon, props.on && styles.iconOn, pressed && styles.pressed]}
    >
      <Icon
        name={props.icon}
        size={props.size ?? 21}
        color={props.on ? color.textHighlight : (props.tint ?? color.textIcon)}
      />
    </Pressable>
  );
}

/** The checkbox: at least 48 px to touch (docs/03 §8), the check popping in as on the PC. */
export function Check(props: {
  readonly on: boolean;
  readonly label: string;
  readonly onPress: () => void;
  readonly size?: number;
}): ReactElement {
  const side = props.size ?? 24;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.on }}
      hitSlop={(48 - side) / 2}
      onPress={props.onPress}
    >
      <View style={[styles.check, { width: side, height: side }]}>
        {props.on && (
          <Animated.View
            entering={ZoomIn.springify().duration(duration.state)}
            exiting={FadeOut.duration(duration.fast)}
            style={styles.checkOn}
          >
            <Icon name="check" size={side * 0.58} color={color.strongFg} weight={3} />
          </Animated.View>
        )}
      </View>
    </Pressable>
  );
}

const STRIPE = {
  high: { width: 4, backgroundColor: color.textHighlight },
  medium: { width: 3, backgroundColor: color.accent },
  low: { width: 2, backgroundColor: color.priorityLow },
} as const;
export type Priority = keyof typeof STRIPE;

/** TASK-03: priority as a stripe at the row's edge. */
export function Stripe(props: { readonly priority: Priority }): ReactElement {
  return (
    <Animated.View
      entering={FadeIn.duration(duration.base)}
      style={[styles.stripe, STRIPE[props.priority]]}
    />
  );
}

export function PriorityMark(props: { readonly priority: Priority }): ReactElement {
  return <View style={[styles.mark, STRIPE[props.priority]]} />;
}

export function Label(props: { readonly children: ReactNode }): ReactElement {
  return <Text style={styles.label}>{props.children}</Text>;
}

/** A chip: `# Unicorn`, `High`, `Today 15:00`. */
export function Chip(props: {
  readonly text: string;
  readonly mark?: ReactElement;
  /** Large in capture and details, where it can be pressed. */
  readonly large?: boolean;
  readonly empty?: boolean;
  readonly onPress?: () => void;
  readonly label?: string;
}): ReactElement {
  const content = (
    <>
      {props.mark}
      <Text
        numberOfLines={1}
        style={[
          styles.chipText,
          props.large && styles.chipTextLarge,
          props.empty && styles.chipTextEmpty,
        ]}
      >
        {props.text}
      </Text>
    </>
  );
  const look = [styles.chip, props.large && styles.chipLarge, props.empty && styles.chipEmpty];
  if (!props.onPress) return <View style={look}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label ?? props.text}
      hitSlop={6}
      onPress={props.onPress}
      style={({ pressed }) => [look, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

export function Button(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly primary?: boolean;
  readonly icon?: IconName;
  readonly count?: number;
  readonly disabled?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled ?? false }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        props.primary && styles.buttonPrimary,
        (pressed || props.disabled) && styles.pressed,
      ]}
    >
      {props.icon && <Icon name={props.icon} size={18} />}
      <Text style={[styles.buttonText, props.primary && styles.buttonTextPrimary]}>
        {props.label}
      </Text>
      {props.count !== undefined && props.count > 0 && (
        <Text style={styles.count}>{props.count}</Text>
      )}
    </Pressable>
  );
}

/** The + button (docs/09 §12); it moves up out of the undo bar's way. */
export function AddButton(props: {
  readonly label: string;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      style={({ pressed }) => [styles.add, pressed && styles.pressed]}
    >
      <Icon name="plus" size={26} color={color.strongFg} weight={2.2} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  icon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  iconOn: { backgroundColor: color.groundAction },
  check: { borderRadius: radius.check, borderWidth: 1.5, borderColor: color.checkboxBorder },
  checkOn: {
    ...StyleSheet.absoluteFill,
    margin: -1.5,
    borderRadius: radius.check,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stripe: { position: 'absolute', left: 4, top: 14, bottom: 14, borderRadius: 3 },
  mark: { height: 14, borderRadius: 2 },
  label: {
    fontFamily: font.regular,
    fontSize: size.label,
    letterSpacing: 0.84,
    textTransform: 'uppercase',
    color: color.textMuted,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 24,
    maxWidth: 160,
    paddingHorizontal: 8,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  chipLarge: { height: 36, maxWidth: 240, paddingHorizontal: 12, borderRadius: radius.button },
  chipEmpty: { backgroundColor: 'transparent', borderColor: color.edgeFloat },
  chipText: { flexShrink: 1, fontFamily: font.mono, fontSize: 12, color: color.textIcon },
  chipTextLarge: { fontSize: 12.5, color: color.textPrimary },
  chipTextEmpty: { color: color.textSecondary },
  button: {
    flexDirection: 'row',
    gap: 10,
    minHeight: 48,
    borderRadius: radius.bar,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    backgroundColor: color.groundCard,
    borderWidth: 1,
    borderColor: color.edgeCard,
  },
  buttonPrimary: { backgroundColor: color.strongBg, borderColor: color.strongBg },
  buttonText: { fontFamily: font.regular, fontSize: 15, color: color.textIcon },
  buttonTextPrimary: { fontFamily: font.semibold, color: color.strongFg },
  count: { fontFamily: font.mono, fontSize: 13, color: color.textMuted },
  add: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
    boxShadow: '0 6px 16px rgba(0, 0, 0, 0.55)',
  },
});
