# Stellar testnet wallet

The public Stellar account is separate from the shielded vault. XLM and USDC here are test assets. Never fund the account with real money. No selection in this screen changes the active Gloam payment network.

## Local setup

- In the web app, set `NEXT_PUBLIC_STELLAR_TESTNET=1` and restart Next. Use `http://localhost:3000/app/stellar` or select Stellar testnet in the network menu. Use the existing web Turnkey configuration for Gloam sign-in. Freighter requires Testnet and explicit access.
- In the Expo app on `feat/mobile-app`, set `EXPO_PUBLIC_STELLAR_TESTNET=1` before starting Metro or building. Open Settings, then Stellar wallet. A native build with Turnkey configured is required for signing. Expo Go and web preview only support public address lookup.
- Both switches default to off. Only the web app on main and the separate phone branch carry their respective UI. Keep the shared files in `src/lib` (stellarWallet, stellarAccess, useStellarWallet and stellarPrivate) and their scripts in sync until the branches converge.

## Checks

From the web app directory, run `npx tsx --test scripts/stellar-wallet.test.mjs` with Node 24. These checks use ephemeral keys and offline responses. They never contact Turnkey or submit transactions.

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

The fixed vault is `CDFAOUIUALKTSGAS67YK67QQIEIMRRGRMC7RMBMW3QQPLJD4656CNJ5X`, [deployed on testnet](https://stellar.expert/explorer/testnet/tx/3dd708a945d9457305687b2a9586671417802df47cc23b0efa9edf6964ef589b) at ledger 6405575. It runs the mainnet build of the vault and verifiers with payrolls (code `efa140ba` and `c12f1108`, gloam-stellar commit 451194d), so testnet exercises the code a mainnet launch would deploy. See `src/lib/stellarPrivate/deployment.ts` for asset and verifier IDs. This deployment caps each deposit at 10 and the vault at 100 per asset. Its withdrawal fee is zero. The review shows maximum network fees. Each staging or prepare transaction is capped at 0.25 test XLM, each shield or withdrawal at 1.5, each transfer or two-note settlement at 6 and each payroll settlement at 25. The combined send limit is 6.75 test XLM across four transactions. This vault keeps each new entry 120 days, the mainnet minimum, so its storage rent is higher than the first two vaults'. On 23 December a payment cost about 1 test XLM and a payroll of 25 people about 12.

A payroll (`flow.ts` "payroll", circuit 7) pays up to 25 people from one note in one transaction, all of them or none. The explorer shows how many payments it made, which the app rounds up to the next 5 with payments of nothing to the payer. The check uses about 95% of a transaction's instruction limit, so if the network turns it down twice the run pays one by one. `scripts/stellar-payroll-testnet.mts` runs one live with throwaway keys.

Backups from the three earlier vaults (`CA27TNJ…` at ledger 6339826, `CD4FDXT…` at ledger 6300168 and `CCWABGPS…` at ledger 6297647) still open with the same connected account. That view supports history and cash-out only. Cash out each old note, lock, create and save a new backup, then shield again if desired. This is a public withdrawal and deposit. No balance moves automatically. Exchange fresh receive codes. Existing backups and receive codes stay bound to their original vault.

The one-note and two-note proofs use circuits 5 and 6. Seal first. The final public input is the Keccak-256 digest of those encrypted bytes with the top three bits cleared. The contract recomputes this field from the memo. Pass only the first five field elements and the memo for prepare2 and settle2. The tree keeps its latest 256 roots internally.

- Sends prefer one sufficient note, then the same-asset pair with the least change. Cash-out returns a whole note. For a combined send, shield 0.4 and 0.6 separately, then pay 0.7. Verify both staging transactions and preparation leave both notes unspent. Only settlement spends both and creates the recipient payment and 0.3 private change. If interrupted before settlement, refresh and review a new send. Staging and preparation may incur network fees.
- After both cash-outs, lock and restore. Expand the selected asset's history. Expect two shields, one two-note send and one cash-out on the sender side. Expect receipt and cash-out on the recipient side. Check a new backup does not show someone else's history.
- Public accounts sign the transactions. Deposits, withdrawals, fees, timing and signing accounts are visible. Transfers conceal the payment amount and recipient in the proof and encrypted memo. Timing and later cash-outs can reveal links.
- The vault persists every successful balance change, including encrypted memos. The client reads eight rows per page (a payroll counts as four), checks root and count, verifies each intermediate tree root and reconstructs activity locally. It does not need the rolling event feed. A changing snapshot gets one read-only retry. An incomplete snapshot blocks payments. Archived entries can require restoration. Testnet resets can erase everything. The [vault runbook](https://github.com/gloamlabs/gloam-stellar/tree/e2651232b4707d5dd1c7254a22043a735d615ba7/experiments/two-input) covers the read-only lifetime inventory. A live restoration drill remains outstanding.
- Proofs use a web worker in the browser and a packaged Expo DOM component on the phone. Each verifies downloaded artifacts against the hashes in `pins.ts` before proving locally. Client code adapts [Gloam's Stellar client](https://github.com/gloamlabs/gloam-stellar/tree/8e93b72/tools/client), the Gloam PQ prover and the SDK's v2 encrypted payment format.

## Private accounts and the relay

The screen above uses the older kind of account: a random backup, bound to one public account that signs and pays for everything. The library also has the kind the main app will use.

- **The account** (`account.ts`, `openAccount` in `keys.ts`) comes back on sign-in. Its seed is made from the person's own wallet's signature, or from a Gloam wallet's passkey or backup code, as on Solana and Starknet. Any public Stellar wallet can add to it, and it finds its deposits from all of them.
- **The relay** (`relayServer.ts`, `/api/stellar/relay`) sends its payments and cash outs and pays the fee, so the person's public wallet never appears in them. The proof fixes the notes, the amounts, the message and the recipient, so the relay can send a move as it was made or not at all. It checks the proof, the notes and its caps before it pays for anything.
- **Networks** (`stellarNet.ts`): each vault names its own, and codes for one are refused on the other. Mainnet is off until `MAIN_VAULT` in `deployment.ts` is filled in, whatever the environment says. `scripts/pin-stellar-vault.mts <deployment.json>` fills it, with the exit factory, after checking the deployment against the network.

`selftest-stellar-relay.mts` checks all of this offline. `stellar-relay-testnet.mts testnet` runs it for real on testnet with throwaway keys, in a little over two minutes: two deposits, a two-note payment, securing it, splitting a note, the same cash out twice at once, and three altered moves that must be refused.

## To and from other networks

USDC goes out to and comes in from other networks over Circle's CCTP (`cctp.ts` has the rules, `cctpOut.ts` and `cctpIn.ts` the exact bytes, `cctpServer.ts` the relay's side, `cctpClient.ts` the page's). Everything here is public except which private account a cash out came from.

- **Out.** A cash out pays an exit: a contract address made from its terms (network, recipient, the most Circle may take, the delivery instruction and a salt) that can only burn USDC to that recipient (`contracts/gloam-exit` and `contracts/gloam-exit-factory` in gloam-stellar). Anybody may have it sent on, and nobody can send it anywhere else. The relay does it as soon as the cash out lands. Circle then delivers it and keeps its fee from what arrives.
- **Found again.** The salt comes from the account's keys and the spent note, so a cash out that stopped half way is found by any device that opens the account: from the browser's own sealed record, or the vault's history with the terms Gloam's server kept, or, with neither, the network and address the person types. The page checks each against the exit's address.
- **In.** The person's wallet on the other network burns USDC to Circle's forwarder on Stellar, which pays their Stellar wallet. That wallet needs USDC turned on first: the page checks before it asks for the burn. The transfer is kept in the browser, or can be pasted, until the relay has delivered it. The normal add follows.
- **No way back.** There is no way to undo an exit. If Circle paused, or asked more than the terms allow, the money would wait there until that changed. The server reads Circle's pause, limit and fee, and screens the recipient, right before the relay sends a cash out. It can't see Circle's own list of blocked addresses: USDC sent to one of those would stay undelivered.

`exitFactory` for each network is in `cctp.ts`. Mainnet's is null until it is deployed, which hides the way out; the way in doesn't need it. `selftest-stellar-cctp.mts` and `selftest-stellar-cctp-client.mts` check all of this offline. `stellar-cctp-testnet.mts testnet` runs both ways for real with throwaway keys, including a cash out cut off half way and found again.

## Storage renewal

The [testnet workflow](https://github.com/gloamlabs/gloam-stellar/actions/workflows/stellar-testnet-renewal.yml) is scheduled daily at 04:23 UTC on `pq-verifier`. It checks the vault, history, roots, spent and commitment markers and verifier dependencies. Entries below 500,000 remaining ledgers are extended toward 1,000,000 with a disposable Friendbot account. A second inventory checks the result.

The workflow checks all four vaults. Only the first deployment has separate root entries. Prefix a local command with `STELLAR_VAULT=december`, `STELLAR_VAULT=previous` or `STELLAR_VAULT=legacy` to inspect or renew an earlier vault. In `gloam-stellar/tools/client`, use Node 24 and run `node src/history-lifetime.ts` to inspect or `node src/history-lifetime.ts --auto-testnet` to renew due entries. Investigate a failed run promptly. Extension cannot recover an archived entry or survive a testnet reset. The local restoration rehearsal is described below.

## Regression runs

Run `npx tsx --test scripts/stellar-private.test.mts` offline after installing tsx. Run `npx tsx scripts/stellar-testnet.mts testnet XLM` or replace XLM with USDC for a real testnet round trip. Each live run uses fresh disposable accounts, Friendbot, and for USDC a testnet exchange path. It signs and submits testnet transactions. No existing wallet or mainnet funds are used.

Append `pair` after the asset for a combined spend. Earlier vault runs for two-input [XLM](https://stellar.expert/explorer/testnet/tx/a6ed30c1bf098df78516e64eee27394c4f7249acbf0389c571f0b95cee076906) on the web library and [USDC](https://stellar.expert/explorer/testnet/tx/1ed404c7fa0608085dfa005cdadee78353c33598a05db30bacef3042b96fcf26) on the mobile library ran under Node. Both verified change, withdrawals, empty spendable balances and restored activity. The Expo export generated all four proof types in Chromium and WebKit using local copies of the pinned assets.

Run `node scripts/stellar-view-only.mjs` against the same local server with Node 24 to check invalid addresses, view-only controls and a failed balance refresh on desktop and a narrow phone. This check never signs transactions.

With the web app running on localhost port 3000 and Playwright Chromium and WebKit installed, run `node scripts/stellar-browser.mjs testnet XLM` and then `node scripts/stellar-browser.mjs testnet USDC` from the web app directory. XLM starts on desktop and USDC starts on mobile. The USDC run checks wrong-network and rejected signatures before enabling trustlines. Each run creates two fresh test wallets, signs through a local adapter and waits for the actual network. It checks both sides of a combined payment, reloads before cash-out and checks the history view at 1366 and 375 pixels.

## Previous single-input vault

The web and phone libraries completed [XLM](https://stellar.expert/explorer/testnet/tx/7e3a06d0a28f1bc53f16500fc12f9a225256cff4041047057b7f3ce148418ac5) and [USDC](https://stellar.expert/explorer/testnet/tx/a96a69568dba535e986031310fa0fd1b875efe38771432fd5b9faf27a90f7509) round trips under Node. The web UI completed a [desktop send](https://stellar.expert/explorer/testnet/tx/63a33988ca682cac468a4a316b9eb1bb5580ea7382867c4a687cceb421391d6a) and [phone-width WebKit cash-out](https://stellar.expert/explorer/testnet/tx/53492fae606c2a8cc9063f6bfe39bcb95c84516c0d2f5b4c02d814498ddb0b27) with a test signing adapter. Real Freighter, Turnkey and native device approval and cancellation checks remain release requirements.

## Archive and scale checks

Use the [protocol 30 archive rehearsal](https://github.com/gloamlabs/gloam-stellar/tree/3272ed536ceab3c1810e97a22ed13d803e5a9fd2/tools/archive-rehearsal)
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
overlap, extends a copy of the tree, then replays the wallet over the updated
history. The append timing measures tree verification only. A new unlock
starts cold. No history or decrypted notes are saved by the cache.

### Public record directory

For 5,000 records a current directory gives one unsigned vault simulation
and 25 direct Stellar RPC storage reads of up to 200 keys each, with at most
three in flight. There is one separate GET to `/api/stellar/history-ids`.
These counts exclude network identity, health checks and retries. An unchanged
session reads one page and a single append takes two. The offline harness
decodes generated XDR batches in reverse response order and checks the same
payments and spent flags. It excludes HTTP latency and index construction.

The directory lists public record IDs in oldest-first order. The client
sends no wallet address or memo to the directory. Clients take the first cursor from the
pinned vault and verify every requested contract key, derived ID, previous
pointer down to zero and all original journal checks. A read is the journal
as of its first page: entries that land meanwhile come with the next refresh.
A stale prefix costs extra pages. Missing or invalid batches fall back to
ordinary contract reads, up to 625 pages at 5,000 records. Batching is for
cold reads with at least 16 records left and at most 50,000 directory IDs.

The server caches public IDs in memory and in the existing Redis cache when
configured. After event retention expires it can resume a bounded walk of
the permanent journal over successive requests. A 503 while warming is safe.
Run `npx tsx --tsconfig tsconfig.json scripts/stellar-bulk-check.mts` for a
read-only testnet comparison on a journal of at least 24 records.


Run both browser engines with Playwright Chromium and WebKit installed.

```sh
dir=$(mktemp -d)
npx esbuild scripts/stellar-history-bench.ts --bundle --platform=browser --global-name=HistoryTest --outfile="$dir/bench.js"
node scripts/stellar-history-browser.mjs "$dir/bench.js"
```

WebKit runs at a 375 pixel viewport. This measures the browser engine on the
host computer. Check native device performance separately.
