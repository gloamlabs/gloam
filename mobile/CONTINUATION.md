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

## Native secure keys and memo recovery, 16 December follow-up

- Added a native-key adapter factory, retaining the exact production service
  and options. `/dev-keychain-restart` uses only two explicit test services,
  public fixture bytes and an isolated journal prefix. It never reads or
  enumerates production wallet/keychain entries.
- Android native-key cold restart PASSED (PID 6252 -> 6414): key persistence,
  journal decryption, service isolation, targeted deletion, and missing-key
  refusal without replacing saved data. Both fixture services/journal cleaned.
- The unsigned iOS build reproduced the missing-entitlement error on writing
  the test key. An ad-hoc post-build signature was rejected at launch; that
  discarded approach is not shipped. Building through Xcode's simulator
  entitlement path fixed it without a developer identity or provisioning.
  `scripts/build-simulator-keychain.sh` and its public entitlement fixture
  reproduce the working setup, restricted to Debug/iphonesimulator.
- iOS native-key cold restart PASSED (PID 1432 -> 1561) with the same checks.
  The notification keychain-entitlement warning was also absent on the two
  successful launches. Current simulator app:
  `/tmp/gloam-mobile-build/Build/Products/Debug-iphonesimulator/Gloam.app`.
  Build logs: `/tmp/gloam-keychain-xcode.log`, `/tmp/gloam-keychain-script.log`.
- Evidence in `/Users/duke/Desktop/mobile-shots/`: `keychain-android-stage1-2026-12-16.png`,
  `keychain-android-recovered-2026-12-16.png`, `keychain-ios-unsigned-2026-12-16.png`,
  `keychain-ios-stage1-2026-12-16.png`, `keychain-ios-recovered-2026-12-16.png`.
- Recovery review found a lagging-RPC case: after a lost memo reply, an RPC head
  below the saved memo-start block skipped the history scan and could repost
  the memo. It now remains pending until history catches up. This is duplicate
  notification protection, not a newly discovered duplicate transfer.
  Added integration coverage for this and unavailable/pruned log history.
- Validation: TypeScript, full ESLint and changed .mts stdin lint pass;
  multi-send **14** synthetic integration scenarios and the shared **8** failure
  fixtures pass. Simulator build helper completed successfully; shell syntax
  and public entitlement plist checks pass. No network calls or transactions
  occur in either selftest.
- Limits: these are simulator/emulator tests, not physical hardware or locked
  device/biometric checks. The key adapter comment now correctly distinguishes
  iOS accessibility from Android behavior. Real account switching, backup and
  relay are still unverified here. Very long memo-history scans still have no
  persisted scan cursor/budget; that remains work. No-hash uncertainty keeps
  inputs reserved, and stale proofs must not be refreshed without review.

## Bounded message-history recovery, 16 December follow-up

- Message scans now share an eight-range budget per explicit payment resume,
  with at most 1,000 blocks per range. Progress persists in the encrypted journal
  as block number/hash checkpoints, with a one-block overlap on the next call.
  A changed checkpoint hash resets to the original start; reorgs during a scan,
  unavailable/pruned history, storage failure and account changes stay pending.
  No memo is posted after a partial scan. This supersedes the unbounded-scan
  limitation above. RPC completeness is still trusted; this is not finality proof
  or a guarantee of elapsed time for an unresponsive provider.
- Added `selftest-memo-history.mts`: **10** synthetic scenarios pass. Journal
  scenarios now **21**, integration scenarios **15**, including a 20,000-block
  backlog across fresh store instances with at most eight ranges per resume and
  no extra transfer/memo posts. TypeScript, full lint and changed .mts lint pass.
- `/dev-memo-history` uses the real journal/scanner with public fixture keys and
  simulated history. Both Android and iOS passed across full process restarts.
  Android PIDs 6414 -> 6728 -> 6830; iOS 1561 -> 4978 -> 5063 -> 5181. Each found
  both messages with zero payment submissions. Android's first captured state
  was already past the first message due to Fast Refresh; subsequent verified
  cold restarts saved and reopened the second message's partial checkpoint.
- Evidence in `/Users/duke/Desktop/mobile-shots/`: `memo-history-android-stage1-2026-12-16.png`,
  `memo-history-android-stage2-2026-12-16.png`, `memo-history-android-recovered-2026-12-16.png`,
  `memo-history-ios-stage1-2026-12-16.png`, `memo-history-ios-stage2-2026-12-16.png`,
  `memo-history-ios-stage3-2026-12-16.png`, `memo-history-ios-recovered-2026-12-16.png`.
- Testnet inventory/preflight is in `TESTNET-VALIDATION.md`. Public Base Sepolia
  chain id and PQ vault/memo/token code presence verified read-only at block
  72,341,821. Current phone registry remains mainnets-only; an explicit isolated
  development setup is needed before end-to-end transaction testing.

Before enabling in a release:

1. Native isolated restart/failure and secure-key restart checks now pass on
   iOS and Android. Next test real account-switch UI, physical-device key/lock
   behavior and biometric confirmation using disposable test accounts.
2. Test the whole add/send/receive/cash-out/backup path with a disposable testnet
   deployment and relay. Current network configuration was not changed.
3. Review the conservative uncertain-without-hash case: if the app died after
   marking uncertain but before dispatch, it stays reserved. There is deliberately
   no automatic fresh payment. Stale proofs/roots also need a reviewed recovery
   design; current retries retain the exact original proof and outputs.
4. Test native storage size/termination behavior and memo-board RPC range/pruned
   history behavior over long interruptions. Journals are local to this phone;
   remote change backup is not cross-device journal recovery.

## Local Base Sepolia fork, 16 December follow-up

- `scripts/fork-multi-send.mts` passed with real PQ proofs/verifiers/contracts:
  4 + 3 USDC deposits -> two parts totaling 6 USDC, 1 USDC change. Lost transfer
  and memo replies recovered across reopened encrypted stores with exactly two
  payment transfers and two memos. Recipient decrypted/grouped both parts,
  secured both through the phone adapter and backed them up separately; payer
  backup restored/reconciled to its live change. Three cash-outs left only
  0.0175 USDC fees in the vault. 22 local receipts, no upstream broadcasts.
- Found/fixed sender-dependent relayed-spend simulation: an unfunded recipient
  failed `eth_call` because its address was passed as gas payer. Transfer/unshield
  dry runs now omit the user's account; proof authorization and failure handling
  remain. The rerun passed with no recipient ETH. Deposit simulations remain
  sender-dependent. Four new offline regression cases pass.
- Base Sepolia's canonical proof-stage address had no code at pinned block
  72,341,821. The harness deploys unchanged helper source only to its local fork.
  Public staging/relay readiness, native transaction E2E and remote backup
  transport remain open. Cash-out screening/executeCashOut are not exercised.
- Evidence and limits: `TESTNET-VALIDATION.md` and
  `test-results/local-base-sepolia-2026-12-16.json`. Desktop peak RSS 441,232 KiB;
  proof calls 168–722 ms. These are not native device performance results.

## Other remaining work

- Measure shield, send and cash-out proofs on iOS and Android, including total
  process peak memory and responsiveness. ProverHost termination/restart tests.
- Test add/send/cash-out/backup end to end using disposable testnet accounts.
- Solana/Starknet native parity and Starknet recipient validation. Keep web
  fallbacks explicit where unsupported. Honor the web PQ swap feature rule.
- Simulator entitlement setup now works via the public fixture Xcode build.
  Capture the main product screens afterward; use no developer credentials.
- Update the older README setup/capability sections after integration; the new
  checkpoint above them describes this branch's actual validated state.

Useful local commands (Node 24 in PATH, EXPO_NO_DOTENV=1 for Expo):

    node_modules/.bin/tsc --noEmit
    node_modules/.bin/eslint .
    tsx --tsconfig tsconfig.json scripts/selftest-payment-runs.mts

Use an available tsx installation if that last path is absent; this machine used
/Users/duke/Desktop/Projects/workspace/gloam-night/wt-pq-size/mcp/node_modules/.bin/tsx
with --tsconfig tsconfig.json. Never open dotenv files or user wallet stores.
