import { type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, font, radius, shadow, size } from '../theme';
import { EditBar } from './EditBar';
import { Icon } from './icons';

/** The top of Lists and Notes (MOB-01, MOB-18): the name, its buttons, the search field. */
export function PageTop(props: {
  readonly title: string;
  readonly onSearch: () => void;
  /** In its place while editing (MOB-19). */
  readonly editing?: ComponentProps<typeof EditBar> | null;
  /** The buttons. */
  readonly children: ReactNode;
}): ReactElement {
  return (
    <>
      {props.editing ? (
        <EditBar {...props.editing} style={styles.edit} />
      ) : (
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {props.title}
          </Text>
          <View style={styles.tools}>{props.children}</View>
        </View>
      )}
      <Pressable
        accessibilityRole="search"
        accessibilityLabel="Search lists, notes and tasks"
        onPress={props.onSearch}
        style={({ pressed }) => [styles.search, pressed && styles.pressed]}
      >
        <Icon name="search" size={19} color={color.textMuted} />
        <Text style={styles.searchText}>Search lists, notes and tasks</Text>
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 20,
    paddingBottom: 10,
    paddingLeft: 20,
    paddingRight: 8,
  },
  tools: { flexDirection: 'row' },
  // As high as the header, so that nothing under it moves.
  edit: { paddingTop: 20, paddingBottom: 10 },
  title: {
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 48,
    marginHorizontal: 16,
    marginBottom: 15,
    paddingHorizontal: 16,
    borderRadius: radius.bar,
    backgroundColor: color.groundCard,
    boxShadow: shadow.ring,
  },
  searchText: { fontFamily: font.regular, fontSize: 15.5, color: color.textMuted },
  pressed: { backgroundColor: color.groundHover },
});
