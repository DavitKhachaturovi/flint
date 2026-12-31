import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';
import { App } from './src/App';
// Android may start the code for a sync alone, with no screen (MOB-13).
import './src/sync/background';
// Or for what was ticked or written on the home screen (MOB-22, MOB-23).
import './src/widgets';

// Development only: no message covers the app; all of them are in `adb logcat -s ReactNativeJS`.
// (Expo sends the editor's first props to its web view as that is being made and says so loudly
// when it is too early; the web view has them from its start anyway.)
LogBox.ignoreAllLogs();

registerRootComponent(App);
