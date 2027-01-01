import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { quickCapture } from '../../modules/flint-widgets';
import { useFlint } from '../flint';
import Animated, { FadeIn } from 'react-native-reanimated';
import { color, duration, font } from '../theme';
import { Icon } from '../ui/icons';
import { Button, IconButton, Switch } from '../ui/parts';
import { Card, pageStyles, Row } from './Settings';

function Page(props: {
  readonly title: string;
  readonly lead: string;
  readonly onBack: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <ScrollView contentContainerStyle={pageStyles.page} showsVerticalScrollIndicator={false}>
      <View style={pageStyles.header}>
        <IconButton icon="back" label="Back" size={22} onPress={props.onBack} />
      </View>
      <Text accessibilityRole="header" style={pageStyles.title}>
        {props.title}
      </Text>
      <Text style={pageStyles.lead}>{props.lead}</Text>
      {props.children}
    </ScrollView>
  );
}

/** Add, or that it is there: asked again, Android would say nothing. */
function Place(props: { readonly there: boolean; readonly onAdd: () => void }): ReactElement {
  if (!props.there) return <Button size="small" label="Add" onPress={props.onAdd} />;
  return (
    <Animated.View entering={FadeIn.duration(duration.state)} style={styles.there}>
      <Icon name="check" size={16} color={color.textSecondary} />
      <Text style={styles.thereText}>Added</Text>
    </Animated.View>
  );
}

/** MOB-23 (mockup 26): every way to the small window to write in, each with what to do for it. */
export function QuickCapture(props: {
  readonly onButton: () => void;
  readonly onBack: () => void;
}): ReactElement {
  const { say } = useFlint();
  const [locked, setLocked] = useState(quickCapture.mayWriteLocked);
  const look = (): { tile: boolean; bar: boolean } => ({
    tile: quickCapture.hasTile(),
    bar: quickCapture.hasBar(),
  });
  const [there, setThere] = useState(look);
  // Android asks in a window of its own; the tile or the bar may also be taken away elsewhere.
  useEffect(() => {
    const state = AppState.addEventListener('change', () => setThere(look()));
    const focus = AppState.addEventListener('focus', () => setThere(look()));
    return () => {
      state.remove();
      focus.remove();
    };
  }, []);
  const addTile = (): void =>
    void quickCapture.addTile().then(
      (asked) => {
        setThere(look());
        if (!asked)
          say(`Swipe down twice from the top, tap the pencil, and drag “${quickCapture.name}” in`);
      },
      () => say('The tile couldn’t be added'),
    );
  const addBar = (): void => {
    if (!quickCapture.addBar())
      say('Hold an empty place on the home screen, tap Widgets, and choose Flint');
  };
  return (
    <Page
      title="Quick capture"
      lead="A small window to write a task or a note in, over whatever you are doing."
      onBack={props.onBack}
    >
      <Card label="Ways to open it">
        <Row
          first
          icon="phone"
          title={quickCapture.samsung ? 'Side button' : 'A button or gesture'}
          detail={
            quickCapture.samsung
              ? 'Press twice. Three steps in Samsung’s settings, shown here.'
              : 'If your phone lets you choose what one opens.'
          }
          onPress={props.onButton}
        />
        <Row
          icon="tile"
          title="Quick Settings tile"
          detail={
            locked
              ? 'Swipe down from the top, tap Flint. It opens on the lock screen too.'
              : 'Swipe down from the top, tap Flint. A locked phone asks to be unlocked first.'
          }
        >
          <Place there={there.tile} onAdd={addTile} />
        </Row>
        <Row icon="plus" title="Home screen" detail="The write bar, or hold Flint’s icon.">
          <Place there={there.bar} onAdd={addBar} />
        </Row>
      </Card>
      <Card label="On the lock screen">
        <Row
          first
          icon="lock"
          title="Write without unlocking"
          detail={`${quickCapture.samsung ? 'From the Quick Settings tile. ' : ''}Only an empty field. Your lists stay closed until you unlock.`}
        >
          <Switch
            label="Write without unlocking"
            on={locked}
            onChange={(on) => {
              setLocked(on);
              quickCapture.setMayWriteLocked(on);
            }}
          />
        </Row>
      </Card>
    </Page>
  );
}

const STEPS = quickCapture.samsung
  ? [
      'Open the side button’s page, below. It is in Advanced features, Side button, Double press.',
      `Choose Apps, tap the wheel beside it, and pick “${quickCapture.name}”. It is there in Flint’s place.`,
    ]
  : [
      'Look in your phone’s settings for its button or gesture: on a Pixel it is Gestures, Quick Tap.',
      `Have it open an app, and choose “${quickCapture.name}”.`,
    ];

/** What Flint can't do itself: no app may change what a phone's button opens. */
export function QuickButton(props: { readonly onBack: () => void }): ReactElement {
  const [listed, setListed] = useState(quickCapture.isListed);
  return (
    <Page
      title={quickCapture.samsung ? 'Side button' : 'A button or gesture'}
      lead="Only you can change what your phone’s button opens, once, in the phone’s own settings."
      onBack={props.onBack}
    >
      <Card label="Three steps">
        <Row
          first
          mark={<Text style={styles.step}>1</Text>}
          title={`Show “${quickCapture.name}” as an app`}
          detail="A second icon beside Flint’s, for the button to open."
        >
          <Switch
            label={`Show “${quickCapture.name}” as an app`}
            on={listed}
            onChange={(on) => {
              setListed(on);
              quickCapture.setListed(on);
            }}
          />
        </Row>
        {STEPS.map((step, index) => (
          <Row key={step} mark={<Text style={styles.step}>{index + 2}</Text>} title={step} />
        ))}
        <View style={styles.button}>
          <Button
            label={
              quickCapture.samsung ? 'Open the side button’s page' : 'Open the phone’s settings'
            }
            primary
            disabled={!listed}
            onPress={quickCapture.openButtonSettings}
          />
        </View>
      </Card>
      {quickCapture.samsung && (
        <Card label="Also on the lock screen">
          <Row
            first
            icon="lock"
            title="One of its two corner icons"
            detail={`Hold the lock screen, tap a corner’s icon, and choose “${quickCapture.name}”. Samsung asks for an unlock first, here and with the side button. The Quick Settings tile opens without one.`}
          />
        </Card>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  there: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38 },
  thereText: { fontFamily: font.regular, fontSize: 14, color: color.textSecondary },
  step: {
    width: 20,
    textAlign: 'center',
    fontFamily: font.mono,
    fontSize: 14,
    color: color.accent,
  },
  button: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 16 },
});
