# Phone payment testnet validation

Status at 16 December 2026: not an end-to-end pass. Recovery fixtures and the
desktop proof checks are separate evidence. No user funds or wallet keys may
be used for this continuation.

## Current integration gap

`src/money/config.ts` lists only six mainnets. `paymentView`, saved-run network
resolution and the rest of the money layer use that list. `GLOAM_ORIGIN` is
fixed to `https://www.gloam.trade`; relay, encrypted recovery backup and proof
leaf requests use the product origin. Enabling money flags alone does not
create a testnet environment.

Next implementation needs an explicit development-only network/service setup,
with chain/vault checks before signing, isolated note/key services and disposable
accounts. Do not add testnet defaults to release profiles or substitute a
mainnet account. A local testnet fork is useful intermediate evidence but must
be reported separately from a real public-testnet transaction and native flow.

## Candidate public testnet: Base Sepolia

Source records: `packages/sdk/src/pq.ts`, `app/src/lib/networks.ts`, and
`contracts/deployments/base-sepolia.json`. The deployment JSON describes the
older Groth16 vault; the SDK identifies the newer PQ vault below.

Read-only preflight on 16 December via
`https://base-sepolia-rpc.publicnode.com` returned chain id **84532** and block
**72,341,821**. `eth_getCode` at that block returned:

| Contract | Address | Code bytes |
| --- | --- | ---: |
| PQ vault | `0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c` | 11,949 |
| Memo board | `0x01B3172d9900Cb26d57E986429b9b23854c74598` | 458 |
| Test USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | 1,798 |

This checks network identity and code presence, not verifier equivalence, active
asset limits, relay availability or funding. Those need their own checks.

## Required transaction evidence

Use freshly generated disposable payer/recipient/recovery material. Fund only
with faucet assets (or local-fork balances, explicitly labelled). Then:

1. Make two shielded deposits, verify receipts and exact commitments.
2. Pay an amount requiring both notes; decrypt both recipient memos and verify
   the grouped total and change against actual contract state.
3. Interrupt after the first transfer, restart the phone and explicitly resume.
   Count on-chain nullifiers/outputs and relay submissions to exclude repayment.
4. Interrupt memo delivery, resume history scanning, and verify both encrypted
   messages arrive without new transfer submissions.
5. Cash out recipient/change notes and verify net amounts and fees.
6. Restore from the encrypted backup into a separate disposable store and
   verify ownership/state without exposing secrets in artifacts.

Keep chain ids, addresses, public hashes, receipts, timings, peak memory and
assertion results. Never persist signing keys, note secrets or backup recovery
material in the test report. Physical-device biometrics, actual sign-in account
switching and background proof termination still require separate coverage.
