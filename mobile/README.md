# Gloam mobile

The Gloam app for iOS and Android. Private by default: one private balance, and the basics only.

- Send privately to an @name, an address, or as a claim link
- Receive with a QR code, your @name or a payment link
- Add money from a wallet, another chain or an exchange
- Cash out to a public wallet
- Receipts for every payment, and Prove: a link that shows one payment and nothing else
- History by day, Settings (Face ID, hide amounts, backup, alerts without amounts)

Payroll, swaps and partner tools stay on [gloam.trade](https://gloam.trade).

These demo flows are for web preview and Expo Go. Signed-in device builds show a read-only wallet backup instead. Stellar testnet is separate.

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

**Sync from web** opens www.gloam.trade in the default browser with a random request in the fragment. When the matching embedded wallet shows the expected holdings, tap **Send balance to my app**. Each side signs a one-use balance message. Only encrypted amounts come back using the app scheme. The request expires in three minutes and is lost on app termination. No passkey or backup export is needed. This route requires the same embedded account in both apps and deterministic signatures. The timestamp is when the browser assembled the view. Sync again for changes.

Alternatively, choose **Load wallet backup** on Home. This signs the fixed web wallet recovery message, fetches the encrypted backup and opens it locally. Only summary amounts stay in memory across tabs. Refresh reads the latest saved copy. The reader never writes a backup or submits transactions.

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

Still to switch on, outside the code:

- **Google**: an OAuth web client in Google Cloud, its id in `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and that client id added in the Turnkey dashboard. Authorize the exact Turnkey redirect with the gloam scheme on that client. Set `EXPO_PUBLIC_GOOGLE_MOBILE_REDIRECT_READY=1` only once configured. Otherwise the button is hidden.
- **Apple**: Sign in with Apple on the App ID `trade.gloam.app` (app.json already asks for it), and the bundle id allowed for Apple in the Turnkey dashboard.
- **Passkeys**: they belong to `gloam.trade`, like on the web. Apple and Android read `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` from `https://gloam.trade` without following redirects, and the bare domain redirects to www today. It needs to serve those two files itself, with the Apple Team ID and the Android signing key.

Built with Expo (SDK 58) and React Native. Type is Aeonik.
