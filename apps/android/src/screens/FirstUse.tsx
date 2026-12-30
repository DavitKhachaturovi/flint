import { useEffect, useState, type ReactElement } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';
import icon from '../../assets/icon.png';
import { color, font, radius, shadow } from '../theme';
import { Icon, type IconName } from '../ui/icons';
import { useFlint } from '../flint';
import { stateLine } from '../sync/words';
import { Button } from '../ui/parts';
import { ConnectSheet } from './Sync';

const POINTS: readonly { readonly icon: IconName; readonly text: string }[] = [
  {
    icon: 'phone',
    text: 'Your notes are kept inside Flint on this phone. Uninstalling Flint deletes what isn’t synced or exported.',
  },
  {
    icon: 'cloud',
    text: 'Sync with Flint on your PCs through your own Google Drive or OneDrive. Only what you choose goes there; there is no Flint server.',
  },
  { icon: 'bell', text: 'Reminders arrive as notifications. Android will ask once.' },
];

/** MOB-12: the first start: what Flint keeps, and where. */
export function FirstUse(props: { readonly onStart: () => void }): ReactElement {
  const insets = useSafeAreaInsets();
  const { syncView } = useFlint();
  const waiting = syncView.phase === 'signing-in';
  const [asking, setAsking] = useState(false);
  // Connected: What should sync? comes over the app's first screen.
  const { onStart } = props;
  useEffect(() => {
    if (syncView.email !== null) onStart();
  }, [syncView.email, onStart]);
  return (
    <View style={[StyleSheet.absoluteFill, styles.ground]}>
      <ScrollView
        contentContainerStyle={[
          styles.page,
          {
            paddingTop: Math.max(90, insets.top + 40),
            paddingBottom: Math.max(34, insets.bottom + 10),
          },
        ]}
      >
        <View style={styles.icon}>
          <Image accessibilityIgnoresInvertColors source={icon} style={styles.picture} />
        </View>
        <Text accessibilityRole="header" style={styles.title}>
          Write it down <Text style={styles.strong}>before it’s gone.</Text>
        </Text>
        <Text style={styles.lead}>Flint on your phone: capture, Today, your lists and notes.</Text>
        <View style={styles.points}>
          {POINTS.map((point) => (
            <View key={point.icon} style={styles.point}>
              <View style={styles.tile}>
                <Icon name={point.icon} size={17} color={color.textHeadingSoft} />
              </View>
              <Text style={styles.text}>{point.text}</Text>
            </View>
          ))}
        </View>
        <View style={styles.grow} />
        {syncView.connectError !== null && (
          <Text style={styles.problem}>{syncView.connectError}</Text>
        )}
        <View style={styles.buttons}>
          <Button
            primary
            size="large"
            label={waiting ? stateLine(syncView, 0) : 'Set up sync'}
            disabled={waiting}
            onPress={() => setAsking(true)}
          />
          <Button size="large" label="Start without sync" disabled={waiting} onPress={onStart} />
        </View>
      </ScrollView>
      {asking && <ConnectSheet onClose={() => setAsking(false)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  ground: { backgroundColor: color.groundWindow },
  page: { flexGrow: 1, paddingHorizontal: 24 },
  icon: {
    width: 64,
    height: 64,
    borderRadius: radius.card,
    boxShadow: shadow.icon,
  },
  picture: { width: 64, height: 64, borderRadius: radius.card },
  title: {
    marginTop: 28,
    fontFamily: font.bold,
    fontSize: 32,
    lineHeight: 36.8,
    letterSpacing: -0.96,
    color: color.textHeadingSoft,
  },
  strong: { color: color.textHighlight },
  lead: {
    marginTop: 12,
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 24,
    color: color.textSecondary,
  },
  points: { marginTop: 36, marginBottom: 32, gap: 20 },
  point: { flexDirection: 'row', gap: 14 },
  tile: {
    width: 34,
    height: 34,
    borderRadius: radius.button,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: color.edgeFloat,
    backgroundColor: color.groundTile,
  },
  text: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 22.5,
    color: color.textIcon,
  },
  grow: { flex: 1 },
  buttons: { gap: 10 },
  problem: {
    marginBottom: 12,
    fontFamily: font.regular,
    fontSize: 14,
    lineHeight: 20,
    color: color.textPrimary,
  },
});
