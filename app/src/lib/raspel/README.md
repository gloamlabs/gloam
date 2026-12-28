# Local minimum checks

The EVM app at `/app/disclose` uses Raspel by default for **At least** and **Payment → Only show it was at least**. The browser commits a question in one IndexedDB transaction before comparing the minimum or calling a prover. This includes requests the wallet cannot meet. If the worker or storage fails the check stops. Proof failures after the commit do not refund the question. The user must explicitly share any resulting proof.

For funds, use all eligible notes in the selected asset, chain and vault. Above four notes the check stops before admission because the current circuit cannot represent the group. For receipts, use the received note. Both use the same marker namespace. Exact repeats across readers are allowed. A different minimum, changing any member of an overlapping set, or switching between receipt and funds on the same note is blocked in either order. Disjoint sets are independent. This is a conservative one-question rule, with no numerical support floor or protection against what the first question alone can reveal.

The host checks the local proof fields against its public signals. Subject IDs are digests of public spend markers. The question ID covers chain, pool, asset and the exact minimum in base units. Receipt questions have a separate type tag. The SDK also binds the sorted subject set. The demo has a separate namespace. No private note amounts, secrets, readers or proof blobs are passed into the worker. Digests remain linkable and guessed values can be tested against them. Handle the local history as sensitive metadata.

Raspel checks the proposed disclosure. Gloam continues to make and verify the underlying proof. If the check fails, the UI never offers a share token. A crash after commit may charge a proof that was never shared. The existing note marker for cash-out protection remains in place. Unrecorded earlier proofs, explicit exact disclosures, related notes with new markers, other origins or devices, and proof creation outside this screen are outside this policy. Clearing or losing browser storage resets the record. The history is not part of a wallet backup.

## Source and reproduction

The checked-in files come from [Raspel 17c1564](https://github.com/gloamlabs/raspel/tree/17c156430d71d6889b8db64eda4b3c9c7591d08f/sdk). Build the SDK in a sibling checkout with Rust 1.97.1, the wasm32-unknown-unknown target, Node 24 and the locked dependencies. From the Gloam repository root, compare the files with the following commands.

```sh
(cd ../raspel/sdk && npm ci --ignore-scripts && npm run build)
cmp ../raspel/sdk/src/index.ts app/src/lib/raspel/browser.ts
cmp ../raspel/sdk/dist/worker.js app/public/raspel/v1/worker.js
cmp ../raspel/sdk/dist/raspel.wasm app/public/raspel/v1/raspel.wasm
cmp ../raspel/LICENSE app/public/raspel/v1/LICENSE.txt
```

Wasm SHA-256 for this build is `78180e4c72e77a4e9b92f3111c6ec46c1ddd1f89fa4069516d0367a69728dd92`. Treat the SDK client, worker and Wasm as one release. Preserve the existing session namespace and check compatibility before upgrading.

## Tests

From `app/`, run the local proof check and the separate demo UI test. The first generates and verifies four Groth16 proofs with synthetic notes and the test circuit. The second uses Gloam's recording demo and the real Raspel worker. Neither sends funds.

```sh
../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-raspel-funds.mts
NEXT_PUBLIC_SHOW_TESTNETS=1 pnpm exec playwright test e2e/raspel.spec.ts --workers=1
```
