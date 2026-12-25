import Constants from 'expo-constants';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  allowNotifications,
  canScheduleExact,
  openExactAlarmSettings,
} from '../../modules/flint-reminders';
import { checkDriveFolder, DriveProblem, type DriveFolderCheck } from '../drive';
import { color, font, radius, size } from '../theme';
import { Button, IconButton, Label } from '../ui/parts';

const DRIVE_FOLDER =
  (Constants.expoConfig?.extra?.['driveFolder'] as string | undefined) ?? 'Flint (development)';

/** MOB-08: whether Android lets reminders ring at their minute, and where to allow it. */
function Reminders(): ReactElement {
  const [exact, setExact] = useState(canScheduleExact);
  useEffect(() => {
    const state = AppState.addEventListener('change', () => setExact(canScheduleExact()));
    return () => state.remove();
  }, []);
  return (
    <Card>
      <Text style={styles.body}>{exact ? 'On time' : 'May come late'}</Text>
      <Text style={styles.muted}>
        {exact
          ? 'Reminders ring at their minute, also with Flint closed.'
          : 'Android needs your OK before Flint may ring at an exact minute.'}
      </Text>
      {!exact && (
        <Button label="Allow alarms and reminders" primary onPress={openExactAlarmSettings} />
      )}
      <Button label="Check notifications" onPress={() => void allowNotifications()} />
    </Card>
  );
}

type Check =
  | { readonly state: 'idle' }
  | { readonly state: 'working' }
  | { readonly state: 'done'; readonly result: DriveFolderCheck }
  | { readonly state: 'failed'; readonly message: string };

/** Settings → Sync (MOB-12, MOB-13); in A0 it connects and shows the desktop's folder (R-A1). */
export function Settings(props: { readonly onBack: () => void }): ReactElement {
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const connect = (): void => {
    setCheck({ state: 'working' });
    checkDriveFolder(DRIVE_FOLDER, true)
      .then((result) => setCheck({ state: 'done', result }))
      .catch((error: unknown) =>
        setCheck({
          state: 'failed',
          message:
            error instanceof DriveProblem
              ? error.message
              : error instanceof Error
                ? error.message
                : String(error),
        }),
      );
  };
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
      </View>
      <Text accessibilityRole="header" style={styles.title}>
        Settings
      </Text>
      <Label>Reminders</Label>
      <Reminders />
      <Label>Sync</Label>
      <Card>
        <Text style={styles.body}>Google Drive</Text>
        <Text style={styles.muted}>
          {check.state === 'done'
            ? `Connected as ${check.result.email}`
            : check.state === 'working'
              ? 'Waiting for Google…'
              : check.state === 'failed'
                ? `Couldn't connect to Google Drive (${check.message}).`
                : `Keep chosen lists and notes in step with your PCs, through your own Drive. Folder: My Drive › ${DRIVE_FOLDER}.`}
        </Text>
        {check.state !== 'working' && (
          <Button
            label={check.state === 'done' ? 'Check again' : 'Connect Google Drive'}
            onPress={connect}
            primary={check.state !== 'done'}
          />
        )}
      </Card>
      {check.state === 'done' && (
        <Card>
          <Text style={styles.body}>
            {check.result.folder
              ? `My Drive › ${check.result.folder.name}`
              : `No "${DRIVE_FOLDER}" folder this app can see`}
          </Text>
          {check.result.folder ? (
            <FolderContents result={check.result} />
          ) : (
            <Text style={styles.muted}>
              Either the PC hasn't synced to this folder yet, or Google keeps the PC's files and
              this app's apart (R-A1 failed: docs/06 §7).
            </Text>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

function FolderContents(props: { readonly result: DriveFolderCheck }): ReactElement {
  const { lists, bookkeeping } = props.result;
  return (
    <>
      <Text style={styles.muted}>
        {lists.length === 1 ? '1 list or note' : `${lists.length} lists and notes`} from your PC
        {bookkeeping.length > 0 ? `; sync's files: ${bookkeeping.join(', ')}` : ''}
      </Text>
      {lists.map((name) => (
        <Text key={name} style={styles.item}>
          {name}
        </Text>
      ))}
    </>
  );
}

function Card(props: { readonly children: ReactNode }): ReactElement {
  return <View style={styles.card}>{props.children}</View>;
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingBottom: 40, gap: 12 },
  header: { flexDirection: 'row', marginHorizontal: -16, paddingTop: 10 },
  title: {
    marginBottom: 8,
    fontFamily: font.bold,
    fontSize: size.title,
    letterSpacing: -0.7,
    color: color.textHighlight,
  },
  body: { fontFamily: font.regular, fontSize: size.body, color: color.textBody },
  muted: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.textMuted },
  item: { fontFamily: font.regular, fontSize: 15, color: color.textBody, paddingVertical: 6 },
  card: {
    marginBottom: 8,
    padding: 16,
    gap: 10,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: color.edgeCard,
    backgroundColor: color.groundCard,
  },
});
