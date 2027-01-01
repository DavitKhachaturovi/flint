import { listToken } from '@flint/core/shorthand';
import { type ReactElement } from 'react';

import { appState } from '../app-state';
import { useFlint } from '../flint';
import { color } from '../theme';
import type { Picked } from '../workspace/picked';
import { moveTargets } from '../workspace/recent-lists';
import { ChoiceRow } from './ChoiceRow';
import { Icon } from './icons';
import { Chip } from './parts';
import { SpaceLetter } from './SpaceLetter';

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
  /** Which one it is: two spaces may each have one of that name (SPACE-04). */
  readonly onPick: (picked: Picked) => void;
  /** In a page rather than a sheet: as wide as the screen, its first choice this far in. */
  readonly lead?: number;
}): ReactElement | null {
  const { workspace } = useFlint();
  const { line, onLine } = props;
  const typed = LIST_TYPED.exec(line)?.[1];
  if (typed === undefined) return null;
  const wanted = typed.toLowerCase();
  const lists = moveTargets(workspace.listInfos(), appState().recentLists ?? [], '').filter(
    ({ name }) => listToken(name).toLowerCase().includes(wanted),
  );
  // The very name first (it is the one that is used), then what starts with it, then the rest.
  const rank = ({ name }: { readonly name: string }): number => {
    const token = listToken(name).toLowerCase();
    return token === wanted ? 0 : token.startsWith(wanted) ? 1 : 2;
  };
  const best = [0, 1, 2].flatMap((at) => lists.filter((list) => rank(list) === at));
  // A name that isn't there yet is a new list, and says so before it is saved.
  const fresh =
    typed !== '' &&
    !lists.some(({ name }) => listToken(name).toLowerCase() === wanted) &&
    workspace.nameProblem(typed) === null;
  const choose = (name: string, id: string | null): void => {
    props.onPick({ id, token: name });
    onLine(line.replace(LIST_TYPED, () => ` ##${name} `).trimStart());
  };
  if (lists.length === 0 && !fresh) return null;
  // The new list never waits behind a long row of others.
  const place = Math.min(2, best.length);
  const chip = ({ id, name, space }: (typeof best)[number]): ReactElement => (
    <Chip
      key={id}
      large
      text={name}
      label={space ? `${name}, in ${space.name}` : name}
      {...(space && { mark: <SpaceLetter name={space.name} /> })}
      onPress={() => choose(listToken(name), id)}
    />
  );
  return (
    <ChoiceRow
      start={wanted}
      {...(props.lead !== undefined && {
        bleed: 0,
        lead: props.lead,
        ground: color.groundWindow,
      })}
    >
      {best.slice(0, place).map(chip)}
      {fresh && (
        <Chip
          large
          text={`New list ${typed}`}
          mark={<Icon name="plus" size={13} color={color.textPrimary} weight={2.2} />}
          onPress={() => choose(typed, null)}
        />
      )}
      {best.slice(place).map(chip)}
    </ChoiceRow>
  );
}
