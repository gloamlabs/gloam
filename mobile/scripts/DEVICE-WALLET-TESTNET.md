# Gloam Wallet device authorization

This integration is isolated from the production app and site. It exercises the private transfer adapter on a local Anvil fork of Base Sepolia. The chain, vault and test USDC address are pinned. The existing v1 pairing remains view-only.

## Run

Run from the mobile directory with Node 24, the workspace dependencies and Foundry. Set GLOAM_FORK_ASSET_ROOT to the absolute path of the matching repository root if this worktree lacks contracts/src/pq/GloamProofStage.sol or app/public/circuits/pq. The fork needs read access to the Base Sepolia RPC. The app engine still checks the proof artifacts against its built-in hashes.

```sh
export EXPO_NO_DOTENV=1
node scripts/selftest-device-release.cjs
npx --offline tsx scripts/selftest-device-wallet.mts
npx --offline tsc -p scripts/tsconfig.fork.json
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts
npx --offline tsc --noEmit
npx --offline expo lint
```

The Node run uses disposable wallet identities, simulated passkey output, in-memory versioned storage and an explicitly approved test request. It checks actual contract receipts, note commitments, lost replies, recovery, change and recipient settlement. It does not exercise a physical biometric prompt or an installed app.

## Boundaries

- The browser and phone start a fresh testnet session. Check the device fingerprint out of band and pin the independently selected wallet on both sides. Verify the wallet signature on the session before accepting data. Do not reuse read-only pairing material.
- Each request is valid in the clients for up to five minutes. The browser must obtain a fresh passkey assertion, open the matching backup, construct the payment itself, display the exact request, verify the connected wallet signature and persist the plan before handing off the signed transfer. The phone receives only the prepared transfer calls and encrypted memos. It cannot generate arbitrary payments from the web balance.
- The native adapter requires an unlocked foreground session and enrolled biometrics. Present the full recipient and amount before calling confirmPayment. Submission must use the authenticated relay, with each part reserved once. After a lost reply reconcile the vault and memo board. A reservation alone is never a receipt.
- The approval window is an application check. The underlying vault proof does not enforce a device ID or an expiration time. Treat a released proof as executable. The signed manifest binds the browser's assertions about the private recipient and amount. A phone cannot independently derive them from the proof.
- The activity journal merges events by stable ID. Claim status advances from saved to used or reclaimed. Missing events and unknown statuses must never be interpreted as spendable balances. Only the browser with the notes should publish a balance after checking the vault. The phone must show the time of the last observation when stale.
- The encrypted test storage requires atomic compare-and-set, durable anti-replay state, revocation, expiry and cleanup. The test harness injects this transport. Do not use existing recovery records or the read-only mailbox for it.

## Before a release

Connect the test-only request and review screens, device verification, revocation and transport in a separate preview. Scope browser reads to the active wallet throughout and persist the exact payment plan including change before emitting any proof. Validate journal coverage and balance refresh against independent clients, especially after offline changes, wallet switches and lock. Review the release of executable proofs and the mailbox trust model independently. Exercise physical-device biometrics, rejected requests, interruptions and expired grants. No live payment flags change as part of this work.
