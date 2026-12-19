# Stellar testnet wallet

The public Stellar account is separate from the shielded vault. XLM and USDC here are test assets. Never fund the account with real money. No selection in this screen changes the active Gloam payment network.

## Local setup

- In the web app, set `NEXT_PUBLIC_STELLAR_TESTNET=1` and restart Next. Use `http://localhost:3000/app/stellar` or select Stellar testnet in the network menu. Use the existing web Turnkey configuration for Gloam sign-in. Freighter requires Testnet and explicit access.
- In the Expo app on `feat/mobile-app`, set `EXPO_PUBLIC_STELLAR_TESTNET=1` before starting Metro or building. Open Settings, then Stellar wallet. A native build with Turnkey configured is required for signing. Expo Go and web preview only support public address lookup.
- Both switches default to off. Only the web app on main and the separate phone branch carry their respective UI. Keep the shared files in `src/lib` (stellarWallet, stellarAccess, useStellarWallet and stellarPrivate) and their scripts in sync until the branches converge.

## Checks

From either app directory, run `node --experimental-strip-types --test scripts/stellar-wallet.test.mjs` with Node 24. These checks use ephemeral keys and offline responses. They never contact Turnkey or submit transactions.

Before enabling a release build, verify the following with a dedicated test account.

1. Sign into Gloam with the same identity on both devices. Open with Gloam explicitly. Confirm both devices show the same G address. The first connection adds the Ed25519 path `m/44'/148'/0'` to the existing embedded wallet if absent.
2. Activate a fresh account with Friendbot. Refresh on the other device. Check the public balance against Horizon on testnet.
3. Review and sign the test USDC trustline on one device. Refresh the other. Both should show USDC enabled and no further trustline prompt. Repeat with a fresh test account to exercise the other signer.
4. On web, switch Freighter away from Testnet or change accounts while connected. The connection must clear. Reject a request and confirm no submission. Verify the same logout behavior for Gloam and check native biometric cancellation.
5. In view-only mode, verify no activation or signing controls appear. A missing account, an offline network and a zero balance must remain distinguishable.

## Private payments

Use two activated, dedicated test accounts. Keep enough test XLM for reserves and network fees. For test USDC, enable the trustline on both accounts and fund the payer with test USDC first. Enabling a trustline does not fund it.

1. Open **Private payments** on each account. Create a separate backup per account and save it in a password manager. To reopen, enter the same backup on the same public account. The backup starts with `gst-key1.` and can spend the notes. Never send it to anyone.
2. On desktop, shield 1 test XLM and wait for confirmation. On the phone, open **Receive privately** and share only the public `gst1.` receive code with the payer.
3. On desktop, choose **Send**, paste the code, enter 0.6, check the recipient and confirm. Approve staging and settlement if prompted. A staged proof alone does not move funds.
4. Refresh notes on the phone. Check the recipient has 0.6 and the payer has 0.4 in change. Lock and reopen both using the backups. Check the same amounts.
5. Cash out each note to its connected public account. Verify the public credit after network fees, then restore again to check neither note can be spent. Repeat with test USDC and reverse the device roles.
6. If confirmation times out, use the explorer link and refresh on the same device. Do not resubmit from another device. Only the public transaction hash and expiry of a pending settlement persist in the payment journal.

The fixed vault is `CA27TNJSGLLOL2BJ2DAS3HLTLB4Z6TGZS2AIRZMECC2UHN6CVXXUYRXS`, [deployed on testnet](https://stellar.expert/explorer/testnet/tx/8ab8f5801282885c873a633cb1d7457db59e5935be3f98607982c6944cf57207) at ledger 6339826. It runs the mainnet build of the vault and verifiers (code `a063ff2b` and `e4f30cfc`, gloam-stellar commit 23fa068), so testnet exercises the code a mainnet launch would deploy. See `src/lib/stellarPrivate/deployment.ts` for asset and verifier IDs. This deployment caps each deposit at 10 and the vault at 100 per asset. Its withdrawal fee is zero. The review shows maximum network fees. Each staging or prepare transaction is capped at 0.25 test XLM, each shield or withdrawal at 1.5 and each transfer or two-note settlement at 6. The combined send limit is 6.75 test XLM across four transactions. This vault keeps each new entry 120 days, the mainnet minimum, so its storage rent is higher than the earlier vaults': on 20 December a send cost about 3.3 test XLM and a shield or cash out about 0.6 at testnet's rate. Mainnet's rent rate was about a seventh of testnet's that day.

Backups from the two earlier vaults (`CD4FDXT…` at ledger 6300168 and `CCWABGPS…` at ledger 6297647) still open with the same connected account. That view supports history and cash-out only. Cash out each old note, lock, create and save a new backup, then shield again if desired. This is a public withdrawal and deposit. No balance moves automatically. Exchange fresh receive codes. Existing backups and receive codes stay bound to their original vault.

The one-note and two-note proofs use circuits 5 and 6. Seal first. The final public input is the Keccak-256 digest of those encrypted bytes with the top three bits cleared. The contract recomputes this field from the memo. Pass only the first five field elements and the memo for prepare2 and settle2. The tree keeps its latest 256 roots internally.

- Sends prefer one sufficient note, then the same-asset pair with the least change. Cash-out returns a whole note. For a combined send, shield 0.4 and 0.6 separately, then pay 0.7. Verify both staging transactions and preparation leave both notes unspent. Only settlement spends both and creates the recipient payment and 0.3 private change. If interrupted before settlement, refresh and review a new send. Staging and preparation may incur network fees.
- After both cash-outs, lock and restore. Expand the selected asset's history. Expect two shields, one two-note send and one cash-out on the sender side. Expect receipt and cash-out on the recipient side. Check a new backup does not show someone else's history.
- Public accounts sign the transactions. Deposits, withdrawals, fees, timing and signing accounts are visible. Transfers conceal the payment amount and recipient in the proof and encrypted memo. Timing and later cash-outs can reveal links.
- The vault persists every successful balance change, including encrypted memos. The client reads eight rows per page, checks root and count, verifies each intermediate tree root and reconstructs activity locally. It does not need the rolling event feed. A changing snapshot gets one read-only retry. An incomplete snapshot blocks payments. Archived entries can require restoration. Testnet resets can erase everything. The [vault runbook](https://github.com/gloamtrade/gloam-stellar/tree/e2651232b4707d5dd1c7254a22043a735d615ba7/experiments/two-input) covers the read-only lifetime inventory. A live restoration drill remains outstanding.
- Proofs use a web worker in the browser and a packaged Expo DOM component on the phone. Each verifies downloaded artifacts against the hashes in `pins.ts` before proving locally. Client code adapts [Gloam's Stellar client](https://github.com/gloamtrade/gloam-stellar/tree/8e93b72/tools/client), the Gloam PQ prover and the SDK's v2 encrypted payment format.

## Storage renewal

The [testnet workflow](https://github.com/gloamtrade/gloam-stellar/actions/workflows/stellar-testnet-renewal.yml) is scheduled daily at 04:23 UTC on `pq-verifier`. It checks the vault, history, roots, spent and commitment markers and verifier dependencies. Entries below 500,000 remaining ledgers are extended toward 1,000,000 with a disposable Friendbot account. A second inventory checks the result.

The workflow checks all three vaults. Only the first deployment has separate root entries. Prefix a local command with `STELLAR_VAULT=previous` or `STELLAR_VAULT=legacy` to inspect or renew an earlier vault. In `gloam-stellar/tools/client`, use Node 24 and run `node src/history-lifetime.ts` to inspect or `node src/history-lifetime.ts --auto-testnet` to renew due entries. Investigate a failed run promptly. Extension cannot recover an archived entry or survive a testnet reset. The local restoration rehearsal is described below.

## Regression runs

Run `npx tsx --test scripts/stellar-private.test.mts` offline after installing tsx. Run `npx tsx scripts/stellar-testnet.mts testnet XLM` or replace XLM with USDC for a real testnet round trip. Each live run uses fresh disposable accounts, Friendbot, and for USDC a testnet exchange path. It signs and submits testnet transactions. No existing wallet or mainnet funds are used.

Append `pair` after the asset for a combined spend. Earlier vault runs for two-input [XLM](https://stellar.expert/explorer/testnet/tx/a6ed30c1bf098df78516e64eee27394c4f7249acbf0389c571f0b95cee076906) on the web library and [USDC](https://stellar.expert/explorer/testnet/tx/1ed404c7fa0608085dfa005cdadee78353c33598a05db30bacef3042b96fcf26) on the mobile library ran under Node. Both verified change, withdrawals, empty spendable balances and restored activity. The Expo export generated all four proof types in Chromium and WebKit using local copies of the pinned assets.

With the web app running on localhost port 3000 and Playwright Chromium and WebKit installed, run `node scripts/stellar-browser.mjs testnet XLM` and then `node scripts/stellar-browser.mjs testnet USDC` from the web app directory. XLM starts on desktop and USDC starts on mobile. The USDC run checks wrong-network and rejected signatures before enabling trustlines. Each run creates two fresh test wallets, signs through a local adapter and waits for the actual network. It checks both sides of a combined payment and the history view at 1366 and 375 pixels.

## Previous single-input vault

The web and phone libraries completed [XLM](https://stellar.expert/explorer/testnet/tx/7e3a06d0a28f1bc53f16500fc12f9a225256cff4041047057b7f3ce148418ac5) and [USDC](https://stellar.expert/explorer/testnet/tx/a96a69568dba535e986031310fa0fd1b875efe38771432fd5b9faf27a90f7509) round trips under Node. The web UI completed a [desktop send](https://stellar.expert/explorer/testnet/tx/63a33988ca682cac468a4a316b9eb1bb5580ea7382867c4a687cceb421391d6a) and [phone-width WebKit cash-out](https://stellar.expert/explorer/testnet/tx/53492fae606c2a8cc9063f6bfe39bcb95c84516c0d2f5b4c02d814498ddb0b27) with a test signing adapter. Real Freighter, Turnkey and native device approval and cancellation checks remain release requirements.

## Native verification on December 17, 2026

Isolated React Native harnesses used disposable signers and the packaged Expo DOM prover to shield 0.1 XLM, send 0.06 and recover the payment and 0.04 change in separate wallets. The [iPhone simulator send](https://stellar.expert/explorer/testnet/tx/604fa9188a908fcf5263c6f5a166581f7f28f95c4a0254b96377d155df8b9360) and [Android emulator send](https://stellar.expert/explorer/testnet/tx/85ee3dcc9473021e2107644307852777bbe8e12d343afe493e226f64e40b01db) both settled. These checks exercise Hermes and the native proof bridge. They do not cover the production authentication UI.

The first simulator run exposed duplicate proof downloads when Expo sent the initial props again. The updated bundle reused the three file requests for each circuit when replaying that event in Chromium and WebKit. Only public artifact downloads are reused. Canceling before proving finishes locks the notes and prevents signing.

## Two-note simulator checks

Use `scripts/stellar-simulator.tsx` as an alternate entry only in an isolated test build. Set `EXPO_PUBLIC_STELLAR_TESTNET=1` and `EXPO_PUBLIC_STELLAR_TEST_ASSET=XLM` or `USDC` before bundling. Package the Expo DOM assets alongside the Hermes bundle and keep OTA updates disabled in that test build. Never use this entry in a distributed build. Each launch generates two wallets in memory and spends disposable testnet funds. Interrupting the run can leave unrecoverable test notes.

The harness shields 0.4 and 0.6, combines both for a payment of 0.7, checks change of 0.3, cashes out both sides and restores their histories. Look for `PASS` after the two activity sequences. [iOS XLM](https://stellar.expert/explorer/testnet/tx/eca9549076efa97aef790da0efae8c317db5dfdfdf7f3571a9e13a3e07b7573d) and [Android USDC](https://stellar.expert/explorer/testnet/tx/d0c0f27c11c0a42d24fde9cd93eeb60fbd8863011c99ec16cf5b8bacd135fd4e) settled on the two-input vault. Repeat with real devices and actual wallet approval before release.

The standalone `stellarWasm.ts` mirrors the web SDK's proof backend, including its fresh randomness checks and witness cleanup. When syncing branches, keep both implementations aligned. To check all four pinned proofs offline set `STELLAR_CIRCUITS` to the absolute path of the web checkout's `app/public/circuits`, then run `npx tsx --test scripts/stellar-proofs.test.mts`.

## Archive and scale checks

Use the [protocol 30 archive rehearsal](https://github.com/gloamtrade/gloam-stellar/tree/3272ed536ceab3c1810e97a22ed13d803e5a9fd2/tools/archive-rehearsal)
to capture a live inventory and exercise missing, partially expired and fully
expired state locally. After the host passes, run
`npx tsx scripts/stellar-history-snapshot.mts "$work/snapshot.json"` in this
client with the same snapshot. It checks the pinned contract, page cursors,
intermediate roots, spent and commitment counts and the one-page refresh.
The rehearsal stages restored entries locally. A network restoration still
needs a confirmed transaction and a fresh inventory.

Run `npx tsx --test scripts/stellar-history.test.mts` for the offline 100 and
1,000 record tests. The larger benchmark adds a 5,000 record case. Each
five-record cycle has two deposits, a combined payment with an encrypted memo
and two cash-outs. Every tenth cycle involves the measured wallets. This is
generated load. Times exclude generation, network, transaction proving and UI.

An unlocked wallet always fetches the tip. A matching count, root, head page
and cursor permit reuse of the prior result. On append the reader checks the
overlap, then extends a copy of the tree. Wallet replay reuses only the
immediately preceding verified view in that unlock. It counts earlier deposits
for note derivation and processes new notes and spends. A shared ledger at the
boundary triggers full wallet replay to preserve ordering. A new unlock starts
cold. No history, keys or decrypted notes are written to disk by the reader.
The harness reports tree-only append time in `appendMs` and time through
verification of the new spendable deposit in `appendWithReplayMs`.

### Public record directory

For 5,000 records a current directory gives two unsigned vault simulations
and 25 direct Stellar RPC storage reads of up to 200 keys each, with at most
three in flight. There is one separate GET to `/api/stellar/history-ids`.
These counts exclude network identity, health checks and retries. An unchanged
session reads one page and a single append takes two. The offline harness
decodes generated XDR batches in reverse response order and checks the same
payments and spent flags. It excludes HTTP latency and index construction.

On a cold mobile session, the directory GET starts alongside the network
checks. If the reader needs the directory, it retries once after a six-second
timeout, a connection failure, or HTTP 408 or 5xx without Retry-After.
A lock cancels the request. Rate limits, malformed data and a vault mismatch
go straight to verified pagination. An unchanged refresh skips the directory.
Only the read is retried. This does not retry signatures or submissions.

The directory lists public record IDs in oldest-first order. The client
sends no wallet address or memo to the directory. Clients take the first cursor from the
pinned vault and verify every requested contract key, derived ID, previous
pointer down to zero, vault tip again and all original journal checks.
A stale prefix costs extra pages. Missing or invalid batches fall back to
ordinary contract reads, up to 625 pages at 5,000 records. Batching is for
cold reads with at least 16 records left and at most 50,000 directory IDs.

The server caches public IDs in memory and in the existing Redis cache when
configured. After event retention expires it can resume a bounded walk of
the permanent journal over successive requests. A 503 while warming is safe.


### Native release history scanning

In a bundled native testnet build, cold journals of at least 32 records use
a local Expo DOM component for tree hashing. It verifies each intermediate
root. The wallet checks parent widths, encodings, field bounds and the final
root. The local component is part of the trusted wallet code.

For batches of 16 to 1,024 valid memo headers, separate short-lived local
component instances receive the derived P-256 and ML-KEM receive keys,
respectively. Each job requires a local file URL before requesting input.
The backup, signing material and plaintext stay out of these jobs. Native
wallet code authenticates, decrypts and checks commitments. Serialized bridge
strings rely on garbage collection. Review this trust boundary before any
production use. Development builds, web and small batches use the direct
reader. Failure or cancellation of a job aborts the scan.

For the full run use `scripts/stellar-history-native.tsx` as the Expo entry
point in a disposable release simulator or emulator build. For example, build
the iOS JavaScript bundle with the following command.

```sh
npx tsx scripts/stellar-history-fixture.mts
dir=$(mktemp -d)
NODE_ENV=production npx expo export:embed --platform ios --entry-file scripts/stellar-history-native.tsx --dev false --bundle-output "$dir/main.jsbundle" --assets-dest "$dir"
```

Use the same generated `scripts/stellar-history-fixture.local.json` for both
platforms. It includes disposable test backups. Keep it out of version control.
Use the Android platform and its index.android.bundle filename for Android.
Include the exported DOM assets in each build.
Install in a separate test app on a disposable simulator. Check the screen for
all three sizes and Finished. This harness uses local generated records and no
wallet or RPC. It is separate from the signed testnet harness. Do not ship it
in a release or an over-the-air update.
