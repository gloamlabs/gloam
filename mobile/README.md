# Gloam mobile

## Native wallet integration, 18 December 2026

The phone uses the EVM wallet engine from feat/mobile-pq-vaults at 32107fc73.
Runtime 2 requires a native rebuild for the camera and proving WebView. Do not
send the bundle to runtime 1. A signed-in wallet reads its encrypted backup when
opened, when returning to the foreground, and every minute while active. Pull
down to retry. Matching wallet backups use the current low-s derivation followed
by both earlier signature forms. Only a definite missing record allows fallback.
An existing passkey requires an associated build and a compatible authenticator.
A personal-team iOS build cannot use the site's passkeys.

The native EVM list covers Base, Ethereum, BNB Chain, Elysium, Robinhood Chain
and Tempo. History includes backed-up incoming notes and this phone's activity.
The backup does not contain all outgoing web receipts. Solana and Starknet
private balances have separate formats. Stellar testnet stays isolated.

The preview profile uses live reads and transaction simulation. It cannot submit
EVM payments or create a backup. The production profile from the native branch
requires both money flags. No deployment or real transfer is part of verification.

For a local iPhone release, set `GLOAM_DEVICE_RELEASE=1` at both prebuild and
archive time with the two public Turnkey IDs, `EXPO_PUBLIC_MONEY_LIVE=1`,
`EXPO_PUBLIC_MONEY_SEND_LIVE=1` and `EXPO_PUBLIC_STELLAR_TESTNET=0`. This
build uses runtime `2-device` with remote updates disabled. Run
`node scripts/selftest-device-release.cjs` to check the configuration.
Only a restored wallet can spend. A snapshot remains read-only.
Auto-secure payments in Settings also handles pending refunds. It starts
off and must be enabled again after sign-out or a process restart.

Delete account (Settings) works for real accounts, as the App Store requires.
It refuses while the account holds anything it can see: private notes, wallet
balances, payments arriving, open bring-ins, and the Solana and Starknet
accounts on the phone, read again when it opens. A read that fails counts as
not empty. Accounts the phone hasn't added and browser-only money on gloam.trade
are named in the warning, because the phone can't see them. Use the manual
snapshot only for viewing amounts if native recovery is unavailable. It cannot
authorize payments.

## Earlier continuation checkpoint, 16 December 2026

This branch contains the on-device post-quantum money engine and EVM vault
integration. It is not ready for store submission. Existing network and sending
flags still control behavior; no deployment settings or wallet credentials were changed during
this continuation, and no user funds were moved.

- The engine makes post-quantum shield, send and cash-out proofs in its local
  WebView/WASM runtime. The earlier web notice opened a fixed gloam.trade URL;
  it did not upload note secrets or witnesses for remote proving.
- Both vault generations are read. Deposits target the new vault; old notes have
  a move flow, and old claim links and cash outs retain their original vault.
  Long payment requests now preserve post-quantum recipient keys.
- Multi-part Send is connected to the SDK planner, encrypted recovery journal,
  reservation checks, resume UI and grouped recipient history. It is on by
  default; `EXPO_PUBLIC_MULTI_SEND=0` turns it off for a build.
  Existing vaults execute separate private transfers, not an atomic note merge.
  An interrupted part is only ever retried with its own saved proof, which the
  vault accepts once. Home shows a payment that stopped partway.
- The development proof screen now requests a post-quantum deposit proof and
  reports its timing, proof size and WASM allocation. Allocation is not total
  process peak memory, and the screen's binding check is not a verifier call.
- A pinned local Base Sepolia fork passed real-contract multipart payment,
  lost-reply recovery, recipient securing, encrypted backup checks and cash-outs.
  It caught a gasless-recipient simulation bug, now fixed. See
  `TESTNET-VALIDATION.md` for receipts, reproduction and the remaining public
  testnet/native gaps. No public transactions or release changes were made.

Validation: TypeScript and Expo ESLint pass. Payment journal: 21 synthetic
scenarios; multi-send integration: 15; memo-history recovery: 10; earlier actual
desktop PQ engine: 47. History,
recovery, backup and receive regressions pass. The recovery screen was checked
in the browser through Send, including an empty available balance, partial
completion, memo delivery state, explicit confirmation and cancellation.
Isolated iOS and Android cold-restart checks reopened four encrypted journal pages and
finished two simulated parts without duplicate submissions. The iOS check caught and
removed a dependency on auth initialization for native secure randomness.
Eight additional failure checks passed on both simulators and Node. See
`RECOVERY-CHECKS.md` to repeat them and `CONTINUATION.md` for evidence and remaining
native/testnet validation. These tests use public fixture keys and simulated transfers.
Message-history scans also persist bounded progress across native restarts,
with block-hash checks before reusing a checkpoint. Public-testnet transaction
validation remains outstanding; see `TESTNET-VALIDATION.md`.

An iOS simulator build and Metro bundle succeeded. The development proof page
rendered, and the new saved-payment fixture rendered after a fresh iOS Metro bundle. The current computer-control interface cannot address Simulator, so no
button-driven proof timing is claimed. The unsigned simulator's keychain error
is resolved by the public fixture Xcode build in `RECOVERY-CHECKS.md`. Native
secure-key restart and missing-key refusal passed on both platforms, using only
separate test services/public keys. Android's local debug build succeeded on
the API 36 arm64 `gloam_test` emulator; no physical-device proof timing is claimed.


The Gloam app for iOS and Android. Private by default: one private balance, and the basics only.

- Send privately to an @name, an address, or as a claim link
- Receive with a QR code, your @name or a payment link
- Add money from a wallet, another chain or an exchange
- Cash out to a public wallet
- Receipts for every payment, and Prove: a link that shows one payment and nothing else
- History by day, Settings (Face ID, hide amounts, backup, alerts without amounts)

Payroll, swaps and partner tools stay on [gloam.trade](https://gloam.trade).

Demo builds without wallet configuration use sample balances. The preview profile uses the real EVM reader and requires the Turnkey IDs for sign-in.

## See it

```bash
npm install
```

**In the browser** (fastest, sample sign-in):

```bash
npx expo start --web
```

**On your phone with Expo Go** (sample sign-in, no Live Activities): install Expo Go, then

```bash
npx expo start
```

and scan the QR code with the Camera app (iPhone) or Expo Go (Android). Phone and Mac on the same Wi-Fi.

**A real build on your iPhone** (real sign-in, Liquid Glass, Live Activities): plug the iPhone in, trust the Mac, turn on Developer Mode (Settings > Privacy & Security), then

```bash
npx expo run:ios --device
```

Xcode signs it with your Apple Developer team (Xcode > Settings > Accounts). It has to be the paid team: the app asks for Sign in with Apple and the gloam.trade passkey domain, which a free Apple ID can't sign.

**View a read-only snapshot** is the fallback on Home when native recovery fails. Inside it, **Sync from web** opens www.gloam.trade in the default browser with a random request in the fragment. When the matching embedded wallet shows the expected holdings, tap **Send balance to my app**. Each side signs a one-use balance message. Only encrypted amounts come back using the app scheme. The request expires in three minutes and is lost on app termination. No passkey or backup export is needed. This route requires the same embedded account in both apps and deterministic signatures. The timestamp is when the browser assembled the view. Sync again for changes.

Alternatively, choose **Load wallet backup** within this fallback. This signs the fixed web wallet recovery message, fetches the encrypted backup and opens it locally. Only summary amounts stay in memory across tabs. Refresh reads the latest saved copy. The reader never writes a backup or submits transactions.

The snapshot covers recognized vaults and assets in `src/lib/balanceAssets.json`. Keep these addresses, symbols and decimals in step with the web registry. It supports the web v2 wallet message with both key derivations. Passkey-only and original-message backups, Solana, Starknet, public wallets and transaction history are outside this view. It does not verify spends after the backup. Check the web wallet before spending. Missing backups or prices must never become zero balances.

Run `tsx --test scripts/saved-balance.test.mts` against a disposable web compatibility vector. Never put a real signature or backup into a fixture.

**iOS Simulator**: Xcode needs its iOS platform once (a large download), then

```bash
xcodebuild -downloadPlatform iOS
npx expo run:ios
```

**Android phone**: turn on USB debugging, plug it in, then `npx expo run:android`.

## Sign-in (Turnkey)

Same Turnkey organization as gloam.trade, so the same email opens the same Gloam wallet on both. Copy `.env.example` to `.env.local` and fill in the two public ids (the web's `NEXT_PUBLIC_TURNKEY_*`).

Sign-in and recovery requirements

- **Google**: an OAuth web client in Google Cloud, its id in `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and that client id added in the Turnkey dashboard. The Gloam OAuth client allows `https://oauth-redirect.turnkey.com?scheme=gloam`. The SDK adds the query string. Google takes that redirect for the client (checked 19 Dec 2026), so the button shows whenever the client id is set, and stays hidden without it.
- **Apple**: Sign in with Apple on the App ID `trade.gloam.app` (app.json already asks for it), and the bundle id allowed for Apple in the Turnkey dashboard.
- **Passkeys**: they belong to `gloam.trade`, like on the web. The iOS build needs the signed Associated Domains entitlement for `webcredentials:gloam.trade` and a matching entry in `https://gloam.trade/.well-known/apple-app-site-association`. Android needs the corresponding app signing key in `/.well-known/assetlinks.json`. A personal-team iPhone build lacks both the passkey association and Apple sign-in.

Email sign-in identifies the EVM wallet. Wallet-signature and passkey backups are separate. From a signature backup, open Settings → Passkey backup. On a supported build, paste the public address from web Receive, then choose the existing recovery passkey. The phone checks the address locally before switching. Local payment records or active auto-receive block a switch. Never create a replacement backup to resolve missing activity. On a personal build use the browser for the passkey balance and history. A snapshot only contains display amounts.

Built with Expo (SDK 58) and React Native. Type is Aeonik.
