import { useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';
import { color, duration } from '../theme';
import type { IconName } from '../ui/icons';
import { NameField } from '../ui/NameField';
import { Sheet, SheetRow } from '../ui/Sheet';

export type NewKind = 'tasks' | 'note' | 'group';

/** The desktop's + menu (LIST-01), with its quick note (NOTE-08): the same names and order. */
const KINDS: readonly {
  readonly kind: NewKind | 'quick';
  readonly text: string;
  readonly icon: IconName;
  readonly placeholder: string;
}[] = [
  { kind: 'tasks', text: 'New task list', icon: 'lists', placeholder: 'List name' },
  { kind: 'note', text: 'New note', icon: 'note', placeholder: 'Note name' },
  { kind: 'quick', text: 'Quick note', icon: 'file', placeholder: '' },
  { kind: 'group', text: 'New group', icon: 'folder', placeholder: 'Group name' },
];

/** What to make; the chosen row stays and takes its name, the others step aside (D-212). */
export function NewSheet(props: {
  /** Why a name can't be used, or null. */
  readonly problem: (kind: NewKind, name: string) => string | null;
  readonly onMake: (kind: NewKind, name: string) => void;
  readonly onQuick: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const [chosen, setChosen] = useState<NewKind | null>(null);
  return (
    <Sheet label="New list or note" onClose={props.onClose}>
      <View>
        {KINDS.filter(({ kind }) => chosen === null || kind === chosen).map(
          ({ kind, text, icon, placeholder }) => (
            <Animated.View
              key={kind}
              exiting={FadeOut.duration(duration.fast)}
              layout={LinearTransition.duration(duration.base)}
            >
              {kind === 'group' && chosen === null && <View style={styles.line} />}
              {kind !== 'quick' && kind === chosen ? (
                <NameField
                  icon={icon}
                  placeholder={placeholder}
                  action={text}
                  problem={(name) => props.problem(kind, name)}
                  onDone={(name) => props.onMake(kind, name)}
                />
              ) : (
                <SheetRow
                  icon={icon}
                  text={text}
                  onPress={() => (kind === 'quick' ? props.onQuick() : setChosen(kind))}
                />
              )}
            </Animated.View>
          ),
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  line: { height: 1, marginVertical: 6, marginHorizontal: 4, backgroundColor: color.edgeFloat },
});
