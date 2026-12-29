import { type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFlint } from '../flint';
import { ListLines, type GroupSummary } from '../ui/ListLines';
import { PageTop } from '../ui/PageTop';
import { Button, IconButton } from '../ui/parts';
import type { ListsSort, ListSummary } from '../workspace/views';
import { SyncButton } from './Sync';

/** MOB-01, MOB-18: the task lists of the PC's sidebar as a screen, then Settings and Trash. */
export function Lists(props: {
  readonly sort: ListsSort;
  readonly onSort: () => void;
  readonly onSearch: () => void;
  readonly onSync: () => void;
  readonly onOpen: (list: ListSummary) => void;
  readonly onMenu: (list: ListSummary, group: string | null) => void;
  readonly onGroupMenu: (group: GroupSummary) => void;
  readonly onNew: () => void;
  readonly onSettings: () => void;
  readonly onTrash: () => void;
}): ReactElement {
  const { workspace } = useFlint();
  const { sort } = props;
  return (
    <View style={styles.screen}>
      <PageTop title="Lists" onSearch={props.onSearch}>
        <SyncButton onPress={props.onSync} />
        <IconButton icon="plus" label="New list or note" size={22} onPress={props.onNew} />
        <IconButton icon="sort" label="Sort lists" on={sort !== 'manual'} onPress={props.onSort} />
      </PageTop>
      <ListLines
        kind="tasks"
        sort={sort}
        onOpen={props.onOpen}
        onMenu={props.onMenu}
        onGroupMenu={props.onGroupMenu}
        empty="No lists yet. Tap + for one, or write ##name while capturing."
      />
      <View style={styles.foot}>
        <View style={styles.grow}>
          <Button label="Settings" icon="settings" onPress={props.onSettings} />
        </View>
        <View style={styles.grow}>
          <Button
            label="Trash"
            icon="trash"
            count={workspace.listsView().trash}
            onPress={props.onTrash}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1 },
  foot: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
});
