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

The fixed vault is `CBBLXCV52763HOCW6TYHR5RU4SSE5LOVWXPTG5RL3ECU6EQSSDLJWFCV`, [deployed on testnet](https://stellar.expert/explorer/testnet/tx/1fc5256590d8a5a54a510a3a97bac13b0726808cb5c3bf7aea276aa393ae6808) at ledger 6297146. See `src/lib/stellarPrivate/deployment.ts` for asset and verifier IDs. This deployment caps each deposit at 10 and the vault at 100 per asset. Its withdrawal fee is zero. The app limits network fees to 0.25 test XLM per transaction.

- Sends use one unspent note and return change privately. Cash-out returns a whole note. No cross-asset spends or multi-note combining.
- Public accounts sign the transactions. Deposits, withdrawals, fees, timing and signing accounts are visible. Transfers conceal the payment amount and recipient in the proof and encrypted memo. Timing and later cash-outs can reveal links.
- Recovery depends on complete events from deployment. The public RPC has a rolling retention window. If deployment falls outside it or the network resets, the client pauses. Test backup codes alone cannot replace missing history. Use an archival source and test recovery across the retention boundary before a wider rollout.
- Proofs use a web worker in the browser and a packaged Expo DOM component on the phone. Each verifies downloaded artifacts against the hashes in `pins.ts` before proving locally. Client code adapts [Gloam's Stellar client](https://github.com/gloamtrade/gloam-stellar/tree/80abe3f69c3ca2015dc2d3d67ad5c897f78ed358/tools/client), the Gloam PQ prover and the SDK's v2 encrypted payment format.

## Regression runs

Run `npx tsx --test scripts/stellar-private.test.mts` offline after installing tsx. Run `npx tsx scripts/stellar-testnet.mts testnet XLM` or replace XLM with USDC for a real testnet round trip. Each live run uses fresh disposable accounts, Friendbot, and for USDC a testnet exchange path. It signs and submits testnet transactions. No existing wallet or mainnet funds are used.

The web and phone libraries completed [XLM](https://stellar.expert/explorer/testnet/tx/7e3a06d0a28f1bc53f16500fc12f9a225256cff4041047057b7f3ce148418ac5) and [USDC](https://stellar.expert/explorer/testnet/tx/a96a69568dba535e986031310fa0fd1b875efe38771432fd5b9faf27a90f7509) round trips under Node. The web UI completed a [desktop send](https://stellar.expert/explorer/testnet/tx/63a33988ca682cac468a4a316b9eb1bb5580ea7382867c4a687cceb421391d6a) and [phone-width WebKit cash-out](https://stellar.expert/explorer/testnet/tx/53492fae606c2a8cc9063f6bfe39bcb95c84516c0d2f5b4c02d814498ddb0b27) with a test signing adapter. Real Freighter, Turnkey and native device approval and cancellation checks remain release requirements.

## Native verification on December 17, 2026

Isolated React Native harnesses used disposable signers and the packaged Expo DOM prover to shield 0.1 XLM, send 0.06 and recover the payment and 0.04 change in separate wallets. The [iPhone simulator send](https://stellar.expert/explorer/testnet/tx/604fa9188a908fcf5263c6f5a166581f7f28f95c4a0254b96377d155df8b9360) and [Android emulator send](https://stellar.expert/explorer/testnet/tx/85ee3dcc9473021e2107644307852777bbe8e12d343afe493e226f64e40b01db) both settled. These checks exercise Hermes and the native proof bridge. They do not cover the production authentication UI.

The first simulator run exposed duplicate proof downloads when Expo sent the initial props again. The updated bundle reused the three file requests for each circuit when replaying that event in Chromium and WebKit. Only public artifact downloads are reused. Canceling before proving finishes locks the notes and prevents signing.
