import {
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { color } from '../theme';
import { Come } from './presence';

/** How wide the fade is where more choices wait. */
const FADE = 28;

/**
 * One line of choices that can grow (lists after `##`, groups, days, files): it scrolls sideways to
 * the screen's edges, and fades out where there is more (D-218).
 */
export function ChoiceRow(props: {
  readonly children: ReactNode;
  /** The room beside it, which it scrolls through; 0 when it is as wide as the screen already. */
  readonly bleed?: number;
  /** Where its first choice stands, when that isn't after `bleed`. */
  readonly lead?: number;
  /** What it stands on, for the fades. */
  readonly ground?: string;
  /** Back to its start when this changes: other choices, the best ones first. */
  readonly start?: string;
  readonly style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { bleed = 16, ground = color.groundFloat } = props;
  const side = bleed === 0 ? 16 : bleed;
  const [more, setMore] = useState({ left: false, right: false });
  const seen = useRef({ at: 0, width: 0, full: 0 });
  const row = useRef<ComponentRef<typeof ScrollView>>(null);
  const look = (now: Partial<typeof seen.current>): void => {
    Object.assign(seen.current, now);
    const { at, width, full } = seen.current;
    const [left, right] = [at > 4, width > 0 && at < full - width - 4];
    setMore((was) => (was.left === left && was.right === right ? was : { left, right }));
  };
  useEffect(() => row.current?.scrollTo({ x: 0, animated: false }), [props.start]);
  return (
    <View style={[{ marginHorizontal: -bleed }, props.style]}>
      <ScrollView
        ref={row}
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={32}
        onLayout={({ nativeEvent }) => look({ width: nativeEvent.layout.width })}
        onContentSizeChange={(full) => look({ full })}
        onScroll={({ nativeEvent }) => look({ at: nativeEvent.contentOffset.x })}
        contentContainerStyle={[
          styles.row,
          { paddingLeft: props.lead ?? side, paddingRight: side },
        ]}
      >
        {props.children}
      </ScrollView>
      {(['left', 'right'] as const).map((edge) => (
        <Come key={edge} on={more[edge]} style={[styles.fade, { [edge]: 0 }]}>
          <Fade side={edge} ground={ground} />
        </Come>
      ))}
    </View>
  );
}

function Fade(props: { readonly side: 'left' | 'right'; readonly ground: string }): ReactElement {
  const { side, ground } = props;
  const [from, to] = side === 'left' ? [1, 0] : [0, 1];
  return (
    <Svg width="100%" height="100%" pointerEvents="none">
      <Defs>
        <LinearGradient id={side} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={ground} stopOpacity={from} />
          <Stop offset="1" stopColor={ground} stopOpacity={to} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${side})`} />
    </Svg>
  );
}

/** Where a text goes on below what is shown of it. */
export function FadeDown(props: {
  readonly ground: string;
  /** 96 px unless said. */
  readonly height?: number;
}): ReactElement {
  return (
    <View
      pointerEvents="none"
      style={[styles.down, props.height !== undefined && { height: props.height }]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="down" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={props.ground} stopOpacity={0} />
            <Stop offset="1" stopColor={props.ground} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#down)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  down: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 96 },
  row: { alignItems: 'center', gap: 8 },
  fade: { position: 'absolute', top: 0, bottom: 0, width: FADE, pointerEvents: 'none' },
});
