/**
 * Flint for Android's Expo config (D-165, docs/05 §8). The development build is its own app
 * (`app.flintnotes.dev`, "Flint (development)") beside the installed one, as the desktop's
 * development build is (D-33); both sync with their own Drive folder (D-161 Q7).
 */
import type { ExpoConfig } from 'expo/config';
import {
  AndroidConfig,
  withAndroidManifest,
  withAndroidStyles,
  withAppBuildGradle,
  withProjectBuildGradle,
  withGradleProperties,
  withMainActivity,
  withStringsXml,
  type ConfigPlugin,
} from 'expo/config-plugins';
import pkg from './package.json';
import { versionCode } from './src/workspace/version-code.ts';

const release = process.env['FLINT_ANDROID_RELEASE'] === '1';
/** The development app's stand-in for Drive (scripts/test-drive.mjs); the released app has none. */
const testDrive = release ? undefined : (process.env['FLINT_TEST_DRIVE'] as string | undefined);

const CMAKE_MARK = '// Flint (D-165): newest CMake';

/**
 * D-165: the build uses the newest CMake installed in the Android SDK. Android's default (3.22.1)
 * brings ninja 1.10, which can't create folders past Windows' 260 characters, and React Native's
 * C++ code nests deep folders under .cxx (found on the first build, 14 Nov 2026; the libraries'
 * own C++ too, 25 Dec 2026). Newer CMake brings ninja 1.12 or later, which follows Windows'
 * long-path setting.
 */
const withNewestCmake: ConfigPlugin = (config) =>
  withProjectBuildGradle(config, (mod) => {
    if (mod.modResults.contents.includes(CMAKE_MARK)) return mod;
    const block = [
      CMAKE_MARK,
      'def flintNewestCmake = { sdk ->',
      "    (new File(sdk, 'cmake').listFiles() ?: [])",
      '        .findAll { it.isDirectory() && it.name ==~ /\\d+\\.\\d+\\.\\d+.*/ }',
      '        .collect { it.name }',
      '        .max { a, b ->',
      "            def x = a.tokenize('.').take(3).collect { it.replaceAll(/\\D.*/, '') as int }",
      "            def y = b.tokenize('.').take(3).collect { it.replaceAll(/\\D.*/, '') as int }",
      '            (0..2).collect { x[it] <=> y[it] }.find { it != 0 } ?: 0',
      '        }',
      '}',
      'subprojects { project ->',
      "    ['com.android.application', 'com.android.library'].each { id ->",
      '        project.plugins.withId(id) {',
      '            def newest = flintNewestCmake(project.android.sdkDirectory)',
      '            if (newest != null) project.android.externalNativeBuild.cmake.version = newest',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
    // Before Expo's root plugin: it configures the modules, and then the version is fixed.
    const root = 'apply plugin: "expo-root-project"';
    if (!mod.modResults.contents.includes(root)) throw new Error(`build.gradle has no ${root}`);
    mod.modResults.contents = mod.modResults.contents.replace(root, () => `${block}\n${root}`);
    return mod;
  });

/** D-165: Android 12 or newer (exact alarms, REM-*, and splash screens work one way from there). */
const withAndroid12: ConfigPlugin = (config) =>
  withGradleProperties(config, (mod) => {
    mod.modResults = mod.modResults.filter(
      (item) => item.type !== 'property' || item.key !== 'android.minSdkVersion',
    );
    mod.modResults.push({ type: 'property', key: 'android.minSdkVersion', value: '31' });
    return mod;
  });

/**
 * Flint is dark from the first frame, whatever the phone's theme: Android's dialogs, the status bar's
 * text and its three buttons, without the light strip Android puts behind them on a light phone.
 */
const withDarkTheme: ConfigPlugin = (config) =>
  withAndroidStyles(config, (mod) => {
    const parent = AndroidConfig.Styles.getAppThemeGroup();
    for (const name of [
      'android:windowLightStatusBar',
      'android:windowLightNavigationBar',
      'android:enforceNavigationBarContrast',
    ])
      mod.modResults = AndroidConfig.Styles.assignStylesValue(mod.modResults, {
        add: true,
        parent,
        name,
        value: 'false',
      });
    const theme = mod.modResults.resources.style?.find(({ $ }) => $.name === parent.name);
    if (!theme) throw new Error('styles.xml has no AppTheme');
    theme.$.parent = 'Theme.AppCompat.NoActionBar';
    return mod;
  });

/**
 * MOB-23: with “Flint quick note” in the app list there are two ways in; Android, asked for the app
 * itself (a notification, a widget, the Play Store's Open), takes the one that says it is INFO.
 */
const withMainEntry: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const entry = main['intent-filter']?.find((filter) =>
      filter.category?.some(({ $ }) => $['android:name'] === 'android.intent.category.LAUNCHER'),
    );
    if (!entry?.category) throw new Error('AndroidManifest.xml has no main entry');
    const name = 'android.intent.category.INFO';
    if (!entry.category.some(({ $ }) => $['android:name'] === name))
      entry.category.push({ $: { 'android:name': name } });
    return mod;
  });

/** MOB-23: both apps can be on one phone, so the development app's quick note says which it is. */
const withQuickName: ConfigPlugin = (config) =>
  release
    ? config
    : withStringsXml(config, (mod) => {
        const item = { $: { name: 'flint_quick_name' }, _: 'Flint quick note (development)' };
        mod.modResults = AndroidConfig.Strings.setStringItem([item], mod.modResults);
        return mod;
      });

/**
 * What Flint was opened for (a share, a notification, a widget) is in its intent. React Native drops
 * one that comes while it starts, and Android gives a Flint it had stopped the very first one again:
 * so the last one is kept, and one from before the stop counts as dealt with (D-230).
 */
const withOwnIntent: ConfigPlugin = (config) =>
  withMainActivity(config, (mod) => {
    const { contents } = mod.modResults;
    const create = '    super.onCreate(null)\n  }\n';
    if (contents.includes('flintTaken')) return mod;
    if (!contents.includes(create)) throw new Error('MainActivity has no onCreate');
    const code = [
      '    if (savedInstanceState != null) {',
      '      intent.putExtra("flintTaken", true)',
      '      intent.removeExtra("flintReminder")',
      '    }',
      '    super.onCreate(null)',
      '  }',
      '',
      '  override fun onNewIntent(intent: android.content.Intent) {',
      '    setIntent(intent)',
      '    super.onNewIntent(intent)',
      '  }',
      '',
    ].join('\n');
    mod.modResults.contents = contents.replace(create, () => code);
    return mod;
  });

/**
 * The released app is signed with Flint's own key, given to the build by the release workflow
 * (docs/05 §8): `FLINT_KEYSTORE` (its file), `FLINT_KEYSTORE_PASSWORD`, `FLINT_KEY_ALIAS`,
 * `FLINT_KEY_PASSWORD`. Without it the build stops: React Native's debug key is public, and an app
 * once installed with it could never be updated to the real one.
 */
const withReleaseKey: ConfigPlugin = (config) =>
  withAppBuildGradle(config, (mod) => {
    if (!release) return mod;
    const { contents } = mod.modResults;
    const configs = '    signingConfigs {\n';
    const debugKey = /(release \{[^}]*?)signingConfig signingConfigs\.debug/;
    if (!contents.includes(configs) || !debugKey.test(contents))
      throw new Error('app/build.gradle has no signing to set');
    const key = [
      '        flint {',
      "            def given = { name -> System.getenv(name) ?: { throw new GradleException(name + ' is not set: the released app needs its own key') }() }",
      "            storeFile file(given('FLINT_KEYSTORE'))",
      "            storePassword given('FLINT_KEYSTORE_PASSWORD')",
      "            keyAlias given('FLINT_KEY_ALIAS')",
      "            keyPassword given('FLINT_KEY_PASSWORD')",
      '        }',
      '',
    ].join('\n');
    mod.modResults.contents = contents
      .replace(configs, () => `${configs}${key}`)
      .replace(debugKey, (_all, before: string) => `${before}signingConfig signingConfigs.flint`);
    return mod;
  });

const config: ExpoConfig = {
  name: release ? 'Flint' : 'Flint (development)',
  slug: 'flint',
  version: pkg.version,
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor: '#0D0E10',
  platforms: ['android'],
  // Drawn from assets/icon/flint-icon-512.svg: its ground and its stone, cut to shape by Android.
  icon: './assets/icon.png',
  android: {
    package: release ? 'app.flintnotes' : 'app.flintnotes.dev',
    versionCode: versionCode(pkg.version),
    // D-165 Q4: nothing reaches Google unless the user syncs it.
    allowBackup: false,
    // Flint needs none of these; libraries ask for them.
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
    ],
    intentFilters: [
      // MOB-03: a target in Android's share sheet for text, links and any file.
      ...['SEND', 'SEND_MULTIPLE'].map((action) => ({
        action,
        category: ['DEFAULT'],
        data: [{ mimeType: '*/*' }],
      })),
      // SPACE-06 (D-227): what flintnotes.app/join opens, as on the PC.
      {
        action: 'VIEW',
        category: ['DEFAULT', 'BROWSABLE'],
        data: [{ scheme: release ? 'flint' : 'flint-dev', host: 'join' }],
      },
      // The invite link itself opens the released app straight away: Android asks
      // flintnotes.app/.well-known/assetlinks.json whether it may.
      ...(release
        ? [
            {
              action: 'VIEW',
              autoVerify: true,
              category: ['DEFAULT', 'BROWSABLE'],
              data: ['/join', '/join/'].map((path) => ({
                scheme: 'https',
                host: 'flintnotes.app',
                path,
              })),
            },
          ]
        : []),
    ],
    adaptiveIcon: {
      backgroundImage: './assets/icon-background.png',
      foregroundImage: './assets/icon-foreground.png',
    },
  },
  extra: {
    driveFolder: release ? 'Flint' : 'Flint (development)',
    /** The address invite links open this app with (SPACE-06). */
    scheme: release ? 'flint' : 'flint-dev',
    ...(testDrive !== undefined && { testDrive }),
  },
};

export default withReleaseKey(
  withQuickName(
    withOwnIntent(withMainEntry(withDarkTheme(withAndroid12(withNewestCmake(config))))),
  ),
);
