# Gloam mobile

## Continuation checkpoint, 16 December 2026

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
  reservation checks, resume UI and grouped recipient history. It is opt-in for
  test builds with `EXPO_PUBLIC_MULTI_SEND=1`; no release profile enables it yet.
  Existing vaults execute separate private transfers, not an atomic note merge.
  Pending outcomes never trigger a fresh replacement payment.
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

Default builds use sample balances. Explicit money flags enable the real EVM money layer; Turnkey sign-in also depends on build configuration. See the continuation checkpoint above for validated capabilities and remaining work.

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

With the Turnkey ids in `.env.local`, sign-in is real and the app says so on home ("Preview: sign-in is real, balances are samples"). Deposit and receive addresses, the sample recovery phrase and "I already have a wallet" are hidden in that build, so nobody can send real money to a sample address.

**iOS Simulator**: Xcode needs its iOS platform once (a large download), then

```bash
xcodebuild -downloadPlatform iOS
npx expo run:ios
```

**Android phone**: turn on USB debugging, plug it in, then `npx expo run:android`.

## Sign-in (Turnkey)

Same Turnkey organization as gloam.trade, so the same email opens the same Gloam wallet on both. Copy `.env.example` to `.env.local` and fill in the two public ids (the web's `NEXT_PUBLIC_TURNKEY_*`).

Still to switch on, outside the code:

- **Google**: an OAuth web client in Google Cloud, its id in `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and that client id added in the Turnkey dashboard. Until then the Google button says it is coming soon.
- **Apple**: Sign in with Apple on the App ID `trade.gloam.app` (app.json already asks for it), and the bundle id allowed for Apple in the Turnkey dashboard.
- **Passkeys**: they belong to `gloam.trade`, like on the web. Apple and Android read `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` from `https://gloam.trade` without following redirects, and the bare domain redirects to www today. It needs to serve those two files itself, with the Apple Team ID and the Android signing key.

Built with Expo (SDK 58) and React Native. Type is Aeonik.
