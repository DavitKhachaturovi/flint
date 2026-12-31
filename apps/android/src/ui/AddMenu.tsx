import { useEffect, type ReactElement } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, font, radius, shadow } from '../theme';
import { Icon, type IconName } from './icons';
import { Come } from './presence';

export type Making = 'task' | 'quick' | 'tasks' | 'note' | 'group';

const KINDS: readonly (readonly [Making, string, IconName])[] = [
  ['task', 'Task', 'check'],
  ['quick', 'Quick note', 'file'],
  ['tasks', 'New list', 'lists'],
  ['note', 'New note', 'note'],
  ['group', 'New group', 'folder'],
];

/** MOB-19: what + makes, the same on every tab: a column over the button, which closes it again. */
export function AddMenu(props: {
  readonly on: boolean;
  /** Room for the button under it. */
  readonly foot: number;
  /** A space is on screen: what goes to your own lists all the same says so. */
  readonly inSpace: boolean;
  readonly onMake: (kind: Making) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { on, onClose } = props;
  useEffect(() => {
    if (!on) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [on, onClose]);
  return (
    <Come on={on} way="rise">
      <View
        accessibilityRole="menu"
        pointerEvents="box-none"
        style={[styles.column, { paddingBottom: props.foot }]}
      >
        {KINDS.map(([kind, text, icon]) => (
          <Pressable
            key={kind}
            accessibilityRole="menuitem"
            onPress={() => props.onMake(kind)}
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}
          >
            <Icon name={icon} size={20} color={color.textPrimary} />
            <Text style={styles.text}>{text}</Text>
            {props.inSpace && kind === 'quick' && <Text style={styles.where}>in Personal</Text>}
          </Pressable>
        ))}
      </View>
    </Come>
  );
}

const styles = StyleSheet.create({
  column: { alignItems: 'flex-end', gap: 10 },
  item: {
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    borderRadius: radius.bar,
    backgroundColor: color.groundTile,
    boxShadow: shadow.undo,
  },
  pressed: { backgroundColor: color.groundAction },
  text: { fontFamily: font.regular, fontSize: 16, color: color.textHighlight },
  where: { fontFamily: font.regular, fontSize: 13, color: color.textMuted },
});
