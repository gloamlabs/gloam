# Phone payment testnet validation

Status at 16 December 2026: **local fork flow passed**. Public-testnet and native
transaction E2E remain open. Recovery fixtures, desktop proof checks and the
local fork run are separate evidence. No user funds or wallet keys may be used
for this continuation.

## Local fork evidence

`scripts/fork-multi-send.mts` starts its own Anvil fork of Base Sepolia pinned
at block **72,341,821**, on a random localhost port. It reads public upstream
state only. Every transaction is local; its hashes are not public explorer
hashes. Payer/recipient note, receive and recovery material is fresh, memory-only
and discarded on exit. The script never loads dotenv or user wallets.

The actual phone WebView scripts run in Node's VM, with the pinned local PQ
artifacts, real verifiers and vault bytecode. The phone planner, encrypted
note/journal stores, resume logic, memo history, history grouping and recipient
secure adapter are used. Anvil impersonation stands in for the relay;
in-memory encrypted services stand in for backup transport. The test network
is injected only into this standalone process, never the product registry.

Passed sequence:

1. Mint local test USDC through the forked token's minter and shield **4 + 3
   USDC**. Check the local tree root against the contract after every insertion.
2. Prepare two real payment proofs for **6 USDC + 1 USDC change**. Stage oversized
   proofs and send the exact vault calls. Lose the first transfer's reply after
   its receipt; reopen the encrypted stores and resume. Exactly two payment
   transfers land, including after another explicit resume.
3. Lose a memo reply after its receipt; reopen the journal and recover from
   actual memo-board logs. Exactly two memos, each decrypting to the correct
   recipient, vault, asset and grouped part. The received total is 6 USDC.
4. Decrypt the payer backup into a separate note store and reconcile it against
   actual spent state: only the 1 USDC change is live. Secure both recipient
   notes through the phone's `planSecure` / `executeSecure`, with a separate
   encrypted store and recovery key. The payer key cannot open that backup.
5. Plan and prove three cash-outs, then execute the staged contract calls.
   Recipient receives **5.985 USDC**, payer receives **0.9975 USDC**, vault fees
   are **0.0175 USDC** (this testnet vault's observed fee). Deposited liability
   returns to zero; the vault's USDC balance equals its fees. All seven
   nonzero notes consumed across payment/securing/cash-outs are spent.

Public-only evidence is saved in
`test-results/local-base-sepolia-2026-12-16.json`: **22 successful local receipts**,
proof sizes/timings, fee totals and process peak RSS. Proof calls took 168–722 ms
in this desktop run; peak Node RSS was 441,232 KiB. These are not phone timings
or native memory measurements, and receipt/RPC wait time is separate.

The harness simulates interruption by losing replies and recreating encrypted
store instances in one process; it is not a native process-kill test. Paths
come from the locally reconstructed tree, not the production leaf service.
Shielding calls the real proof/contract directly; cash-outs use the real planner,
proof and relay encoding but do not run production screening or `executeCashOut`.
No HTTP relay authorization, remote backup authentication, faucet funding,
native signing/UI, biometrics or live public-testnet broadcast is covered here.

### Findings

- **Phone bug fixed:** relayed-spend dry runs attached the user's wallet as
  `eth_call.from`. Anvil's Base fork refused a recipient with zero ETH before
  checking its valid proof. The shared transfer/unshield check now omits that
  account; these contracts authorize with the proof and do not use `msg.sender`.
  The full rerun passed without funding the recipient with ETH. Deposit and
  other sender-dependent simulations retain their existing paths. RPC errors
  still fail closed; this does not guarantee every RPC accepts simulation with
  its default sender. No state overrides or fake success are used.
- **Public-testnet blocker:** `eth_getCode` at the canonical `GloamProofStage`
  address `0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2` returned empty at the pinned
  block. The script compiles unchanged helper source and deploys it at a new
  address **only locally**. Public relay/staging readiness is still unverified.

Reproduce from `mobile/` with Node 24, Foundry `anvil`/`forge` installed under
`~/.foundry/bin`, solc 0.8.24 and a tsx installation:

    tsx --tsconfig tsconfig.json scripts/fork-multi-send.mts
    node_modules/.bin/tsc -p scripts/tsconfig.fork.json

The harness sets its own process-local test flags, reads circuit artifacts from
`../app/public/circuits`, allows application HTTP only to its own fork, and kills
its Anvil child/removes temporary compiler artifacts on exit. No key files or
private note dumps are written. The separate four-case offline regression is
`scripts/selftest-spend-dry-run.mts` (transfer/cash-out serialization, contract
revert and RPC failure). App TypeScript, both script typechecks, full ESLint,
explicit .mts lint and the 15 synthetic multi-send integration cases pass.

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
