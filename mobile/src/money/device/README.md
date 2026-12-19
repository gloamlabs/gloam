# Native test payments

This adapter is isolated from the installed wallet and the live web app. Use disposable test wallets only. The existing pairing stays read-only.

## Permission boundary

- A new device and browser key pair sign into a new session. The wallet owner signs the exact selection, value, test vault, device, browser, private wallet fingerprint and sync expiry. The browser opens a matching backup once with the passkey and verifies the selected notes against the vault.
- A grant covers the selected test USDC and its change. These are bearer notes. A copy can still spend after disconnect or expiry. Expiry limits the client session to at most 24 hours. It provides no on-chain revocation. A live design needs a recovery path for change and a way to rotate unspent notes when a device is lost.
- The mirror uses its own encrypted storage. No wallet recovery key, passkey secret, receive identity or full backup goes to the phone. The original backup is never modified. Incoming payments to the original receive key do not automatically fund this grant.
- The phone builds the proof and stores the run locally. The caller must display the full recipient and amount before invoking send or resume. The native adapter requests a local biometric check. A pending run must be resolved before a fresh payment. A failed journal upload can be retried from local events without sending again.
- A separate signed portfolio option enables display sync for the test assets in scopes.ts. Activity, claim status and block-stamped readings can travel either way. A displayed balance never authorizes spending. The spend adapter checks the test vault independently. Clients provide their own local history and readings. No historical indexer is included.

## Reproduce

Run from mobile with Node 24, dependencies installed, Foundry available and the pinned proof artifacts under the repository root. Set GLOAM_FORK_ASSET_ROOT to an equivalent checkout root if needed.

```sh
export EXPO_NO_DOTENV=1
npx --offline tsx scripts/selftest-device-wallet.mts
npx --offline tsx scripts/selftest-durable-device.mts
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts --native
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts
npx --offline tsc -p scripts/tsconfig.fork.json
npx --offline tsc --noEmit
npx --offline expo lint
```

The fork reads Base Sepolia and submits only to local Anvil. The phone engine runs under Node with a disposable identity, simulated confirmation and in-memory mailbox. The browser and phone sessions are separate instances in the same process. The test closes the browser channel, sends twice, recreates the phone session and checks the recipient's encrypted memos. It then pays in the other direction of sync from the browser adapter and checks both views. The second fork command exercises the earlier per-payment approval path.

## Isolated iPhone run

Use a separate disposable iOS build with bundle ID `trade.gloam.walletlab`, a distinct launcher label, Face ID and local network usage descriptions, and local networking enabled. Use `wallet-lab.js` as the entry in the scratch copy only. Keep the regular entry and app configuration unchanged. Build the QA copy offline without dotenv. Enable the three payment gates (`EXPO_PUBLIC_MONEY_LIVE`, `EXPO_PUBLIC_MONEY_SEND_LIVE` and `EXPO_PUBLIC_MULTI_SEND`) only in that build. The lab pins its only payment route to the local Base Sepolia fork. Never provision it with a real wallet.

On a trusted private Wi-Fi network run the following on the Mac.

```sh
export EXPO_NO_DOTENV=1
export GLOAM_LAB_IP="$(ipconfig getifaddr en0)"
test -n "$GLOAM_LAB_IP" && npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts --device
```

The host prints the path to a private provisioning file. Copy it over USB to the QA app container only. Keep the contents private. In another terminal set DEVICE and QA_FILE to the device identifier and the printed path.

```sh
xcrun devicectl device copy to --device "$DEVICE" --domain-type appDataContainer \
  --domain-identifier trade.gloam.walletlab --source "$QA_FILE" --destination Documents/wallet-lab.json
```

Unlock QA with Face ID. Check the two test deposits. Tap Send, enter an amount in test USDC and choose the local test recipient or paste a full gloamr2 test address. Review the recipient and amount, then approve on the phone. Names and short addresses are excluded to avoid external lookups. Check the host for successful transfer and memo receipts and one confirmed payment. Terminate and relaunch QA, then unlock again and check that history and change persist without a second payment.

The Mac simulates the web peer and its passkey. It runs the fork and a SQLite mailbox of encrypted records. The iPhone stores the test session in Keychain and rejects records older than its saved revisions. The app consumes the provisioning file after pairing. Keep the host running during the four-hour session. The database alone cannot recover the host keys or fork after shutdown.

## Remaining work

Test interrupted enrollment and recovery after device loss with real browser enrollment. Keep production disabled pending independent review and the production ceremony.

## Browser and phone on the same test wallet

The isolated browser entry point is `openWebPeer` in `webPeer.ts`. It takes the current unlocked wallet binding, a passkey callback, an encrypted checkpoint store, local version storage, the device mailbox and a vault reader. Enrollment also needs the selected test notes, expiry, an exact-message signer and a read-only backup lookup. On reentry omit enrollment. Call `close` and stop following when the session locks or the account changes. The read-only phone grant is never accepted for this operation.

The browser reads the selected notes once. Both peers query the fork for spendability and use the encrypted journal for history. Browser checkpoint records use a separate passkey-derived key per owner, private address and phone. The regular recovery backup has no write path here. Keep the paired device identifier and the browser checkpoint for recovery.

New browser test grants explicitly authorize retaining encrypted change. The mailbox saves each mirror revision and its recovery copy in the same SQLite transaction before broadcast. The client requires a retention acknowledgement. Expiry stops new mirror writes. Deleting the expired mirror leaves the copy in place. The two records share a database, so this does not cover loss of that database.

After expiry, `recoverWebNotes` uses the passkey checkpoint and its scoped reader to open the retained record. It checks the original selection, revision, commitments and spent flags against the vault without reopening the session. Missing or stale copies fail recovery. Only the selected notes and change are recovered. The archive does not restore missed history. Older grants use the last browser checkpoint and require a fresh enrollment for offline change protection.

Use a checkout with the web dependencies installed under `app` and matching Playwright Chromium available. Set `GLOAM_FORK_ASSET_ROOT` as above. Run these commands from mobile.

```sh
export EXPO_NO_DOTENV=1
npx --offline tsx scripts/selftest-payment-draft.mts
npx --offline tsx scripts/selftest-web-peer.mts
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts --browser
```

For an iPhone run use `--browser-device` instead of `--device` in the USB setup above. It starts the same local fork and provisions a fresh QA session. It opens the isolated Chromium peer on enrollment. The web recovery and address modules are bundled from the reference checkout in memory. A virtual WebAuthn authenticator and disposable test signer exercise the flow. The browser has no external network access. The Mac owns the disposable fork and mailbox. No production credentials, web edits or deployments are needed.

The automated run closes the page, sends a payment with the native adapter, reopens the browser and updates a fixture claim. A second payment exercises automatic refresh. The third payment runs with the browser offline. The test advances the clock past expiry, deletes the active mirror, reopens the database and recovers 6.676544 of the initial 7 test USDC after payments of 0.1, 0.1 and 0.123456 without a connected phone. It also checks the original backup is unchanged. The physical run omits the fixture claim. It only publishes the test deposits and actual device events.

Before live use, integrate an opt-in browser UI with real user approval and durable storage, define retention and deletion policy, test independent backup restoration, verify every intended chain and asset, and complete independent review and the production ceremony. The live website and regular app still use their existing read-only pairing.
