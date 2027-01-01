import { useEffect, useRef, type ComponentRef, type ReactElement } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { tick } from '../flint';
import { color, font, radius } from '../theme';
import { OwnScroll } from './Sheet';

const ROW = 44;
const two = (value: number): string => String(value).padStart(2, '0');

/** One column of the time wheels (CAP-11, D-70): it snaps, the value in the middle counts. */
function Wheel(props: {
  readonly label: string;
  readonly values: readonly number[];
  readonly value: number;
  readonly onChange: (value: number) => void;
}): ReactElement {
  const { values, value, onChange } = props;
  const list = useRef<ComponentRef<typeof FlatList<number>>>(null);
  const settled = useRef(value);
  useEffect(() => {
    if (settled.current === value) return;
    settled.current = value;
    list.current?.scrollToOffset({ offset: values.indexOf(value) * ROW, animated: true });
  }, [value, values]);
  const settle = (offset: number): void => {
    const next = values[Math.max(0, Math.min(values.length - 1, Math.round(offset / ROW)))];
    if (next === undefined || next === settled.current) return;
    settled.current = next;
    tick();
    onChange(next);
  };
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={props.label}
      accessibilityValue={{ text: two(value) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const by = nativeEvent.actionName === 'increment' ? 1 : -1;
        const next = values[(values.indexOf(value) + by + values.length) % values.length];
        if (next !== undefined) onChange(next);
      }}
      style={styles.wheel}
    >
      <OwnScroll long>
        <FlatList
          ref={list}
          data={values}
          keyExtractor={String}
          initialScrollIndex={Math.max(0, values.indexOf(value))}
          getItemLayout={(_, index) => ({ length: ROW, offset: ROW * index, index })}
          initialNumToRender={values.length}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          snapToInterval={ROW}
          decelerationRate="fast"
          onMomentumScrollEnd={({ nativeEvent }) => settle(nativeEvent.contentOffset.y)}
          onScrollEndDrag={({ nativeEvent }) => {
            if (Math.abs(nativeEvent.velocity?.y ?? 0) < 0.05) settle(nativeEvent.contentOffset.y);
          }}
          contentContainerStyle={styles.wheelContent}
          renderItem={({ item }) => (
            <Pressable onPress={() => onChange(item)} style={styles.value}>
              <Text style={[styles.valueText, item === value && styles.valueOn]}>{two(item)}</Text>
            </Pressable>
          )}
        />
      </OwnScroll>
    </View>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 12 }, (_, step) => step * 5);

/** Hours and minutes in steps of five; an exact minute is typed instead. */
export function TimeWheels(props: {
  readonly hour: number;
  readonly minute: number;
  readonly onChange: (hour: number, minute: number) => void;
}): ReactElement {
  const { hour, minute, onChange } = props;
  return (
    <View style={styles.wheels}>
      <View pointerEvents="none" style={styles.band} />
      <Wheel label="Hour" values={HOURS} value={hour} onChange={(next) => onChange(next, minute)} />
      <Text style={styles.colon}>:</Text>
      <Wheel
        label="Minute"
        values={MINUTES}
        value={minute}
        onChange={(next) => onChange(hour, next)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wheels: {
    height: ROW * 3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: ROW,
    height: ROW,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: color.edgeChip,
    backgroundColor: color.groundTile,
  },
  wheel: { width: 84, height: ROW * 3 },
  wheelContent: { paddingVertical: ROW },
  value: { height: ROW, alignItems: 'center', justifyContent: 'center' },
  valueText: { fontFamily: font.mono, fontSize: 20, color: color.textFaint },
  valueOn: { color: color.textHighlight },
  colon: { fontFamily: font.mono, fontSize: 20, color: color.textSecondary },
});
