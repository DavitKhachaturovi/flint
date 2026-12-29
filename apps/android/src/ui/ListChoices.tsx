import { listToken } from '@flint/core/shorthand';
import { type ReactElement } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { appState } from '../app-state';
import { useFlint } from '../flint';
import { color, duration } from '../theme';
import { moveTargets } from '../workspace/recent-lists';
import { Icon } from './icons';
import { Chip } from './parts';

/** `##` and what is typed after it, at the end of a line. */
export const LIST_TYPED = /(?:^|\s)##([\p{L}\p{N}_.-]*)$/u;

/**
 * CAP-05: the menu of `##`, in capture and in a title: the task lists, last used first, narrowed by
 * what is typed after it; a name that isn't there yet offers a new list. Null while there is no `##`.
 */
export function ListChoices(props: {
  /** The line being typed. */
  readonly line: string;
  /** The line with the chosen list in it. */
  readonly onLine: (line: string) => void;
}): ReactElement | null {
  const { workspace } = useFlint();
  const { line, onLine } = props;
  const typed = LIST_TYPED.exec(line)?.[1];
  if (typed === undefined) return null;
  const wanted = typed.toLowerCase();
  const lists = moveTargets(workspace.listInfos(), appState().recentLists ?? [], '').filter(
    ({ name }) => listToken(name).toLowerCase().includes(wanted),
  );
  // A name that isn't there yet is a new list, and says so before it is saved.
  const fresh =
    typed !== '' &&
    !lists.some(({ name }) => listToken(name).toLowerCase() === wanted) &&
    workspace.nameProblem(typed) === null;
  const choose = (name: string): void =>
    onLine(line.replace(LIST_TYPED, () => ` ##${name} `).trimStart());
  if (lists.length === 0 && !fresh) return null;
  return (
    <Animated.View
      entering={FadeIn.duration(duration.fast)}
      exiting={FadeOut.duration(duration.fast)}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.lists}
      >
        {lists.map(({ id, name }) => (
          <Chip key={id} large text={name} onPress={() => choose(listToken(name))} />
        ))}
        {fresh && (
          <Chip
            large
            text={`New list ${typed}`}
            mark={<Icon name="plus" size={13} color={color.textPrimary} weight={2.2} />}
            onPress={() => choose(typed)}
          />
        )}
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({ lists: { gap: 8 } });
