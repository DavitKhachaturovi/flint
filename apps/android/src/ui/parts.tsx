import { type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';
import { color, duration, font, radius, shadow, size } from '../theme';
import { Icon, type IconName } from './icons';

/** The small pieces every screen is made of (docs/09 §12, mockup 14). */

/** Icons that show their own state when on, with no lit square behind them. */
const OWN_STATE: readonly IconName[] = ['pin', 'sort'];

export function IconButton(props: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly size?: number;
  readonly tint?: string;
  /** On: a pin fills, the sort icon gets a dot, a tool whose choices are open is lit. */
  readonly on?: boolean;
}): ReactElement {
  const { icon, on = false, size: side = 21 } = props;
  const own = OWN_STATE.includes(icon);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      {...(props.on !== undefined && { accessibilityState: { selected: props.on } })}
      onPress={props.onPress}
      style={({ pressed }) => [styles.icon, on && !own && styles.iconOn, pressed && styles.pressed]}
    >
      <Icon
        name={icon}
        size={side}
        color={on ? color.textHighlight : (props.tint ?? color.textIcon)}
      />
      {icon === 'pin' && on && (
        <Animated.View
          entering={ZoomIn.springify().duration(duration.state)}
          exiting={FadeOut.duration(duration.fast)}
          style={styles.iconFill}
        >
          <Icon name="pin" size={side} color={color.textHighlight} filled />
        </Animated.View>
      )}
      {icon === 'sort' && on && (
        <Animated.View
          entering={ZoomIn.duration(duration.base)}
          exiting={FadeOut.duration(duration.fast)}
          style={styles.iconDot}
        />
      )}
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
  const look = { width: side, height: side, borderRadius: side < 24 ? 7 : radius.check };
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.on }}
      hitSlop={(48 - side) / 2}
      onPress={props.onPress}
    >
      <View style={[styles.check, look]}>
        {props.on && (
          <Animated.View
            entering={ZoomIn.springify().duration(duration.state)}
            exiting={FadeOut.duration(duration.fast)}
            style={[styles.checkOn, { borderRadius: look.borderRadius }]}
          >
            <Icon name="check" size={side * 0.58} color={color.strongFg} weight={3} />
          </Animated.View>
        )}
      </View>
    </Pressable>
  );
}

/** A selected row's mark (MOB-17, mockup 20): round, so that it isn't taken for "done". */
export function Mark(props: { readonly on: boolean }): ReactElement {
  return (
    <Animated.View entering={ZoomIn.duration(duration.base)} style={[styles.check, styles.round]}>
      {props.on && (
        <Animated.View
          entering={ZoomIn.springify().duration(duration.state)}
          exiting={FadeOut.duration(duration.fast)}
          style={[styles.checkOn, styles.round, styles.markOn]}
        >
          <Icon name="check" size={14} color={color.strongFg} weight={3} />
        </Animated.View>
      )}
    </Animated.View>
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

export function Label(props: {
  readonly children: ReactNode;
  readonly bright?: boolean;
}): ReactElement {
  return <Text style={[styles.label, props.bright && styles.labelBright]}>{props.children}</Text>;
}

/** A chip: `# Unicorn`, `High`, `Today 15:00`. */
export function Chip(props: {
  readonly text: string;
  readonly mark?: ReactElement;
  /** What capture has understood (CAP-03). */
  readonly medium?: boolean;
  /** Large where it can be pressed: a task's details, the pickers. */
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
          props.medium && styles.chipTextMedium,
          props.large && styles.chipTextLarge,
          props.empty && styles.chipTextEmpty,
        ]}
      >
        {props.text}
      </Text>
    </>
  );
  const look = [
    styles.chip,
    props.medium && styles.chipMedium,
    props.large && styles.chipLarge,
    props.empty && styles.chipEmpty,
  ];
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
  /** Small in a row beside its words, large on the first screen (mockup 14). */
  readonly size?: 'small' | 'large';
  /** A little narrower, beside longer words. */
  readonly tight?: boolean;
  readonly icon?: IconName;
  readonly count?: number;
  readonly disabled?: boolean;
  /** What a screen reader says, when the label alone doesn't tell. */
  readonly hint?: string;
}): ReactElement {
  const small = props.size === 'small';
  const large = props.size === 'large';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled ?? false }}
      {...(small && { hitSlop: 5 })}
      {...(props.hint !== undefined && { accessibilityLabel: props.hint })}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        props.tight && styles.buttonTight,
        large && styles.buttonLarge,
        props.primary && styles.buttonPrimary,
        (pressed || props.disabled) && styles.pressed,
      ]}
    >
      {props.icon && <Icon name={props.icon} size={18} />}
      <Text
        style={[
          styles.buttonText,
          small && styles.buttonTextSmall,
          large && styles.buttonTextLarge,
          props.primary && styles.buttonTextPrimary,
        ]}
      >
        {props.label}
      </Text>
      {props.count !== undefined && props.count > 0 && (
        <Text style={styles.count}>{props.count}</Text>
      )}
    </Pressable>
  );
}

/** On or off (mockup 14): the strong surface with a dark knob, which slides over. */
export function Switch(props: {
  readonly label: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}): ReactElement {
  const { on } = props;
  const track = useAnimatedStyle(() => ({
    backgroundColor: withTiming(on ? color.strongBg : color.groundTile, {
      duration: duration.base,
    }),
  }));
  const knob = useAnimatedStyle(() => ({
    backgroundColor: withTiming(on ? color.strongFg : color.textMuted, {
      duration: duration.base,
    }),
    transform: [{ translateX: withTiming(on ? 18 : 0, { duration: duration.base }) }],
  }));
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: on }}
      hitSlop={11}
      onPress={() => props.onChange(!on)}
    >
      <Animated.View style={[styles.switch, track]}>
        <Animated.View style={[styles.knob, knob]} />
      </Animated.View>
    </Pressable>
  );
}

/** The + button (docs/09 §12), × while its menu is open; it moves up out of the undo bar's way. */
export function AddButton(props: {
  readonly open: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { open } = props;
  const turn = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(open ? '45deg' : '0deg', { duration: duration.base }) }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? 'Close' : 'New'}
      accessibilityState={{ expanded: open }}
      onPress={props.onPress}
      style={({ pressed }) => [styles.add, pressed && styles.pressed]}
    >
      <Animated.View style={turn}>
        <Icon name="plus" size={26} color={color.strongFg} weight={2.2} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  icon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  iconOn: { backgroundColor: color.groundAction },
  iconFill: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  iconDot: {
    position: 'absolute',
    right: 9,
    top: 10,
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: color.textHighlight,
  },
  check: { borderWidth: 1.5, borderColor: color.checkboxBorder },
  checkOn: {
    ...StyleSheet.absoluteFill,
    margin: -1.5,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  round: { width: 24, height: 24, borderRadius: 12 },
  markOn: { backgroundColor: color.strongBg },
  stripe: { position: 'absolute', left: 4, top: 14, bottom: 14, borderRadius: 3 },
  mark: { height: 14, borderRadius: 2 },
  label: {
    fontFamily: font.regular,
    fontSize: size.label,
    letterSpacing: 0.84,
    textTransform: 'uppercase',
    color: color.textMuted,
  },
  labelBright: { color: color.textSecondary },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 24,
    maxWidth: 160,
    // The chip's 8 px, its edge included.
    paddingHorizontal: 7,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  chipMedium: { height: 30, maxWidth: 240, paddingHorizontal: 9, borderRadius: 9 },
  chipLarge: {
    height: 36,
    maxWidth: 240,
    gap: 8,
    paddingHorizontal: 11,
    borderRadius: radius.button,
  },
  chipEmpty: { backgroundColor: 'transparent', borderColor: color.edgeFloat },
  chipText: { flexShrink: 1, fontFamily: font.mono, fontSize: 12, color: color.textIcon },
  chipTextMedium: { fontSize: 12.5, color: color.textPrimary },
  chipTextLarge: { fontFamily: font.regular, fontSize: 13.5, color: color.textPrimary },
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
    boxShadow: shadow.ring,
  },
  buttonSmall: {
    minHeight: 38,
    paddingHorizontal: 13,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
    boxShadow: 'none',
  },
  buttonTight: { paddingHorizontal: 11 },
  buttonLarge: {
    minHeight: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: 'transparent',
    boxShadow: 'none',
  },
  buttonPrimary: {
    borderColor: color.strongBg,
    backgroundColor: color.strongBg,
    boxShadow: shadow.primary,
  },
  buttonText: { fontFamily: font.regular, fontSize: 15, color: color.textIcon },
  buttonTextSmall: { fontSize: 14, color: color.textPrimary },
  buttonTextLarge: { fontSize: 16, color: color.textPrimary },
  buttonTextPrimary: { fontFamily: font.semibold, color: color.strongFg },
  count: { fontFamily: font.mono, fontSize: 13, color: color.textMuted },
  add: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.strongBg,
    boxShadow: shadow.add,
  },
  switch: { width: 44, height: 26, padding: 3, borderRadius: 13 },
  knob: { width: 20, height: 20, borderRadius: 10 },
});
