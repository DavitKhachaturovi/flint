import { useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { tick, useFlint } from '../flint';
import { spaceProblem } from '../spaces/join';
import { NotSynced, type LeaveKeep } from '../spaces/spaces';
import { leaveWords } from '../spaces/words';
import { readAccountKey } from '@flint/core/space-sync';
import { SpaceStoreError } from '@flint/core/spaces';
import { color, font, radius, size } from '../theme';
import { Icon } from '../ui/icons';
import { Button } from '../ui/parts';
import { Sheet } from '../ui/Sheet';

/** Leaving a space, or removing one that is only here (SPACE-08, D-227; mockup 25). */
export function LeaveSheet(props: {
  readonly id: string;
  /** Chosen where it was opened from; else the first choice. */
  readonly keep?: LeaveKeep | undefined;
  readonly onClose: () => void;
}): ReactElement | null {
  const { spaces, leaveSpace, say, space: shownSpace, showSpace } = useFlint();
  // (As it was when it was asked: it is gone from the list before the sheet is.)
  const [space] = useState(() => spaces.view.find(({ id }) => id === props.id));
  const words = space && leaveWords(space);
  const [keep, setKeep] = useState<LeaveKeep | null>(props.keep ?? words?.choices[0]?.keep ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [anyway, setAnyway] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!space || !words) return null;
  const chosen = words.choices.find((choice) => choice.keep === keep);
  const leave = (): void => {
    if (busy || keep === null) return;
    setBusy(true);
    leaveSpace(space.id, keep, anyway, space.owned)
      .then(
        (own) => {
          if (own !== null && shownSpace === space.id) showSpace(own);
          say(
            keep === 'space'
              ? `${space.name} is a space of your own now, only on this phone`
              : keep === 'personal'
                ? `The lists of ${space.name} are in Personal now`
                : `${space.name} is off this phone. Its lists are in Trash`,
          );
          props.onClose();
        },
        (error: unknown) => {
          setAnyway(error instanceof NotSynced);
          setProblem(
            error instanceof SpaceStoreError && space.account !== null
              ? spaceProblem(error, readAccountKey(space.account).provider)
              : error instanceof Error
                ? error.message
                : 'That didn’t work. Try again.',
          );
        },
      )
      .finally(() => setBusy(false));
  };
  return (
    <Sheet label={words.title} onClose={props.onClose}>
      <Text style={styles.title}>{words.title}</Text>
      {words.facts.map(({ icon, text }) => (
        <View key={text} style={styles.fact}>
          <Icon name={icon} size={18} color={color.textIcon} />
          <Text style={[styles.text, styles.grow]}>{text}</Text>
        </View>
      ))}
      <View accessibilityRole="radiogroup" style={styles.choices}>
        {words.choices.map((choice) => {
          const on = choice.keep === keep;
          return (
            <Pressable
              key={choice.keep}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              disabled={busy}
              onPress={() => {
                tick();
                setKeep(choice.keep);
                setProblem(null);
                setAnyway(false);
              }}
              style={({ pressed }) => [
                styles.choice,
                on && styles.choiceOn,
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.grow}>
                <Text style={styles.name}>{choice.name}</Text>
                <Text style={styles.small}>{choice.detail}</Text>
              </View>
              {on && <Icon name="check" size={18} color={color.textHighlight} />}
            </Pressable>
          );
        })}
      </View>
      {problem !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.problem}>
          {problem}
        </Text>
      )}
      <Button
        primary
        label={busy ? 'One moment…' : (chosen?.action ?? 'Leave')}
        disabled={busy}
        onPress={leave}
      />
      <Button label="Cancel" disabled={busy} onPress={props.onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  title: { fontFamily: font.semibold, fontSize: 17, color: color.textHighlight },
  fact: { flexDirection: 'row', gap: 12, paddingVertical: 2 },
  text: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.textSecondary },
  choices: { gap: 2, marginHorizontal: -6 },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 62,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.bar,
  },
  choiceOn: { backgroundColor: color.groundTile },
  pressed: { backgroundColor: color.groundAction },
  name: { fontFamily: font.medium, fontSize: size.body, color: color.textPrimary },
  small: {
    marginTop: 3,
    fontFamily: font.regular,
    fontSize: 12.5,
    lineHeight: 18,
    color: color.textMuted,
  },
  problem: {
    fontFamily: font.regular,
    fontSize: 13.5,
    lineHeight: 19,
    color: color.textHighlight,
  },
});
