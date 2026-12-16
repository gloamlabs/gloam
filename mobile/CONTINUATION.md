# Phone continuation checkpoint

16 December 2026. Branch: feat/mobile-pq-vaults. Do not open a main PR, merge to
main, publish packages, use signing credentials or submit to either store.
Read ../../AGENT-HANDOFF.md in the parent gloam-night workspace before editing.

## Verified in this continuation

- TypeScript (`node_modules/.bin/tsc --noEmit`) and full Expo ESLint pass. The
  config ignores .mts by default; the new payment-runs selftest was also linted
  through stdin with its equivalent .ts filename and passed.
- `selftest-payment-runs.mts`: 16 scenarios pass, all synthetic adapters. Includes
  restart after each write boundary; backup/write failures before dispatch;
  lost response and late confirmation; unknown outcome without replacement;
  other-device spend; account change; duplicate concurrent calls; memo failure;
  failed finalization; exact input retained after a confirmed revert; encryption,
  account AAD and missing-key refusal; atomic reservations; stale revisions;
  cancel restricted to wholly unsubmitted runs. The caller's reviewed plan is
  copied before it is queued, so later caller mutations cannot alter the save.
- `selftest-pq-requests.mts`: passes. A long request keeps the whole ML-KEM key in
  the URL fragment; the compact format must not downgrade it.
- Earlier checks in this same continuation: desktop PQ engine 46, PQ vaults 203,
  incoming 17, recovery 9, scanned links 23, receive-open 14, backup-create 19,
  backup-write 20, links 21, engine 26, deposit 47, spend 187. The deposit check
  included a read-only Base simulation. None is a phone performance benchmark.
- iOS simulator build: /tmp/gloam-mobile-build/Build/Products/Debug-iphonesimulator/Gloam.app;
  build log /tmp/gloam-mobile-xcode.log. Metro successfully bundled 4,117 modules.
  No store signing or EAS commands ran.
- The proof screen rendered in iPhone 18 Pro, iOS 27.2:
  /Users/duke/Desktop/mobile-shots/prover-check-2026-12-16.png.
  This screenshot is the idle screen, not a completed proof. Simulator could
  not be selected by the computer-control tool (name, bundle ID and app path
  all returned Invalid app). The unsigned simulator also reports a notification
  Keychain entitlement error. Android device list was empty at the last check.

## Multi-part Send integration, 16 December follow-up

Implemented on this branch, behind **EXPO_PUBLIC_MULTI_SEND=1**. The switch is
not set in a release profile. Default Send retains the single-note limit; links
and cash outs always retain it. No deployment, signing or user funds were used.

- The phone vendors the installed SDK's pure multiNote planner/wire-format
  module during postinstall. Up to five same-chain, same-vault, same-asset notes
  pay one fixed recipient as independent transfers. Review shows the exact total,
  number of parts and partial-completion/timing-linkability explanation.
- Engine requests carry SDK PaymentPart metadata into the encrypted package.
  Incoming decode, receive-open, notes and backup preserve it. History groups
  by direction, chain, vault, asset and id/count; duplicate indices cannot make
  a complete receipt. Grouped receipts do not offer a misleading single-note
  proof of the combined amount; individual-part proof UI is still absent.
- MoneyProvider connects the encrypted journal to Send and explicit resume.
  It persists the fixed proofs, inputs, outputs and encrypted memos before any
  relay call. Change is backed up before dispatch. Both exact output commitments
  and the original nullifier are read at one block. RPC errors remain unknown;
  a retry after revert requires the saved hash's confirmed failed receipt.
- All phone relay spend paths check reservations, including preplanned sends,
  links, cash outs, moves, swaps, name claims and background secure/refund work.
  They share an account execution lock. Note selection excludes reserved inputs
  by commitment as well as nullifier. Scope is this phone/account, not a lock
  against other devices or a new vault feature.
- Send opens unfinished runs even with no available balance. It reports the
  confirmed amount and part count, remaining amount, conflicts and pending
  private messages. Opening never sends. Resume requires another confirmation;
  cancellation is limited to wholly unsubmitted runs.
- Memo delivery waits for a successful receipt. A saved memo hash is awaited on
  resume; after a lost reply, the exact encrypted memo can be found on the board.
  Confirmed memo reverts can be retried. Delivery failure never repays the part.
- Large PQ journals use encrypted pages of at most 256 KiB and an atomic manifest
  change, avoiding oversized AsyncStorage rows. Missing pages fail closed.

Newly completed checks (do not confuse these with device or transaction tests):

- TypeScript and full Expo ESLint pass; changed .mts checks lint through stdin.
- Payment journal: **20** synthetic scenarios, including paged writes and an
  error reported after the manifest actually committed.
- Multi-send adapters/planner/history: **12** synthetic integration scenarios;
  the test forbids all fetch calls and uses no signing/broadcast.
- Actual desktop WebView/WASM engine: **47** checks, including part metadata
  surviving PQ sealing and SDK decryption. Verifier calls are read-only.
  Log: /tmp/gloam-multi-send-pq-check.log. Not a phone performance benchmark.
- Regressions: history **22**, recovery **9**, backup-write **20**, receive-open
  **14**, local note vault **26**. All pass.
- Browser fixture /dev-payment-recovery uses the real LiveSendFlow with an empty
  available balance and explicit synthetic saved payments. Verified discovery,
  partial amount, pending message, explicit resume review, and cancellation of
  only the unsubmitted fixture. No real journal or account was touched.
  Screenshot: /Users/duke/Desktop/mobile-shots/payment-recovery-web-2026-12-16.jpg.
- Fresh iOS Metro bundle: 4,124 modules. The recovery fixture also rendered in
  the existing unsigned iPhone 18 Pro simulator build after relaunch. Screenshot:
  /Users/duke/Desktop/mobile-shots/payment-recovery-ios-2026-12-16.png. Known
  expo-notifications entitlement warning remains; no native button interaction,
  proof timing or real payment success is claimed.

- Native cold-restart journal check PASSED on iOS. /dev-payment-journal stores
  a large fixture in four encrypted AsyncStorage pages, simulates one landed
  transfer with a lost reply, then resumes after process termination/relaunch
  (PID 89594 -> 90032). It confirmed both simulated parts with zero duplicate
  submissions and completed finalization/memo work. Evidence:
  /Users/duke/Desktop/mobile-shots/payment-journal-ios-stage1-2026-12-16.png and
  payment-journal-ios-recovered-2026-12-16.png in the same directory.
  Its isolated `gloam.dev-payment-journal.restart.v2:` storage and public fixture
  key never touch wallet stores or keychain keys. This verifies native storage
  persistence, not the real relay or secure-keychain recovery.
- That native check exposed an auth-initialization dependency for randomness.
  `vault/random.native.ts` now calls the already-installed RNGetRandomValues
  native secure source directly, with no Math.random fallback. Web/Node keep
  WebCrypto. Buffer-based encoding avoids per-byte strings for large journals.

## Android and failure checks, 16 December follow-up

- Local Android debug build succeeded in 3m 1s (630 Gradle tasks) and installed
  on `gloam_test`, API 36 arm64, emulator-5554. Expo prebuild generated the ignored
  native project; no dependency/config changes, EAS commands or release signing
  were needed. Build log: `/tmp/gloam-android-build.log`.
- Android cold-restart journal check PASSED. Stage 1 saved four encrypted pages;
  `am force-stop` removed PID 6045, and cold launch started PID 6252. The reopened
  journal finished both simulated parts, finalizations and private messages with
  zero duplicate submissions. This uses the existing isolated public-key fixture.
- Added `/dev-payment-failures` and its reusable harness. **8** checks passed on
  both the iOS simulator and Android emulator: persisted unsent cancellation,
  account change during backup, backup/write failure before dispatch, uncertain
  outcome with no replacement/cancellation, memo-only retry, missing key and
  missing ciphertext page. Each run uses a random test-only storage prefix and
  removes only its own keys. No wallet keys, RPC or real transactions.
- TypeScript, full ESLint and the new .mts check's stdin lint pass. The same
  harness passes on Node, including an assertion that cleanup leaves unrelated
  storage untouched. No production payment logic changed in this slice.
- Screenshots under `/Users/duke/Desktop/mobile-shots/`:
  `payment-journal-android-stage1-2026-12-16.png`,
  `payment-journal-android-recovered-2026-12-16.png`,
  `payment-failures-android-2026-12-16.png`,
  `payment-failures-ios-2026-12-16.png`.
- Repeatable commands and exact coverage limits: `RECOVERY-CHECKS.md`. These
  adapter/account-switch fixtures do not validate actual sign-in switching,
  secure keychain access, biometric confirmation, real backups or real relays.
  Existing iOS notification entitlement and Send import-cycle warnings remain.

Before enabling in a release:

1. Native isolated restart/failure checks now pass on iOS and Android. Next test
   real account-switch UI, secure key storage and biometric confirmation using
   disposable test accounts; fixtures do not cover those integrations.
2. Test the whole add/send/receive/cash-out/backup path with a disposable testnet
   deployment and relay. Current network configuration was not changed.
3. Review the conservative uncertain-without-hash case: if the app died after
   marking uncertain but before dispatch, it stays reserved. There is deliberately
   no automatic fresh payment. Stale proofs/roots also need a reviewed recovery
   design; current retries retain the exact original proof and outputs.
4. Test native storage size/termination behavior and memo-board RPC range/pruned
   history behavior over long interruptions. Journals are local to this phone;
   remote change backup is not cross-device journal recovery.

## Other remaining work

- Measure shield, send and cash-out proofs on iOS and Android, including total
  process peak memory and responsiveness. ProverHost termination/restart tests.
- Test add/send/cash-out/backup end to end using disposable testnet accounts.
- Solana/Starknet native parity and Starknet recipient validation. Keep web
  fallbacks explicit where unsupported. Honor the web PQ swap feature rule.
- Resolve simulator entitlement setup using public test-build configuration;
  do not use Duke's credentials. Capture the main product screens afterward.
- Update the older README setup/capability sections after integration; the new
  checkpoint above them describes this branch's actual validated state.

Useful local commands (Node 24 in PATH, EXPO_NO_DOTENV=1 for Expo):

    node_modules/.bin/tsc --noEmit
    node_modules/.bin/eslint .
    tsx --tsconfig tsconfig.json scripts/selftest-payment-runs.mts

Use an available tsx installation if that last path is absent; this machine used
/Users/duke/Desktop/Projects/workspace/gloam-night/wt-pq-size/mcp/node_modules/.bin/tsx
with --tsconfig tsconfig.json. Never open dotenv files or user wallet stores.
