#!/bin/bash
# Xcode embeds simulator entitlements during linking. No developer identity,
# certificate, provisioning profile or device build is used by this command.
set -euo pipefail
simulator=${1:?Usage: build-simulator-keychain.sh SIMULATOR_UUID [DERIVED_DATA_PATH]}
derived=${2:-/tmp/gloam-mobile-keychain-build}
mobile_root=$(cd "$(dirname "$0")/.." && pwd)
if [[ ! -d "$mobile_root/ios/Gloam.xcworkspace" ]]; then
  echo 'Generate the iOS project and install pods with Expo first.' >&2
  exit 1
fi
EXPO_NO_DOTENV=1 EXPO_PUBLIC_MONEY_LIVE=0 EXPO_PUBLIC_MONEY_SEND_LIVE=0 \
  xcodebuild -workspace "$mobile_root/ios/Gloam.xcworkspace" -scheme Gloam \
  -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "$derived" \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO \
  "CODE_SIGN_ENTITLEMENTS=$mobile_root/scripts/fixtures/simulator-keychain.entitlements" \
  DEVELOPMENT_TEAM= build
printf 'Simulator app: %s/Build/Products/Debug-iphonesimulator/Gloam.app\n' "$derived"
