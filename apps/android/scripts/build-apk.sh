#!/bin/sh
# Builds Flint for Android (development) as one APK that runs on its own: the JavaScript is inside,
# no cable or bundler needed (D-165, docs/05 §8). Signed with React Native's debug key, so it
# installs over the development build. Run in Git Bash: sh apps/android/scripts/build-apk.sh
# Processors: arm64-v8a (phones); ABIS=arm64-v8a,x86_64 adds the emulator's.
set -e
app=$(cd "$(dirname "$0")/.." >/dev/null 2>&1; pwd -W 2>/dev/null || pwd)
export JAVA_HOME="${JAVA_HOME_ANDROID:-$PROGRAMFILES/Android/Android Studio/jbr}"
export ANDROID_HOME="${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}"
# Java makes a socket file for itself in the temp folder; a long or redirected one breaks it.
export JAVA_TOOL_OPTIONS="-Djdk.net.unixdomain.tmpdir=$(cd ~ >/dev/null 2>&1; pwd -W 2>/dev/null || pwd)"
cd "$app" >/dev/null 2>&1 || true
CI=1 node ../../node_modules/expo/bin/cli prebuild --platform android --no-install </dev/null
echo "sdk.dir=$(echo "$ANDROID_HOME" | tr '\\' '/')" > android/local.properties
cd android >/dev/null 2>&1 || true
sh ./gradlew app:assembleRelease "-PreactNativeArchitectures=${ABIS:-arm64-v8a}" --no-daemon --max-workers=2 --console=plain
echo "Built: $app/android/app/build/outputs/apk/release/app-release.apk"
