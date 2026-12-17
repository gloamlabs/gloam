# Stellar testnet wallet

The public Stellar account is separate from the shielded vault. XLM and USDC here are test assets. Never fund the account with real money. No selection in this screen changes the active Gloam payment network.

## Local setup

- In the web app, set `NEXT_PUBLIC_STELLAR_TESTNET=1` and restart Next. Use `http://localhost:3000/app/stellar` or select Stellar testnet in the network menu. Use the existing web Turnkey configuration for Gloam sign-in. Freighter requires Testnet and explicit access.
- In the Expo app on `feat/mobile-app`, set `EXPO_PUBLIC_STELLAR_TESTNET=1` before starting Metro or building. Open Settings, then Stellar wallet. A native build with Turnkey configured is required for signing. Expo Go and web preview only support public address lookup.
- Both switches default to off. Only the web app on main and the separate phone branch carry their respective UI. Keep the three shared files in `src/lib` (stellarWallet, stellarAccess, useStellarWallet) and their test in sync until the branches converge.

## Checks

From either app directory, run `node --experimental-strip-types --test scripts/stellar-wallet.test.mjs` with Node 24. These checks use ephemeral keys and offline responses. They never contact Turnkey or submit transactions.

Before enabling a release build, verify the following with a dedicated test account.

1. Sign into Gloam with the same identity on both devices. Open with Gloam explicitly. Confirm both devices show the same G address. The first connection adds the Ed25519 path `m/44'/148'/0'` to the existing embedded wallet if absent.
2. Activate a fresh account with Friendbot. Refresh on the other device. Check the public balance against Horizon on testnet.
3. Review and sign the test USDC trustline on one device. Refresh the other. Both should show USDC enabled and no further trustline prompt. Repeat with a fresh test account to exercise the other signer.
4. On web, switch Freighter away from Testnet or change accounts while connected. The connection must clear. Reject a request and confirm no submission. Verify the same logout behavior for Gloam and check native biometric cancellation.
5. In view-only mode, verify no activation or signing controls appear. A missing account, an offline network and a zero balance must remain distinguishable.

Private payments, note recovery and vault signing require separate integration. Never use a demo vault as a deposit destination.
