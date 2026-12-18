# Native test payments

This adapter is isolated from the installed wallet and the live web app. Use disposable test wallets only. The existing pairing stays read-only.

## Permission boundary

- A new device and browser key pair sign into a new session. The wallet owner signs the exact selection, value, test vault, device, browser, private wallet fingerprint and sync expiry. The browser opens a matching backup once with the passkey and verifies the selected notes against the vault.
- A grant covers the selected test USDC and its change. These are bearer notes. A copy can still spend after disconnect or expiry. Expiry limits the client session to at most 24 hours. It provides no on-chain revocation. A live design needs a recovery path for change and a way to rotate unspent notes when a device is lost.
- The mirror uses its own encrypted storage. No wallet recovery key, passkey secret, receive identity or full backup goes to the phone. The original backup is never modified. Incoming payments to the original receive key do not automatically fund this grant.
- The phone builds the proof and stores the run locally. The caller must display the full recipient and amount before invoking send or resume. The native adapter requests a local biometric check. A pending run must be resolved before a fresh payment. A failed journal upload can be retried from local events without sending again.
- A separate signed portfolio option enables display sync for the test assets in scopes.ts. Activity, claim status and block-stamped readings can travel either way. A displayed balance never authorizes spending. The spend adapter checks the test vault independently. Clients provide their own local history and readings. No historical indexer is included.

## Reproduce

Run from mobile with Node 24, dependencies installed, Foundry available and the pinned proof artifacts under the repository root. Set GLOAM_FORK_ASSET_ROOT to an equivalent checkout root if needed.

```sh
export EXPO_NO_DOTENV=1
npx --offline tsx scripts/selftest-device-wallet.mts
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts --native
npx --offline tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts
npx --offline tsc -p scripts/tsconfig.fork.json
npx --offline tsc --noEmit
npx --offline expo lint
```

The fork reads Base Sepolia and submits only to local Anvil. The phone engine runs under Node with a disposable identity, simulated confirmation and in-memory mailbox. The browser and phone sessions are separate instances in the same process. The test closes the browser channel, sends twice, recreates the phone session and checks the recipient's encrypted memos. It then pays in the other direction of sync from the browser adapter and checks both views. The second fork command exercises the earlier per-payment approval path.

## Before exposing this in the app

Connect a test-only pairing screen and authenticated persistent transport. Test interrupted enrollment, rollback across cold starts, recovery after session expiry and loss of either endpoint. Verify actual device prompts and browser passkey enrollment. Extend vault coverage only for verified deployments. Keep production disabled pending independent review and the production ceremony.
