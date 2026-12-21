#!/usr/bin/env bash
# The App Store build of trade.gloam.app, signed by the Gloam Labs team: an archive
# and an .ipa ready for App Store Connect. It never uploads. Sending the .ipa is its
# own step, taken on purpose (Transporter, or xcrun altool --upload-app).
#
#   GLOAM_TEAM=ABCDE12345 GLOAM_BUILD=2 bash scripts/ios-store-build.sh
#
# GLOAM_TEAM is the organization team's ID (developer.apple.com > Membership).
# GLOAM_BUILD must be higher than any build uploaded before.
set -euo pipefail

TEAM="${GLOAM_TEAM:?Set GLOAM_TEAM to the Gloam Labs Apple team ID}"
BUILD="${GLOAM_BUILD:?Set GLOAM_BUILD to a build number higher than the last upload}"
[[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || { echo "GLOAM_TEAM is not a team ID: $TEAM" >&2; exit 1; }
[[ "$TEAM" != 7X6V3QVMKQ ]] || { echo "7X6V3QVMKQ is the personal team, which can't sign for the App Store." >&2; exit 1; }
[[ "$BUILD" =~ ^[1-9][0-9]*$ ]] || { echo "GLOAM_BUILD must be a whole number: $BUILD" >&2; exit 1; }

MOBILE="$(cd "$(dirname "$0")/.." && pwd)"
SHA="$(git -C "$MOBILE" rev-parse --short HEAD)"
if [[ -n "$(git -C "$MOBILE" status --porcelain -- .)" ]]; then
  echo "Commit first: a store build is made from a commit, so it can be found again." >&2
  exit 1
fi
OUT="${GLOAM_OUT:-$HOME/Documents/Gloam/store-builds/$SHA-$BUILD}"
mkdir -p "$OUT"

# Real money on the listed mainnets. Stellar is testnet only and stays out; no developer screens.
# Apple sign-in, passkeys and Live Activities stay on: the paid team signs their entitlements.
# GLOAM_DEVICE_RELEASE turns remote updates off, and app.config.js refuses to build without
# both money flags and the public wallet IDs (read from .env.local by Expo, never printed here).
export EXPO_PUBLIC_MONEY_LIVE=1 EXPO_PUBLIC_MONEY_SEND_LIVE=1 EXPO_PUBLIC_STELLAR_TESTNET=0 EXPO_PUBLIC_DEV_TOOLS=0
export GLOAM_DEVICE_RELEASE=1 GLOAM_PERSONAL_TEAM=0
unset EXPO_PUBLIC_APPLE_SIGN_IN EXPO_PUBLIC_PASSKEYS EXPO_PUBLIC_LIVE_ACTIVITIES
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

# ios/ is generated, not committed: make it again from app.json so every permission text,
# entitlement and plugin in the config is in the binary.
cd "$MOBILE"
npx expo prebuild --platform ios --clean 2>&1 | tee "$OUT/prebuild.log" | tail -3
cd "$MOBILE/ios"
# Expo names the project after the app ("Gloam Wallet" gives GloamWallet).
APPDIR="$(basename "$(ls -d *.xcworkspace | head -1)" .xcworkspace)"
for plist in "$APPDIR/Info.plist" ExpoWidgetsTarget/Info.plist; do
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD" "$plist"
done
need() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" >/dev/null 2>&1 || { echo "Missing $2 in $1" >&2; exit 1; }; }
need "$APPDIR/Info.plist" NSCameraUsageDescription
need "$APPDIR/Info.plist" NSFaceIDUsageDescription
[[ "$(/usr/libexec/PlistBuddy -c 'Print :EXUpdatesEnabled' "$APPDIR/Supporting/Expo.plist")" == false ]] || { echo "Remote updates are still on." >&2; exit 1; }

xcodebuild -workspace "$APPDIR.xcworkspace" -scheme "$APPDIR" -configuration Release \
  -destination generic/platform=iOS -archivePath "$OUT/Gloam.xcarchive" \
  -allowProvisioningUpdates DEVELOPMENT_TEAM="$TEAM" CURRENT_PROJECT_VERSION="$BUILD" \
  archive | tee "$OUT/archive.log" | grep -E "error:|ARCHIVE (SUCCEEDED|FAILED)" || true
[[ -d "$OUT/Gloam.xcarchive" ]] || { echo "Archive failed: $OUT/archive.log" >&2; exit 1; }

cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST

xcodebuild -exportArchive -archivePath "$OUT/Gloam.xcarchive" -exportPath "$OUT" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" -allowProvisioningUpdates \
  | tee "$OUT/export.log" | grep -E "error:|EXPORT (SUCCEEDED|FAILED)" || true
IPA="$(ls "$OUT"/*.ipa 2>/dev/null | head -1)"
[[ -n "$IPA" ]] || { echo "Export failed: $OUT/export.log" >&2; exit 1; }

# What went in, checked from the binary itself.
APP="$(ls -d "$OUT/Gloam.xcarchive/Products/Applications/"*.app | head -1)"
echo "Version $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist")), team $TEAM, commit $SHA"
codesign -d --entitlements :- "$APP" 2>/dev/null | grep -E -A1 "aps-environment|application-groups|associated-domains|applesignin" | grep -E "<key>|<string>" | sed 's/^[[:space:]]*/  /'
echo "Ready to upload: $IPA"
