import { fromDate, describeTime, parseTime, type LocalDateTime } from '@flint/core/time';
import { useState, type ReactElement } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFlint } from '../flint';
import { color, font, radius } from '../theme';
import { Button, PriorityMark, type Priority } from '../ui/parts';
import type { IconName } from '../ui/icons';
import { Sheet, SheetRow } from '../ui/Sheet';
import { INBOX } from '../workspace/workspace';

/** The pickers and menus that rise over a screen (docs/03 §8). */

export function PrioritySheet(props: {
  readonly now: Priority | null;
  readonly onPick: (priority: Priority | null) => void;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <Sheet label="Priority" onClose={props.onClose}>
      <View>
        {(['high', 'medium', 'low'] as const).map((priority) => (
          <SheetRow
            key={priority}
            text={priority[0]?.toUpperCase() + priority.slice(1)}
            mark={<PriorityMark priority={priority} />}
            on={props.now === priority}
            onPress={() => props.onPick(priority)}
          />
        ))}
        <SheetRow text="None" on={props.now === null} onPress={() => props.onPick(null)} />
      </View>
    </Sheet>
  );
}

export function MoveSheet(props: {
  readonly from: string;
  readonly onPick: (listId: string) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { workspace } = useFlint();
  return (
    <Sheet label="Move to" onClose={props.onClose}>
      <Text style={styles.title}>Move to</Text>
      <ScrollView style={styles.scroll}>
        {workspace
          .listInfos()
          .filter(({ mode }) => mode === 'tasks')
          .map(({ id, name }) => (
            <SheetRow
              key={id}
              text={name}
              icon={id === INBOX ? 'inbox' : 'lists'}
              on={id === props.from}
              onPress={() => (id === props.from ? props.onClose() : props.onPick(id))}
            />
          ))}
      </ScrollView>
    </Sheet>
  );
}

/** REM-01, REM-04: the quick times, or any time typed as in capture (`17:45`, `tomorrow 9`). */
export function ReminderSheet(props: {
  readonly has: boolean;
  readonly off: boolean;
  readonly onPick: (at: LocalDateTime | null) => void;
  readonly onMute: (off: boolean) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { now } = useFlint();
  const [text, setText] = useState('');
  const typed = text.trim() === '' ? null : parseTime(text.trim(), { now });
  const inMinutes = (minutes: number): LocalDateTime =>
    fromDate(new Date(Math.ceil(Date.now() / 60_000 + minutes) * 60_000));
  const tomorrow = fromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10));
  const presets: readonly (readonly [string, LocalDateTime])[] = [
    ['In 10 minutes', inMinutes(10)],
    ['In 1 hour', inMinutes(60)],
    ['Tomorrow', tomorrow],
  ];
  return (
    <Sheet label="Reminder" onClose={props.onClose}>
      <Text style={styles.title}>Reminder</Text>
      <View>
        {presets.map(([name, at]) => (
          <SheetRow
            key={name}
            icon="bell"
            text={name}
            detail={describeTime(at, now)}
            onPress={() => props.onPick(at)}
          />
        ))}
        {props.has && (
          <SheetRow
            icon="bell"
            text={props.off ? 'Turn it back on' : 'Turn it off, keep the time'}
            onPress={() => props.onMute(!props.off)}
          />
        )}
        {props.has && (
          <SheetRow icon="trash" text="Remove the reminder" onPress={() => props.onPick(null)} />
        )}
      </View>
      <View style={styles.line}>
        <TextInput
          accessibilityLabel="Another time"
          placeholder="Or type a time: 17:45, fri 9:00"
          placeholderTextColor={color.textFaint}
          cursorColor={color.accent}
          selectionColor={color.accent}
          autoCapitalize="none"
          returnKeyType="done"
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => typed && props.onPick(typed)}
          style={styles.field}
        />
        <Button
          label={typed ? describeTime(typed, now) : 'Set'}
          primary
          disabled={!typed}
          onPress={() => typed && props.onPick(typed)}
        />
      </View>
    </Sheet>
  );
}

/** One of a few: a sort, a group. */
export function ChoiceSheet(props: {
  readonly title: string;
  readonly choices: readonly {
    readonly label: string;
    readonly icon?: IconName;
    readonly on?: boolean;
    readonly onPress: () => void;
  }[];
  readonly onClose: () => void;
}): ReactElement {
  return (
    <Sheet label={props.title} onClose={props.onClose}>
      <Text numberOfLines={2} style={styles.title}>
        {props.title}
      </Text>
      <ScrollView style={styles.scroll}>
        {props.choices.map(({ label, onPress, ...look }) => (
          <SheetRow
            key={label}
            {...look}
            text={label}
            onPress={() => {
              props.onClose();
              onPress();
            }}
          />
        ))}
      </ScrollView>
    </Sheet>
  );
}

/** A name, for a new list or note or a rename; what is wrong with it is said under it (LIST-01). */
export function NameSheet(props: {
  readonly title: string;
  readonly name: string;
  /** Why it can't be used, or null. */
  readonly problem: (name: string) => string | null;
  readonly actions: readonly { readonly label: string; readonly onPress: (name: string) => void }[];
  readonly extra?: { readonly label: string; readonly onPress: () => void };
  readonly onClose: () => void;
}): ReactElement {
  const [name, setName] = useState(props.name);
  const [tried, setTried] = useState(false);
  const problem = props.problem(name);
  const use = (action: (name: string) => void): void => {
    setTried(true);
    if (!problem) action(name.trim());
  };
  return (
    <Sheet label={props.title} onClose={props.onClose}>
      <Text style={styles.title}>{props.title}</Text>
      <TextInput
        autoFocus
        accessibilityLabel="Name"
        placeholder="Name"
        placeholderTextColor={color.textFaint}
        cursorColor={color.accent}
        selectionColor={color.accent}
        returnKeyType="done"
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => {
          const only = props.actions.length === 1 ? props.actions[0] : undefined;
          if (only) use(only.onPress);
        }}
        style={styles.field}
      />
      {problem && (tried || name.trim() !== '') && <Text style={styles.problem}>{problem}</Text>}
      <View style={styles.line}>
        {props.actions.map(({ label, onPress }, index) => (
          <View key={label} style={styles.grow}>
            <Button label={label} primary={index === 0} onPress={() => use(onPress)} />
          </View>
        ))}
      </View>
      {props.extra && <Button label={props.extra.label} onPress={props.extra.onPress} />}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  scroll: { maxHeight: 420 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  grow: { flex: 1 },
  field: {
    flexGrow: 1,
    flexShrink: 1,
    height: 48,
    paddingHorizontal: 14,
    borderRadius: radius.bar,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundWell,
    fontFamily: font.regular,
    fontSize: 16,
    color: color.textPrimary,
  },
  problem: { fontFamily: font.regular, fontSize: 13.5, color: color.textSecondary },
});
