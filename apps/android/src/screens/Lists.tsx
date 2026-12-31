import { type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFlint } from '../flint';
import { EditButton } from '../ui/EditBar';
import { ListLines, type GroupSummary } from '../ui/ListLines';
import { PageTop } from '../ui/PageTop';
import { IconButton } from '../ui/parts';
import { idsOf, onlyKind } from '../workspace/notes-view';
import type { ListsSort, ListSummary } from '../workspace/views';
import { SpaceLine, useSpaceName } from './Spaces';
import { SyncButton } from './Sync';

/** MOB-01, MOB-18: the task lists of the PC's sidebar as a screen. */
export function Lists(props: {
  readonly sort: ListsSort;
  readonly onSort: () => void;
  readonly onSearch: () => void;
  readonly onSync: () => void;
  /** The switcher (SPACE-11). */
  readonly onSpaces: () => void;
  /** The space shown ended: what happens to it (SPACE-08). */
  readonly notice: ReactNode;
  readonly onSpace: (id: string) => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
  /** The lists marked in the edit mode (MOB-19); null while not editing. */
  readonly selected: ReadonlySet<string> | null;
  readonly onSelect: (ids: ReadonlySet<string> | null) => void;
}): ReactElement {
  const { workspace, space } = useFlint();
  const name = useSpaceName();
  const { sort, selected, onSelect } = props;
  const all = idsOf(onlyKind(workspace.listsView(sort, space), 'tasks'));
  return (
    <View style={styles.screen}>
      <PageTop
        title="Lists"
        space={{ name, onPress: props.onSpaces }}
        under={
          <>
            <SpaceLine onPress={props.onSpace} />
            {props.notice}
          </>
        }
        onSearch={props.onSearch}
        editing={
          selected && {
            count: selected.size,
            onEnd: () => onSelect(null),
            onAll: () => onSelect(new Set(all)),
          }
        }
      >
        {/* (A space says how it is under its name.) */}
        {name === null && <SyncButton onPress={props.onSync} />}
        <IconButton icon="sort" label="Sort lists" on={sort !== 'manual'} onPress={props.onSort} />
        {all.length > 0 && <EditButton onPress={() => onSelect(new Set())} />}
      </PageTop>
      <ListLines
        key={space}
        kind="tasks"
        sort={sort}
        selected={selected}
        onSelect={onSelect}
        onOpen={props.onOpen}
        onMenu={props.onMenu}
        onGroupMenu={props.onGroupMenu}
        empty="No lists yet. Tap + for one, or write ##name while capturing."
      />
    </View>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
