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

## Multi-part integration still required

The journal is deliberately unused by MoneyProvider and LiveSendFlow. The
current Send limit still requires a single covering note. Before enabling it:

1. Reuse the SDK multiNote planner and persist each fixed part, exact payment
   and change, proof, memo and recipient. Carry SDK PaymentPart metadata through
   the engine's encrypted note package, incoming decode, backup and history.
2. Implement observe using a consistent block: exact payment AND change seen,
   original nullifier spent, plus the saved transaction receipt. RPC failure is
   unknown. Never equate an unspent nullifier with a lost transaction. Keep the
   same input and output commitments on retry; new proof attempts need explicit
   reconciliation of every earlier attempt.
3. Bind adapters to a captured account and recheck activeAccount before writes.
   Back up recovery material before dispatch. Finalize and memo delivery must
   be idempotent; deliverMemo must resolve after delivery, not merely a hash.
4. Have every spend entry point respect journal reservations, including links,
   cash outs, swaps, moves and name claims. The journal currently prevents
   collisions between its own runs only. Do not claim global reservation yet.
5. Present unfinished runs on reopening the account, partial paid totals and
   memo-delivery state. Show exact confirmation before starting any new part.
   Group incoming parts with chain, vault and asset boundaries; duplicate or
   missing part indices must not produce a false complete receipt.
6. Add adapter and UI integration tests and exercise restart/cancellation on a
   simulator. Only then raise the amount limit beyond the largest note.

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
