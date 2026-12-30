#!/bin/sh
# Builds the released app, Flint for Android (D-165, docs/05 §8), from a clean native project, signed
# with the key in FLINT_KEYSTORE (app.config.ts names the others), and looks at what came out before
# anyone else does. Run by the workflows on Linux: sh apps/android/scripts/build-release.sh <folder>
set -eu
out=$(mkdir -p "$1" && cd "$1" && pwd)
app=$(cd "$(dirname "$0")/.." && pwd)
version=$(node -p "require('$app/package.json').version")
export FLINT_ANDROID_RELEASE=1 CI=1
unset FLINT_TEST_DRIVE || true

cd "$app"
node ../../node_modules/expo/bin/cli prebuild --platform android --no-install --clean
cd android
# arm64: every phone with Android 12 that Flint is for; one processor keeps the download small.
sh ./gradlew app:assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon --console=plain
apk="$out/Flint-Android-$version.apk"
cp app/build/outputs/apk/release/app-release.apk "$apk"

fail() { echo "::error::$1"; exit 1; }
tools=$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)
badging=$("${tools}aapt2" dump badging "$apk")
code=$(node -e "import('$app/src/workspace/version-code.ts').then(({ versionCode }) => console.log(versionCode('$version')))")
echo "$badging" | grep -q "^package: name='app.flintnotes' versionCode='$code' versionName='$version'" ||
  fail "not app.flintnotes $version ($code): $(echo "$badging" | head -1)"
echo "$badging" | grep -q '^application-debuggable' && fail 'the app can be debugged'

# Signed, with the key every release has: another one could never update an installed Flint.
"${tools}apksigner" verify --print-certs "$apk" > "$out/certificate.txt"
# "Signer #1 certificate…" or "V2 Signer: certificate…", by the tool's version; one key in all.
sha1=$(sed -n 's/^.*Signer.* certificate SHA-1 digest: //p' "$out/certificate.txt" | sort -u)
echo "$sha1" | grep -qxE '[0-9a-f]{40}' && [ "$(echo "$sha1" | wc -l)" -eq 1 ] ||
  fail "can't tell the key it is signed with: $(cat "$out/certificate.txt")"
known="$app/release-key.sha1"
if [ -n "${FLINT_CHECK_KEY:-}" ]; then
  [ -f "$known" ] || fail 'apps/android/release-key.sha1 is missing'
  [ "$sha1" = "$(tr -d ' :\r\n' < "$known" | tr 'A-F' 'a-f')" ] || fail "signed with another key: $sha1"
fi

# Only what Flint needs, and nothing of the tests.
"${tools}aapt2" dump permissions "$apk" | sed -n "s/^uses-permission: name='\(.*\)'$/\1/p" |
  grep -v 'DYNAMIC_RECEIVER_NOT_EXPORTED' | sort > "$out/permissions.txt"
sort > "$out/expected.txt" <<'P'
android.permission.ACCESS_NETWORK_STATE
android.permission.FOREGROUND_SERVICE
android.permission.INTERNET
android.permission.POST_NOTIFICATIONS
android.permission.RECEIVE_BOOT_COMPLETED
android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
android.permission.SCHEDULE_EXACT_ALARM
android.permission.USE_BIOMETRIC
android.permission.VIBRATE
android.permission.WAKE_LOCK
P
diff "$out/expected.txt" "$out/permissions.txt" || fail 'the permissions changed (see above)'
unzip -p "$apk" assets/app.config | grep -q testDrive && fail 'a test address is in the app'
rm "$out/expected.txt" "$out/permissions.txt" "$out/certificate.txt"
echo "Built $apk (key $sha1)"
