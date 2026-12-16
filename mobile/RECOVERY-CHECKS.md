# Repeatable payment recovery checks

Use a development build and isolated fixtures. These checks do not submit a
transaction, contact an RPC, use a wallet key or validate the real relay. They
exercise the production payment journal with a public fixture key and simulated
chain responses. Keep money flags off and disable dotenv loading.

## Run locally

From `mobile/`, with Node 24 available:

```sh
EXPO_NO_DOTENV=1 EXPO_PUBLIC_MONEY_LIVE=0 EXPO_PUBLIC_MONEY_SEND_LIVE=0 \
  node_modules/.bin/expo start --localhost --port 8081
```

Reuse this server for both simulators. For Android, generate/build using Expo
(never edit the generated native directory):

```sh
EXPO_NO_DOTENV=1 EXPO_PUBLIC_MONEY_LIVE=0 EXPO_PUBLIC_MONEY_SEND_LIVE=0 \
  node_modules/.bin/expo run:android --device emulator-5554 --no-bundler
adb reverse tcp:8081 tcp:8081
```

If the CLI opens a LAN address while Metro is bound to localhost, open
`gloam://?__expo_url=http%3A%2F%2F127.0.0.1%3A8081` once to select the local
server. After the app has loaded, open the fixture route separately.

## Cold process restart

Open `gloam://dev-payment-journal` in the development app. On Android:

```sh
adb shell am start -W -a android.intent.action.VIEW \
  -d gloam://dev-payment-journal trade.gloam.app
```

Wait for **STAGE 1 SAVED**. It saves four encrypted pages and simulates a landed
first part whose reply was lost. Record the app PID and screenshot, then force
stop the app (not just reload JavaScript):

```sh
adb shell pidof trade.gloam.app
adb shell am force-stop trade.gloam.app
adb shell pidof trade.gloam.app
adb shell am start -W -a android.intent.action.VIEW \
  -d gloam://dev-payment-journal trade.gloam.app
adb shell pidof trade.gloam.app
```

The stopped process must be absent and the new PID different. Wait for **PASS —
COLD RESTART RECOVERY**: two simulated transfers, zero duplicates, finalization
and private messages finished. On iOS use `xcrun simctl openurl`, `terminate`
and `launch` with the test simulator UUID and `trade.gloam.app`.

The restart fixture deliberately persists under
`gloam.dev-payment-journal.restart.v2:`. A completed fixture will show PASS on
later launches; that alone is not evidence of a fresh cold-restart run. Use a
fresh simulator or a new explicitly test-only namespace for another initial
stage. Never clear generic app storage or wallet data to reset it.

## Failure cases

Open `gloam://dev-payment-failures`. Wait for **PASS — 8 recovery checks**:

- Unsubmitted cancellation survives reopening the store.
- An account switch during backup prevents dispatch.
- Backup and storage failures prevent dispatch (two separate checks).
- A lost reply without a transaction hash remains reserved and cannot cancel.
- Retrying a private message never pays the part again.
- A missing key refuses to open the saved payment without replacing it.
- A missing encrypted page refuses to open the journal.

Each run creates a random prefix under `gloam.dev-payment-failures.v1:` and
cleans up only keys it wrote. The route runs once per JavaScript process; restart
to rerun. The shared harness also runs on Node via
`tsx --tsconfig tsconfig.json scripts/selftest-payment-failures.mts`; that
desktop run additionally asserts cleanup leaves unrelated storage untouched.

Both routes redirect in release builds. These checks do not cover real
account-switch UI, biometric approval, real backup, relay/chain transactions,
proof timing or physical-device memory pressure.

## Native secure-key restart

`gloam://dev-keychain-restart` uses the same native key adapter as the notes
store, with two separate test services (`gloam.dev-keychain-restart.v1.a` and
`.b`) and known public bytes. It never calls the production key store or lists
keychain entries. The fixture journal uses `gloam.dev-keychain-restart.v1:`.

Wait for **STAGE 1 SAVED**, record the PID, terminate the process, relaunch, then
reopen the route. **PASS — NATIVE KEY RESTART** means the key survived, the
journal decrypted, clearing one test service left the other intact, and a
missing key refused recovery without silently replacing either key or journal.
After success, both test keys and the fixture journal are removed. A subsequent
fresh process starts a new stage 1.

Android uses the existing development build. For an iOS simulator build made
with signing disabled, native Keychain calls fail with missing entitlements.
Use Xcode's simulator entitlement handling with the public fixture identity:

```sh
bash scripts/build-simulator-keychain.sh SIMULATOR_UUID /tmp/gloam-mobile-keychain-build
xcrun simctl install SIMULATOR_UUID \
  /tmp/gloam-mobile-keychain-build/Build/Products/Debug-iphonesimulator/Gloam.app
xcrun simctl launch SIMULATOR_UUID trade.gloam.app
xcrun simctl openurl SIMULATOR_UUID gloam://dev-keychain-restart
```

The script requires Expo's generated iOS workspace/pods, forces Debug and
`iphonesimulator`, disables dotenv and live money flags, and uses no developer
credentials. Xcode embeds the fixture entitlements in the simulator executable.
Do not sign an already-built app with these entitlements: macOS rejects that
ad-hoc signature as restricted. Never use the fixture identity for a device or
release build. Keep deployment configuration unchanged.

This validates emulator/simulator persistence, not hardware security, locked
device access or biometric enforcement. `WHEN_UNLOCKED_THIS_DEVICE_ONLY` is an
iOS option; Android lock/authentication behavior needs its own device tests.
