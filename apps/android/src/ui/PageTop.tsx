import { type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { color, duration, font, radius, shadow, size } from '../theme';
import { EditBar } from './EditBar';
import { Icon } from './icons';
import { SpaceLetter } from './SpaceLetter';

/** The top of Lists and Notes (MOB-01, MOB-18): the name, its buttons, the search field. */
export function PageTop(props: {
  readonly title: string;
  /** SPACE-11: the title is the space shown (null: your own), and a tap on it opens the others. */
  readonly space?: { readonly name: string | null; readonly onPress: () => void } | undefined;
  /** Between the title and the search field. */
  readonly under?: ReactNode;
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
          {props.space ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${props.title}: ${props.space.name ?? 'Personal'}. Choose a space`}
              onPress={props.space.onPress}
              style={({ pressed }) => [styles.space, pressed && styles.dim]}
            >
              {/* The space changes in place: its letter and name take over from the last one's. */}
              <Animated.View
                key={props.space.name ?? ''}
                entering={FadeIn.duration(duration.base)}
                style={styles.spaceName}
              >
                <SpaceLetter name={props.space.name} size="title" />
                <Text numberOfLines={1} style={[styles.title, styles.shrink]}>
                  {props.space.name ?? 'Personal'}
                </Text>
              </Animated.View>
              <Icon name="down" size={17} color={color.textMuted} weight={2.4} />
            </Pressable>
          ) : (
            <Text accessibilityRole="header" style={styles.title}>
              {props.title}
            </Text>
          )}
          <View style={styles.tools}>{props.children}</View>
        </View>
      )}
      {props.under}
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
  space: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  spaceName: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 11 },
  shrink: { flexShrink: 1 },
  dim: { opacity: 0.6 },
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
