# Deploy Gloam to Arbitrum One

Arbitrum One is Offchain Labs' Nitro rollup: mainnet, chain id 42161 (`0xa4b1`), gas paid in
ETH, blocks about every 0.28 s, a minimum base fee of 0.02 gwei. Arbitrum One is born
post-quantum: it launches on the same post-quantum vault every other EVM mainnet moved to on 8
and 9 December 2026 (`ShieldPoolPayments`, its runtime code byte for byte the other chains',
with pq-core's hash-based verifiers behind `PQInputCheck` and a `DualProofVerifier`), owned
from its deploy by the stock `VaultOwnerGuard`, with `GloamProofStage` for cash outs and private
sends too large for one transaction, and the memo board. There is no old vault on Arbitrum One,
so there is no move router and nothing to move. Then Arbitrum One is switched on in the app
behind `NEXT_PUBLIC_ARBITRUM_ENABLED` (off by default).

Only you run the steps that send. No agent holds a key or broadcasts.

Arbitrum already shows in the app as a place money comes from (Bring money over) and as a
cash-out destination (USDC to a wallet on Arbitrum). Both stay as they are with the flag off:
they move money from or to a wallet there, not into a Gloam vault. What this adds is the vault.

## What is different on Arbitrum One

- **Three assets, ETH capped.** Circle's native USDC
  `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` and USDT0
  `0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`, 6 decimals each, with no limit (as on Base), and
  ETH as the native coin (`address(0)`), capped at 11 per deposit and 110 in total. Bridged
  USDC.e is not listed.
- **The stock guard.** ETH here is a real native coin and the vault counts native deposits in
  `deposited[address(0)]`, so `sweepStrayNative` can only send ETH above what backs notes and
  owed fees. `test/DeployArbitrum.t.sol` proves a sweep after a real deposit leaves every note's
  ETH in place, and the fork test (`test_fork_arbitrum`) swept exactly the 0.3 ETH sent outside
  a deposit. That is why Arbitrum One uses `VaultOwnerGuard`, not Arc's guard with no sweep.
- **Size.** The sequencer takes a transaction of at most 95,000 bytes (Nitro's
  `MaxTxDataSize`), smaller than most chains' 128 KB. A deposit (about 61 KB) goes in one
  transaction. A cash out or private send carries a proof of about 152 KB, so the app, the
  relay and the SDK send it through `GloamProofStage`: one write of three parts, then the call.
- **Gas.** ArbOS 61 lets a transaction use at most 32,000,000 gas of execution. On top of that
  each transaction pays for its bytes posted to Ethereum, charged as extra gas units at the same
  price (about 3.27 units a byte today). The wallet's estimate includes both. A deposit goes with
  a fixed 10,000,000 gas limit, so the wallet never estimates it right after its approve.
- **Block numbers.** Inside the EVM, `block.number` is Ethereum's block, not Arbitrum's. The
  after-deploy script takes the deploy block from the receipt (Arbitrum's own), which is what
  the app and the SDK read logs from.
- **Logs.** `https://arb1.arbitrum.io/rpc` keeps every log and takes `eth_getLogs` over at most
  10,000,000 blocks for one address, and answers at most 10,000 logs. The app reads 1,000,000
  blocks at a time (about three days) and splits a range the node refuses; the SDK reads
  10,000,000.
- **No Gloam testnet on Arbitrum.**

## The plan

From the deployer `0xec9993765e249e8e9DC677B7BCB61F78b31c6b60` at nonce 0 (read on
`https://arb1.arbitrum.io/rpc`, 17 December 2026). Each transaction, a create or a call, takes
one nonce, so the addresses hold only if the deployer sends nothing else first. Every one is in
`contracts/deployments/pq-plan.json` under `arbitrum-mainnet.plan`, and
`test/DeployArbitrum.t.sol` checks the table against the nonces. Up to the vault (nonce 22) they
are the addresses Arc plans too, since it is the same deployer on another chain.

| Step | Contract | Address | Deployer nonce |
| --- | --- | --- | --- |
| 5 | PoseidonT3 | `0x62c435CE6886fa91e3b0e91500c6dC9219723457` | 0 |
| 6 | PQDataStore | `0x2B28b693EA3A880085fe582E55B7f0EEC86d3EDB` | 1 |
| 6 | PQShieldVerifier | `0xA0c65bcb9417e07DCd1b1F97F0761B73A73823f6` | 5 |
| 6 | PQUnshieldVerifier | `0x4190336D6018f26354166773A26c05d56864d440` | 11 |
| 6 | PQTransferVerifier | `0xF3681f77570dA1497908c9dfc337f77f74Fae862` | 17 |
| 7 | PQInputCheck (shield) | `0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB` | 18 |
| 7 | PQInputCheck (unshield) | `0x474C66c65878ff4A43070ab0EDa7A6650b3B1871` | 19 |
| 7 | PQInputCheck (transfer) | `0x2dCF76cB1cD70d3f735958779e2e8266EE7038e6` | 20 |
| 7 | DualProofVerifier | `0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79` | 21 |
| 7 | ShieldPoolPayments (the vault) | `0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210` | 22 |
| 7 | VaultOwnerGuard | `0x984277ab3BF691b1d52CA3d08a826f674354047c` | 29 |
| 8 | GloamPayMemo | `0xE7A187d36c64ABc93512787155a994BCF5D1D6Fa` | 34 |
| 9 | GloamProofStage | `0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2` | 35, through the CREATE2 deployer: the same address on every chain |
| 1 | Gloam Owner Safe (guard controller) | `0x8E74b2b85b40f36771f92392b42BBaeacDC75507` | replayed |

Nonces 2 to 4, 6 to 10 and 12 to 16 write the circuit data (13 data contracts, at addresses the
PQDataStore's own nonces give); 23 to 28 are the vault's settings (limits on, the shield
checker, the ETH, USDC and USDT0 limits, the fee); 30 to 33 hand the vault to the guard, end
setup, have the guard take it, and offer the guard to the Safe.

Fee 0.5% to the treasury `0xB3900ac9350903218e4c7597bAb0f008F01B30B8`. Relayer
`0xb1E994586E62994648a0b866BF33F2EDd942512e`. The vault's code hash is `0x6c08d853…629d`, the
same as every other chain's vault.

**The Safe is not on Arbitrum One yet.** `cast code 0x8E74…5507` answered `0x` at block
534,162,762 (17 Dec 2026). An `eth_call` of its creation calldata to Safe 1.5.0's factory there
returns `0x8E74…5507`, so step 1 creates it at the same address with the same three signers.
The vault deploy refuses a controller with no code, so step 1 comes before step 7.

**Deposit limits.** In `contracts/deployments/pq-plan.json` (`arbitrum-mainnet.assets`):

| Asset | Per deposit | In total |
| --- | --- | --- |
| ETH (native) | 11 | 110 |
| USDC | no limit (`type(uint128).max`) | no limit |
| USDT0 | no limit | no limit |

The stablecoins follow Base. ETH follows Robinhood Chain's ETH cap (11 and 110), the cap Gloam
already runs for ETH on another Arbitrum Nitro chain: the vault is new, the post-quantum
verifiers have had no outside review, and ETH is the one asset here whose price moves, so its
exposure stays bounded (about $15,800 a deposit and $158,000 in all at $1,440) until the vault
has run a while. Lowering later is instant through the guard; raising waits the 3-day timelock.
For other limits, edit `perDeposit` and `total` before step 7 (ETH in 18 decimals, the
stablecoins in 6). The deploy refuses an ETH per-deposit limit under one whole ETH, an uncapped
ETH, or a stablecoin per-deposit limit under one whole unit.

## Cost (measured)

`./arbitrum-mainnet-rehearsal.sh` on a fork of block 534,166,323 (17 Dec 2026), at 0.02 gwei.
anvil counts execution gas only; the posting to Ethereum is added below.

| Step | Gas | ETH |
| --- | --- | --- |
| 1. Safe replay | 306,200 | 0.000006 |
| 5. PoseidonT3 | 2,157,126 | 0.000043 |
| 6. Verifiers, 17 transactions (largest 5,381,578) | 62,414,399 | 0.001248 |
| 7. Vault, 16 transactions (largest 3,686,378) | 5,994,496 | 0.000120 |
| 8. Memo board | 152,323 | 0.000003 |
| 9. GloamProofStage | 618,634 | 0.000012 |
| 10. Safe accepts the guard | 28,184 | 0.000001 |
| Total execution | 71,671,362 | 0.001433 |
| Posting to Ethereum (about 400 KB of code and data) | | about 0.00003 |
| Total | | about 0.0015 (about $2.10 at $1,440) |

No transaction's gas limit came near Arbitrum One's 32,000,000 cap. The deployer, funded with
0.02 ETH, had 0.0196 ETH left after the fork's run.

## Check first (stop if any fails)

All held on 17 Dec 2026. Run them again on the day.

```bash
export RPC_URL=https://arb1.arbitrum.io/rpc
cast chain-id --rpc-url $RPC_URL                                                            # 42161
cast nonce 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 --rpc-url $RPC_URL                     # 0
cast code 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 --rpc-url $RPC_URL                      # 0x until step 1
cast code 0x4e59b44847b379578588920cA78FbF26c0B4956C --rpc-url $RPC_URL | wc -c               # the CREATE2 deployer is there
cast code 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2 --rpc-url $RPC_URL                      # 0x until step 9
cast code 0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210 --rpc-url $RPC_URL                      # 0x until step 7
cast call 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 'symbol()(string)' --rpc-url $RPC_URL    # "USDC"
cast call 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 'decimals()(uint8)' --rpc-url $RPC_URL   # 6
cast call 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9 'decimals()(uint8)' --rpc-url $RPC_URL   # 6
cast gas-price --rpc-url $RPC_URL                                                            # about 20000000 (0.02 gwei)
```

## Steps

From `contracts/` in a fresh worktree of `main` (with `pnpm install` done, and
`cd circuits && npm install` for step 5).

0. **Rehearse on a fork.** No key, nothing leaves your machine (step 3's file first):
   ```bash
   ./arbitrum-mainnet-rehearsal.sh
   ```
   It starts anvil on a fork of Arbitrum One, replays the Safe, deploys everything from the
   planned deployer with the real scripts, checks each contract lands at the plan's address and
   no gas limit is over the 32M cap, checks the read-back refuses to run before the Safe accepts
   the guard, has the Safe accept it, and runs the read-back into a temp folder. It must end
   with "Rehearsal passed".

   To see real post-quantum proofs work on Arbitrum One (a deposit, then a cash out and a
   private send, each through `GloamProofStage`, and a sweep that leaves the notes' ETH), on a
   fork with the same deploy:
   ```bash
   PQ_FORK=1 PQ_CLI=../packages/pq-prover/target/release/pq-cli forge test \
     --match-path test/fork/PQStageFork.t.sol --match-test arbitrum --ffi --isolate -vv
   ```
   (`cargo build --release --bin pq-cli` in `packages/pq-prover` first.)

1. **Replay the Gloam Owner Safe on Arbitrum One.** Safe 1.5.0's factory is at its usual
   address there, so sending the Safe's exact creation calldata to it creates the same Safe
   (same address, same three signers, threshold 2). Anyone can send it; use the owner wallet
   `0x76b7…D4D8` with a little ETH on Arbitrum One (it costs about 315,000 gas, well under a
   cent).
   ```bash
   FACTORY=$(jq -r .factory test/fixtures/arbitrum-safe-replay.json)
   DATA=$(jq -r .calldata test/fixtures/arbitrum-safe-replay.json)
   cast call $FACTORY $DATA --rpc-url $RPC_URL                 # must print ...8e74b2b85b40f36771f92392b42bbaeacdc75507
   cast send $FACTORY $DATA --rpc-url $RPC_URL --interactive   # or send the same data from the wallet you use
   cast call 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 'getOwners()(address[])' --rpc-url $RPC_URL
   cast call 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 'getThreshold()(uint256)' --rpc-url $RPC_URL   # 2
   ```

2. **Fund, in ETH on Arbitrum One.** The deployer `0xec99…6b60`: **0.02 ETH** (the deploy uses
   about 0.0015; forge wants headroom for its gas limits, and the base fee can rise). The
   relayer `0xb1E9…512e`: **0.02 ETH**, an hour of relayed post-quantum sends at the default
   cap (a staged send costs about 0.00046 ETH at 0.02 gwei, so about 40 an hour). A signer who
   will execute the Safe transaction in step 10: a little ETH for its gas. Send nothing from the
   deployer itself before step 9 is done.

3. **The circuit check.** From the repo root (circom 2.1.9 on your PATH, circomlib 2.0.5 in
   `contracts/circuits/node_modules`, or `CIRCOMLIB_DIR=<the folder holding circomlib>`):
   ```bash
   packages/pq-prover/scripts/check-circuits.sh --recompile | tee contracts/pq-circuits-check.txt
   ```
   It must end with `ALL OK`, as in DEPLOY-PQ.md step 1 (the same digests). Steps 6 and 7 refuse
   to broadcast without it.

4. **Settings, per step.** Before each of steps 5, 6 and 7:
   ```bash
   export RPC_URL=https://arb1.arbitrum.io/rpc   # or a keyed Arbitrum RPC; it stays in this shell
   source arbitrum-mainnet-env.sh <poseidon | verifiers | vault>
   ```
   Every step refuses unless the RPC is chain 42161, USDC is USDC with 6 decimals, USDT0 has 6
   decimals, and the Safe is on Arbitrum One with the three Gloam Owner signers at 2 of 3.
   `verifiers` and `vault` then run `pq-env.sh arbitrum-mainnet` (the circuit check, the
   verifiers' code, the plan). Each reads the deployer key hidden and prints the deployer and its
   nonce next to what the plan needs (0, 1 and 18), with a NOTE if they differ.

5. **PoseidonT3.**
   ```bash
   source arbitrum-mainnet-env.sh poseidon
   node circuits/scripts/deploy-poseidon.mjs
   cast code 0x62c435CE6886fa91e3b0e91500c6dC9219723457 --rpc-url $RPC_URL | cast keccak   # 0x354b2699…e7da
   ```
   The env script exported `EXPECT_CHAIN_ID=42161` and `EXPECT_DEPLOYER_NONCE=0`: it sends
   nothing unless the RPC is Arbitrum One and the deployer's next nonce is 0.

6. **pq-core's verifiers.** 17 transactions: the PQDataStore, the 13 circuit data contracts and
   the three verifiers.
   ```bash
   source arbitrum-mainnet-env.sh verifiers
   forge script $PQ_SCRIPT --rpc-url $RPC_URL                       # dry run: the gate and the circuit check pass
   forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
   ```
   Before anything is sent, each verifier must take pq-core's proof for its circuit and refuse
   it changed, and pin the digests step 3 printed. If it stops partway, use `--resume`; never
   start fresh once a transaction landed.

7. **The vault, born guarded.** 16 transactions.
   ```bash
   source arbitrum-mainnet-env.sh vault   # the verifiers from step 6's broadcast record
   forge script $PQ_SCRIPT --rpc-url $RPC_URL                       # dry run, ends "All checks passed"
   forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
   ```
   The three input checks, the DualProofVerifier, the vault, limits on, the shield checker, the
   ETH, USDC and USDT0 listings, the fee, `VaultOwnerGuard`, ownership to the guard, setup
   ended, the guard takes the vault, the guard offered to the Safe. Before sending it refuses a
   plan with an old vault, any asset set but ETH, USDC and USDT0, an uncapped ETH, or a
   per-deposit limit under one whole unit. It reads it all back and fails on any mismatch. The
   log says "no old vault: born post-quantum, no move router". A rerun after the read-back in
   step 11 stops before reading a key (the plan names the vault).

8. **Memo board.**
   ```bash
   forge script script/DeployGloamPayMemo.s.sol:DeployGloamPayMemo --rpc-url $RPC_URL --broadcast --slow
   ```

9. **GloamProofStage.** The same contract and address as on every chain, through the CREATE2
   deployer:
   ```bash
   forge script script/DeployProofStage.s.sol:DeployProofStage --rpc-url $RPC_URL               # prints 0x2c00…77d2
   forge script script/DeployProofStage.s.sol:DeployProofStage --rpc-url $RPC_URL --broadcast --slow
   ```

10. **The Safe accepts the guard.** A Safe transaction to the guard
    `0x984277ab3BF691b1d52CA3d08a826f674354047c` (or the address step 7 printed), value 0,
    data `0x9bc21c0c` (`cast sig 'acceptController()'`), two of the three signatures. The Safe
    app lists Arbitrum One: add the Safe there at its address after step 1 and use the
    transaction builder. Note the transaction hash. Until then the deployer can only do what the
    guard forwards (limits and the fee), never touch a proof checker, and the read-back in step
    11 refuses to write anything.

11. **Read back and record.**
    ```bash
    DEPLOYER=0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 ACCEPT_CONTROLLER_TX=0x... ./arbitrum-mainnet-after-deploy.sh
    ```
    Reads only. It stops at the first thing off: every transaction of steps 6 to 8 from the
    deployer and successful, no move router, the vault's code the other chains', setup ended,
    limits on, fee and treasury, ETH, USDC and USDT0 listed with the plan's limits, the guard
    owns the vault and refuses to replace a proof checker, the guard is the stock
    `VaultOwnerGuard`, the Safe is the controller with its three signers at 2 of 3, the input
    checks in front of step 6's verifiers, each verifier pinning pq-core's circuit data and
    `.r1cs` and taking its proofs, through the vault too (`script/CheckPQVault.s.sol`), and
    PoseidonT3, the memo board and GloamProofStage byte for byte the other chains'. If all is
    right it writes `deployments/arbitrum-mainnet.json`, adds `pqVault`, `pqDeployBlock`,
    `pqGuard` and `pqVerifiers` to `arbitrum-mainnet` in `deployments/pq-plan.json`, and the
    pool, its Arbitrum block (from the receipt) and the memo board into
    `packages/sdk/src/arbitrum.ts`. It warns if the relayer holds under 0.02 ETH.

12. **Verify the source.** On Arbiscan (an Etherscan API V2 key works for chain 42161) and on
    Sourcify, which needs no key, with the same loop as DEPLOY-ETHEREUM.md step 8 over
    `broadcast/DeployPQVerifiers.s.sol/42161/run-latest.json` and
    `broadcast/DeployArbitrumMainnet.s.sol/42161/run-latest.json` (`CHAIN=42161`). The guard is
    `src/VaultOwnerGuard.sol:VaultOwnerGuard`, constructor `(vault, deployer)`; the memo board
    is `src/GloamPayMemo.sol:GloamPayMemo`; GloamProofStage is
    `src/pq/GloamProofStage.sol:GloamProofStage`. PoseidonT3 is raw circomlibjs bytecode; the
    code hash check in step 5 stands in for verification.

13. **Logos.** `app/public/brand/networks/arbitrum.png` (with its 64 and 128 webp) is in, and
    `app/public/brand/chains/42161.png` and `42161-dark.png` were there already for the bridge.
    Nothing to do here.

14. **The switch-on PR and Vercel.** From the repo root, on a branch:
    ```bash
    (cd packages/sdk && npm test) && (cd mcp && npm test)
    (cd app && node_modules/.bin/tsc --noEmit && ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-arbitrum-everywhere.mts)
    ```
    Then the live check of the cross-chain routes through Relay (strict quotes out of the
    Arbitrum One vault in USDC and USDT0, into Arbitrum from Base and Robinhood Chain, and Bring
    money over landing USDC on Arbitrum). Relay's v3 quotes need a key; set it in the shell
    only, never in a file:
    ```bash
    read -rs RELAY_API_KEY && export RELAY_API_KEY
    (cd app && XCHAIN_LIVE=1 GLOAM_SELFTEST_ARBITRUM_EVERYWHERE=on ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-arbitrum-everywhere.mts)
    ```
    Commit `packages/sdk/src/arbitrum.ts`, `contracts/deployments/arbitrum-mainnet.json` and
    `contracts/deployments/pq-plan.json`, PR, merge. Then on Vercel:

    | Variable | Where | Value |
    | --- | --- | --- |
    | `NEXT_PUBLIC_ARBITRUM_ENABLED` | build | `1` |
    | `NEXT_PUBLIC_ARBITRUM_LIVE_SINCE` | build, **required with the flag** | the day, as the copy writes dates: `19 December 2026`. The build fails without it |
    | `GLOAM_RPC_URL_42161` | server only, recommended | a keyed Arbitrum RPC for the relay, the leaf list, stats and proofs. Without it the server runs on the public RPC |
    | `GLOAM_RELAY_HOURLY_SPEND_42161` | server, optional | ETH the relay may spend on gas an hour, default `0.02` |
    | `GLOAM_RELAY_MAX_GAS_GWEI_42161` | server, optional | the relay's gas price ceiling, default `0.2` (ten times the floor); `off` for none |
    | `NEXT_PUBLIC_ARBITRUM_LOG_RANGE` | build, optional | largest `eth_getLogs` range, default `1000000` (the public RPC takes up to 10,000,000) |
    | `NEXT_PUBLIC_ARBITRUM_POOL`, `NEXT_PUBLIC_ARBITRUM_DEPLOY_BLOCK` | build, optional | only to switch on before the SDK file is merged; they override `packages/sdk/src/arbitrum.ts` |

    The vault is post-quantum whatever `NEXT_PUBLIC_PQ_VAULTS` says: Arbitrum One has no old
    vault, so the app, the SDK and the MCP always prove for it with the post-quantum prover,
    never offer a move, and send cash outs and private sends through `GloamProofStage`.

    Redeploy. Arbitrum One then shows everywhere the app lists its chains, last among the
    mainnets: the network picker, Add (USDC, USDT0 and ETH), private send, cash out (also to
    Base, Ethereum or Solana in USDC, and from other chains to Arbitrum as before), Bring money
    over (lands as USDC on Arbitrum One, privately with Land in private balance on; ETH on
    Arbitrum swaps into it in one step), /verify (with `VaultOwnerGuard`, the Safe and the
    `PQInputCheck` contracts), /stats, /transparency, /status, the docs, Glim and the remote
    MCP. `scripts/selftest-arbitrum-everywhere.mts` checks the lists both ways and fails on any
    ungated Arbitrum One copy.

    The flag alone, with no pool, lists Arbitrum One on /verify as next and nothing else. With
    the flag off nothing anywhere names Arbitrum One as a Gloam network; the bridge origin and
    the cash-out destination stay as they are.

## Limits (measured)

Read on 17 Dec 2026 from `https://arb1.arbitrum.io/rpc`, Arbitrum's NodeInterface (`0xc8`,
`eth_call` only) and a fork with real pq-core proofs (`test/fork/PQStageFork.t.sol`,
`test_fork_arbitrum`, two runs). ETH at $1,439.53.

| What | Arbitrum One |
| --- | --- |
| Largest transaction | 95,000 bytes (the sequencer's limit) |
| Execution gas a transaction | 32,000,000 (ArbOS 61) |
| Block time | about 0.28 s |
| Base fee | 0.02 gwei, the floor; `eth_gasPrice` answers the same |
| Posting to Ethereum | about 3.27 gas units a calldata byte, on top of execution |
| `eth_getLogs`, one address | up to 10,000,000 blocks (10,000,001 is refused: "only 10000000 are allowed") |
| `eth_getLogs`, no address | up to 30,000 blocks |
| Logs an answer | at most 10,000 ("logs matched by query exceeds limit of 10000") |
| Log history | every log from the chain's start |
| `arbitrum-one-rpc.publicnode.com` | refuses `eth_getLogs`; the app does not read logs there |

The posting to Ethereum for Gloam's calls, from `gasEstimateL1Component` with real proofs:

| Call | Calldata | Extra gas units | ETH |
| --- | --- | --- | --- |
| Deposit (shield proof) | 60,900 bytes | 198,966 | 0.0000040 |
| Cash out (unshield proof, if sent whole) | 152,612 bytes | 497,101 | 0.0000100 |
| Private send (transfer proof, if sent whole) | 152,388 bytes | 497,166 | 0.0000099 |

A deposit fits one transaction. A cash out or private send does not (152 KB against 95,000
bytes), so it goes through `GloamProofStage` with at most three parts a write
(`packages/sdk/src/proofStage.ts`, 95,000 bytes and three parts for 42161). On the fork:

| Call | Write (three parts) | Then the call |
| --- | --- | --- |
| Cash out | 57.6 to 58.4 KB, 12.59M to 12.76M gas | 94,468 bytes, 8.47M to 8.51M gas |
| Private send | 58.6 to 58.9 KB, 12.80M to 12.86M gas | 94,468 bytes, 9.88M to 9.90M gas |

Every transaction fits 95,000 bytes and 32M gas. A staged cash out costs about 0.00044 ETH
(about $0.63) and a staged send about 0.00046 ETH (about $0.67) at 0.02 gwei, posting included.
The relay's defaults follow from this: 0.02 ETH of gas an hour (about 40 staged sends), a
ceiling of 0.2 gwei, a gas estimate allowed twice the usual room (the posting to Ethereum rides
on the gas units), and 32M as the chain's cap under the relay's own 25M.

## Static copy (it can't read the flag)

READMEs, `AGENTS.md`, npm and plugin manifests, SKILL.md files and `server.json` list the
mainnets by name. Once Arbitrum One is live, find them with

```bash
git grep -n "BNB Chain" -- ':!app/src' ':!videos' ':!DEPLOY-*' | grep -i "mainnet"
```

and add Arbitrum One last (no partnership wording). Plain "Arbitrum" in those files already
means the bridge origin or a cash-out destination; leave those. Then release `@gloamtrade/sdk`
and `@gloamtrade/mcp` with the pool in (pnpm publish), so what npm installs can reach the vault.

## Not on Arbitrum One yet (on purpose)

- **Private swaps:** no router there. The SDK, MCP and app refuse a swap on Arbitrum One by
  name.
- **Short links:** no table ids for Arbitrum One yet, so its claim and request links are
  written out in full (id 0). Give ids in `packages/sdk/src/shortLink.ts` in a later release.
- **Partner links:** Arbitrum One is in `PUBLIC_MEMPOOL_CHAINS` (`app/src/lib/partnerCode.ts`),
  the careful setting: only relay-sent link payments count there.
- **Turnkey gas sponsorship:** 42161 is sponsorable, but only once
  `NEXT_PUBLIC_TURNKEY_SPONSOR_CHAINS` lists it. Until then a Gloam wallet there pays its own
  gas in ETH.

## Before you announce

- [ ] One small deposit of each asset (USDC, USDT0, ETH), a private send and a cash out in the
      app; the send and the cash out go through GloamProofStage (a write, then the call).
- [ ] A Max ETH deposit leaves a little ETH for gas, and the next transaction goes through.
- [ ] A cash out from Arbitrum One to Base, and one from Base to Arbitrum, both arrive.
- [ ] Bring money over with Land in private balance on: a small private landing in the
      Arbitrum One vault arrives (Relay's call into the vault is the same code path as the
      other chains, not yet run on Arbitrum One).
- [ ] The relayer paid for a relayed send; check its ETH after.
- [ ] `/stats`, `/transparency` and `/status` show Arbitrum One.
- [ ] No partnership wording anywhere: Gloam supports Arbitrum One, nothing more. Say
      post-quantum, never anything stronger, and do not say the post-quantum verifiers or
      GloamProofStage were reviewed by Kann Audits (it reviewed the original vault contracts
      only).

## Do not

- Do not use `VaultOwnerGuardArc` here: Arbitrum One has a real native coin, and the stock
  guard's sweep is what returns ETH sent to the vault by mistake.
- Do not lift the ETH cap at deploy time; raise it later through the guard's timelock.
- Do not use the deployer for anything before step 9 is done.
- Do not deploy a move router on Arbitrum One: there is no old vault.
- Do not run step 7 before step 1: the deploy refuses a controller with no code.
- Do not turn the flag on before `NEXT_PUBLIC_ARBITRUM_LIVE_SINCE` is set.
- Do not put a keyed RPC in `packages/sdk/src/arbitrum.ts`: it ships on npm, and the SDK
  refuses to load with one.
