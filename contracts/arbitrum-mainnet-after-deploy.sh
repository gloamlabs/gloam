#!/bin/bash
# After the Arbitrum One deploy (DEPLOY-ARBITRUM.md, step 11). Run from contracts/:
#   RPC_URL=... DEPLOYER=0x... ./arbitrum-mainnet-after-deploy.sh
# Optional:
#   GUARD_CONTROLLER=0x...      the controller the plan named (default: the Gloam Owner Safe)
#   ACCEPT_CONTROLLER_TX=0x...  GUARD_CONTROLLER's acceptController() on the guard (step 10);
#                               it is checked and recorded
# Arbitrum One is born post-quantum: one vault, the post-quantum vault, with no old vault and no
# move router. This reads the whole deploy back from the chain and stops at the first thing that
# is not as the runbook set it:
#  - every transaction of steps 6 (verifiers), 7 (vault) and 8 (memo board) succeeded, all sent
#    by the deployer, and step 7 made no move router;
#  - the vault: setup ended, deposit limits on, the 0.5% fee to the treasury, ETH (address(0)),
#    USDC and USDT0 listed with the plan's limits (ETH capped), its code byte for byte every
#    other chain's;
#  - its proof checkers: the PQInputChecks (3, 5 and 4 inputs) in front of the three verifiers
#    step 6 deployed, the spend pair behind the DualProofVerifier, each verifier pinning
#    pq-core's circuit data and circom's .r1cs, taking pq-core's proofs and refusing changed
#    ones, through the vault's own checkers too (script/CheckPQVault.s.sol);
#  - the guard: the stock VaultOwnerGuard owns the vault, nobody is offered it, it refuses to
#    replace a proof checker, its code has sweepStrayNative (ETH is a real native coin here, and
#    the vault's sweep only reaches ETH outside deposited[address(0)] and the fees), and its
#    controller is GUARD_CONTROLLER with nothing pending (so run this after the Safe accepts it,
#    never before), the Safe on Arbitrum One with its three signers at 2 of 3;
#  - PoseidonT3, the memo board and GloamProofStage: code byte for byte the other chains'.
# If all is right it writes deployments/arbitrum-mainnet.json, adds pqVault, pqDeployBlock,
# pqGuard and pqVerifiers to arbitrum-mainnet in deployments/pq-plan.json (so a rerun of the vault
# deploy stops), and the switch-on: the pool and its deploy block (and the memo board) in
# packages/sdk/src/arbitrum.ts, the one file the app, the SDK and the MCP read Arbitrum One from.
# The app still shows Arbitrum One only once NEXT_PUBLIC_ARBITRUM_ENABLED is on
# (DEPLOY-ARBITRUM.md, the switch-on PR).
# Reads only: it sends nothing and needs no key.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.foundry/bin:/Users/duke/.nvm/versions/node/v24.11.1/bin:$PATH" FOUNDRY_DISABLE_NIGHTLY_WARNING=1

: "${RPC_URL:?set RPC_URL, an Arbitrum One RPC}"
CHAIN=42161
NAME="Arbitrum One"
# BROADCAST_DIR, OUT, PLAN_OUT and SDK_ARBITRUM are for arbitrum-mainnet-rehearsal.sh only, which runs all
# of this on a local fork and writes into a scratch folder.
BROADCAST_DIR=${BROADCAST_DIR:-broadcast}
VRUN=$BROADCAST_DIR/DeployPQVerifiers.s.sol/$CHAIN/run-latest.json
RUN=$BROADCAST_DIR/DeployArbitrumMainnet.s.sol/$CHAIN/run-latest.json
MRUN=$BROADCAST_DIR/DeployGloamPayMemo.s.sol/$CHAIN/run-latest.json
OUT=${OUT:-deployments/arbitrum-mainnet.json}
PLAN=deployments/pq-plan.json
PLAN_OUT=${PLAN_OUT:-$PLAN}
SDK_ARBITRUM=${SDK_ARBITRUM:-../packages/sdk/src/arbitrum.ts}
# What the relayer should hold before the flag is turned on (DEPLOY-ARBITRUM.md, step 2): an hour
# of relayed post-quantum sends at the hourly cap (GLOAM_RELAY_HOURLY_SPEND_42161, default 0.02 ETH).
RELAYER_TARGET=${RELAYER_TARGET:-0.02}

DEPLOYER=${DEPLOYER:?set DEPLOYER, the address that ran the deploy}
SAFE=0x8E74b2b85b40f36771f92392b42BBaeacDC75507
GUARD_CONTROLLER=${GUARD_CONTROLLER:-$SAFE}
TREASURY=0xB3900ac9350903218e4c7597bAb0f008F01B30B8
RELAYER=0xb1E994586E62994648a0b866BF33F2EDd942512e
ZERO=0x0000000000000000000000000000000000000000
FEE_BPS=50
# Circle's USDC and USDT0 on Arbitrum One, 6 decimals each.
USDC=0xaf88d065e77c8cC2239327C5EDb3A432268e5831
USDT0=0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9
# GloamProofStage: one address on every chain (CREATE2), the code there with it.
STAGE=0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2
# Code hashes as on every other chain. The vault's code holds no address, so its hash is the
# same wherever it lands (old and post-quantum vaults alike).
POOL_CODE=0x6c08d853f894304930eb234dac17256cdbe0bf1141c3c0df2ef61690603c629d
POSEIDON_T3_CODE=0x354b26999e434f8256d168395315e1f51fc15bf49bf2e6bb58fc549bd597e7da
MEMO_CODE=0xf24e84ff514b7b8e3eba03c4b7ac70bbeb8b799b5fd3006d552a34362cf5edae
STAGE_CODE=0xad1280ef754e1915e1cbdd316cd24aabd367a69c016cef274a595710ce4ea984

fail() { echo "STOP: $*" >&2; echo "Nothing was written. Fix it, or tell the team before turning $NAME on." >&2; exit 1; }
ok() { echo "ok    $*"; }
lc() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
same() { [ "$(lc "$1")" = "$(lc "$2")" ]; }
call() { cast call "$@" --rpc-url "$RPC_URL"; }
codehash() { cast code "$1" --rpc-url "$RPC_URL" | cast keccak; }
# How often a piece of text appears in ARBITRUM_MAINNET's block of the file, and swapping it there.
SDK_BLOCK=ARBITRUM_MAINNET
count() { NAME="$SDK_BLOCK" OFF="$2" perl -0ne 'if (/(export const \Q$ENV{NAME}\E: ArbitrumMainnetInput = \{.*?\n\};)/s) { my $b = $1; my $c = () = $b =~ /\Q$ENV{OFF}\E/g; print $c + 0 } else { print -1 }' "$1"; }
swap() { NAME="$SDK_BLOCK" OFF="$2" ON="$3" perl -0pi -e 's/(export const \Q$ENV{NAME}\E: ArbitrumMainnetInput = \{.*?\n\};)/my $b = $1; $b =~ s{\Q$ENV{OFF}\E}{$ENV{ON}}; $b/se' "$1"; }

# The switch-on, as ARBITRUM_MAINNET in packages/sdk/src/arbitrum.ts reads before the deploy. Each line exactly once there.
POOL_OFF='  pool: null,'
BLOCK_OFF='  deployBlock: null,'
MEMO_OFF='  payMemo: null,'
MEMO_BLOCK_OFF='  payMemoBlock: null,'

for f in "$VRUN" "$RUN" "$MRUN"; do
  [ -f "$f" ] || fail "$f is missing: run this from the contracts/ folder the deploy ran in, after steps 6, 7 and 8."
done
[ -f "$SDK_ARBITRUM" ] || fail "$SDK_ARBITRUM is missing."
for t in "$POOL_OFF" "$BLOCK_OFF" "$MEMO_OFF" "$MEMO_BLOCK_OFF"; do
  n=$(count "$SDK_ARBITRUM" "$t")
  [ "$n" = "1" ] || fail "$SDK_ARBITRUM does not read as before the switch-on ('$t' found $n times, not once): already switched on?"
done
[ "$(cast chain-id --rpc-url "$RPC_URL")" = "$CHAIN" ] || fail "$RPC_URL is not chain $CHAIN."

createdIn() { jq -r --arg n "$2" --argjson i "${3:-0}" '[.transactions[] | select(.transactionType=="CREATE" and .contractName==$n)][$i].contractAddress // empty' "$1"; }
createTx() { jq -r --arg n "$2" '[.transactions[] | select(.transactionType=="CREATE" and .contractName==$n)][0].hash // empty' "$1"; }
blockOf() { cast to-dec "$(cast receipt "$1" blockNumber --rpc-url "$RPC_URL")"; }
addr() { local a; a=$(createdIn "$@"); [ -n "$a" ] || fail "$1 has no $2."; cast to-check-sum-address "$a"; }

POOL=$(addr "$RUN" ShieldPoolPayments)
POOL_TX=$(createTx "$RUN" ShieldPoolPayments)
BLOCK=$(blockOf "$POOL_TX")
DUAL=$(addr "$RUN" DualProofVerifier)
CHECK_SHIELD=$(addr "$RUN" PQInputCheck 0)
CHECK_UNSHIELD=$(addr "$RUN" PQInputCheck 1)
CHECK_TRANSFER=$(addr "$RUN" PQInputCheck 2)
GUARD=$(addr "$RUN" VaultOwnerGuard)
STORE=$(addr "$VRUN" PQDataStore)
V_SHIELD=$(addr "$VRUN" PQShieldVerifier)
V_UNSHIELD=$(addr "$VRUN" PQUnshieldVerifier)
V_TRANSFER=$(addr "$VRUN" PQTransferVerifier)
POSEIDON=$(cast to-check-sum-address "$(call "$POOL" 'poseidon2()(address)')")
MEMO=$(cast to-check-sum-address "$(jq -r '.transactions[0].contractAddress' "$MRUN")")
MEMO_TX=$(jq -r '.transactions[0].hash' "$MRUN")
MEMO_BLOCK=$(blockOf "$MEMO_TX")
echo "vault $POOL block $BLOCK, guard $GUARD, memo board $MEMO block $MEMO_BLOCK"

# Every transaction landed, all from the deployer; no move router.
for r in "$VRUN" "$RUN" "$MRUN"; do
  bad=$(jq -r '[.receipts[] | select(.status != "0x1")] | length' "$r")
  [ "$bad" = "0" ] || fail "$bad transaction(s) in $r did not succeed."
  others=$(jq -r --arg d "$(lc "$DEPLOYER")" '[.transactions[] | select((.transaction.from | ascii_downcase) != $d)] | length' "$r")
  [ "$others" = "0" ] || fail "$others transaction(s) in $r were not sent by the deployer."
done
[ -z "$(createdIn "$RUN" GloamVaultMigrate)" ] || fail "the vault deploy made a move router: Arbitrum One has no old vault."
[ "$MEMO_BLOCK" -ge "$BLOCK" ] || fail "the memo board is older than the vault."
ok "every deploy transaction succeeded, all from the deployer; no move router"

# The vault as the runbook set it up.
[ "$(codehash "$POOL")" = "$POOL_CODE" ] || fail "the vault's code is not ShieldPoolPayments as on every other chain."
[ "$(call "$POOL" 'setupMode()(bool)')" = "false" ] || fail "setup was not ended."
[ "$(call "$POOL" 'depositLimitsOn()(bool)')" = "true" ] || fail "deposit limits are off."
ok "the vault's code byte for byte every other chain's; setup ended, deposit limits on"
[ "$(call "$POOL" 'withdrawFeeBps()(uint16)')" = "$FEE_BPS" ] || fail "the cash-out fee is not $FEE_BPS bps."
same "$(call "$POOL" 'feeRecipient()(address)')" "$TREASURY" || fail "the fee does not go to the treasury."
ok "cash-out fee 0.5% to the treasury 0xB390…30B8"

# The owner guard: it owns the vault, nobody is offered it, and its filter refuses the proof checkers.
same "$(call "$POOL" 'owner()(address)')" "$GUARD" || fail "the vault's owner is not the deploy's VaultOwnerGuard."
same "$(call "$POOL" 'pendingOwner()(address)')" "$ZERO" || fail "someone is offered the vault."
same "$(call "$GUARD" 'vault()(address)')" "$POOL" || fail "the guard names another vault."
[ "$(call "$GUARD" 'isAllowedChange(bytes)(bool)' "$(cast calldata 'setVerifier(address)' 0x0000000000000000000000000000000000000001)")" = "false" ] || fail "the guard allows setVerifier."
[ "$(call "$GUARD" 'isAllowedChange(bytes)(bool)' "$(cast calldata 'setShieldVerifier(address)' 0x0000000000000000000000000000000000000001)")" = "false" ] || fail "the guard allows setShieldVerifier."
ok "the vault is owned by its guard $GUARD: no proof checker can be replaced, ownership cannot move"
# The stock guard: it has sweepStrayNative. On Arbitrum One ETH is a real native coin and the
# vault counts every ETH deposit in deposited[address(0)], so the sweep only reaches ETH sent to
# the vault outside a deposit (test/DeployArbitrum.t.sol sweeps around a real ETH note).
SWEEP_SEL=$(cast sig 'sweepStrayNative(address)' | sed 's/^0x//')
GUARD_CODE=$(cast code "$GUARD" --rpc-url "$RPC_URL")
grep -qi "63${SWEEP_SEL}" <<<"$GUARD_CODE" || fail "the guard's code has no sweepStrayNative ($SWEEP_SEL): it is not the stock VaultOwnerGuard."
ok "the guard is the stock VaultOwnerGuard: its sweep only reaches ETH outside the notes"
CONTROLLER=$(cast to-check-sum-address "$(call "$GUARD" 'controller()(address)')")
PENDING=$(cast to-check-sum-address "$(call "$GUARD" 'pendingController()(address)')")
# Nothing is written until the guard is in GUARD_CONTROLLER's hands (the Safe), with no handover pending.
same "$GUARD_CONTROLLER" "$SAFE" || [ "${ARB_ALLOW_OTHER_CONTROLLER:-0}" = 1 ] || fail "GUARD_CONTROLLER is $GUARD_CONTROLLER, not the Gloam Owner Safe $SAFE. Set ARB_ALLOW_OTHER_CONTROLLER=1 only if that was the plan."
same "$GUARD_CONTROLLER" "$DEPLOYER" && fail "GUARD_CONTROLLER is the deployer: the guard must be handed to the Safe before Arbitrum One is switched on."
if same "$CONTROLLER" "$DEPLOYER" && same "$PENDING" "$GUARD_CONTROLLER"; then
  fail "GUARD_CONTROLLER $GUARD_CONTROLLER has not called acceptController() on the guard yet (step 10). Run this again once it has."
fi
same "$CONTROLLER" "$GUARD_CONTROLLER" || fail "the guard's controller is $CONTROLLER, not GUARD_CONTROLLER $GUARD_CONTROLLER."
same "$PENDING" "$ZERO" || fail "the guard has another controller handover pending ($PENDING)."
ok "guard controller is $GUARD_CONTROLLER, accepted, nothing pending"
if [ -n "${ACCEPT_CONTROLLER_TX:-}" ]; then
  [ "$(cast receipt "$ACCEPT_CONTROLLER_TX" --json --rpc-url "$RPC_URL" | jq -r .status)" = "0x1" ] || fail "ACCEPT_CONTROLLER_TX $ACCEPT_CONTROLLER_TX did not succeed."
  ok "acceptController() in $ACCEPT_CONTROLLER_TX"
fi
if same "$GUARD_CONTROLLER" "$SAFE"; then
  owners=$(call "$SAFE" 'getOwners()(address[])' | tr -d ' ')
  thr=$(call "$SAFE" 'getThreshold()(uint256)')
  [ "$owners" = "[0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8,0x0b827E40443579391F7Df83A563A276Ce8d8C4df,0xf9B744fC1E018bf82Dc84Be7A9AD2b34A2DeD3d7]" ] || fail "the Safe's owners on Arbitrum One are $owners, not the three Gloam Owner signers."
  [ "$thr" = "2" ] || fail "the Safe's threshold on Arbitrum One is $thr, not 2."
  ok "the Safe on Arbitrum One is the Gloam Owner Safe: the same three signers, 2 of 3"
fi

# The proof checkers: the deploy's own, in front of the verifiers step 6 deployed.
same "$(call "$POOL" 'verifier()(address)')" "$DUAL" || fail "the spend verifier is not the deploy's DualProofVerifier."
same "$(call "$POOL" 'shieldVerifier()(address)')" "$CHECK_SHIELD" || fail "the shield checker is not the deploy's PQInputCheck."
same "$(call "$DUAL" 'unshieldVerifier()(address)')" "$CHECK_UNSHIELD" || fail "the unshield checker is not the deploy's PQInputCheck."
same "$(call "$DUAL" 'transferVerifier()(address)')" "$CHECK_TRANSFER" || fail "the transfer checker is not the deploy's PQInputCheck."
same "$(call "$CHECK_SHIELD" 'inner()(address)')" "$V_SHIELD" || fail "the shield checker wraps another verifier than step 6's."
same "$(call "$CHECK_UNSHIELD" 'inner()(address)')" "$V_UNSHIELD" || fail "the unshield checker wraps another verifier than step 6's."
same "$(call "$CHECK_TRANSFER" 'inner()(address)')" "$V_TRANSFER" || fail "the transfer checker wraps another verifier than step 6's."
pq=$(POOL=$POOL forge script script/CheckPQVault.s.sol:CheckPQVault --rpc-url "$RPC_URL" 2>&1) || true
grep -q "pq vault ok" <<<"$pq" || { echo "$pq" | tail -20 >&2; fail "the vault's post-quantum checkers did not pass script/CheckPQVault.s.sol."; }
ok "the post-quantum checkers: each verifier pins pq-core's circuit data and .r1cs, takes its proofs and refuses changed ones, through the vault too"

# The assets: ETH, USDC and USDT0 exactly as the plan says, ETH capped.
[ "$(jq -r '.networks["arbitrum-mainnet"].assets | length' "$PLAN")" = 3 ] || fail "$PLAN does not list exactly ETH, USDC and USDT0 for arbitrum-mainnet."
[ "$(call "$USDC" 'symbol()(string)')" = '"USDC"' ] || fail "$USDC is not USDC."
[ "$(call "$USDC" 'decimals()(uint8)')" = "6" ] || fail "USDC on Arbitrum One does not have 6 decimals."
[ "$(call "$USDT0" 'decimals()(uint8)')" = "6" ] || fail "USDT0 on Arbitrum One does not have 6 decimals."
MAX=340282366920938463463374607431768211455
planned() { jq -r --arg a "$(lc "$1")" '.networks["arbitrum-mainnet"].assets[] | select((.address | ascii_downcase) == $a) | "\(.perDeposit) \(.total)"' "$PLAN"; }
limitOf() { call "$POOL" 'depositLimit(address)(uint128,uint128)' "$1" | awk '{print $1}' | paste -sd' ' -; }
WANT_ETH=$(planned "$ZERO"); WANT_USDC=$(planned "$USDC"); WANT_USDT0=$(planned "$USDT0")
[ -n "$WANT_ETH" ] || fail "$PLAN lists no ETH for arbitrum-mainnet."
[ -n "$WANT_USDC" ] || fail "$PLAN lists no USDC for arbitrum-mainnet."
[ -n "$WANT_USDT0" ] || fail "$PLAN lists no USDT0 for arbitrum-mainnet."
[ "$WANT_ETH" != "$MAX $MAX" ] || fail "$PLAN has no cap on ETH: Arbitrum One launches with ETH capped."
checkLimit() {
  local got; got=$(limitOf "$2")
  [ "$got" = "$3" ] || fail "$1's limit is '$got', not the plan's '$3'."
  if [ "$3" = "$MAX $MAX" ]; then ok "$1: no limit"; else ok "$1: ${3% *} per deposit, ${3#* } in total (smallest units)"; fi
}
checkLimit ETH "$ZERO" "$WANT_ETH"
checkLimit USDC "$USDC" "$WANT_USDC"
checkLimit USDT0 "$USDT0" "$WANT_USDT0"

# The rest, byte for byte the other chains'.
[ "$(codehash "$POSEIDON")" = "$POSEIDON_T3_CODE" ] || fail "PoseidonT3's code is not circomlibjs's."
[ "$(codehash "$MEMO")" = "$MEMO_CODE" ] || fail "the memo board's code differs from the other chains'."
[ "$(codehash "$STAGE")" = "$STAGE_CODE" ] || fail "GloamProofStage is not at $STAGE with its code (step 9)."
ok "PoseidonT3, the memo board and GloamProofStage byte for byte the other chains'"
PLANNED_POOL=$(jq -r '.networks["arbitrum-mainnet"].plan.ShieldPoolPayments' "$PLAN")
if same "$POOL" "$PLANNED_POOL"; then
  ok "everything landed at the plan's addresses"
else
  echo "note  the vault is not at the plan's $PLANNED_POOL (the deployer's nonce was not as planned); the read-back above stands on its own"
fi

RELAYER_BAL=$(cast balance "$RELAYER" --rpc-url "$RPC_URL" --ether)
echo "relayer 0xb1E9…512e balance: $RELAYER_BAL ETH"
if awk -v b="$RELAYER_BAL" -v t="$RELAYER_TARGET" 'BEGIN { exit !(b < t) }'; then
  echo "note  the relayer holds under $RELAYER_TARGET ETH: fund it (step 2) before the flag is turned on, or relayed sends stop."
fi

# The deployment record.
jq -n \
  --arg date "$(date -u +%Y-%m-%d)" --argjson chainId "$CHAIN" --arg pool "$POOL" --argjson block "$BLOCK" --arg tx "$POOL_TX" \
  --arg poseidon "$POSEIDON" --arg dual "$DUAL" --arg cs "$CHECK_SHIELD" --arg cu "$CHECK_UNSHIELD" --arg ct "$CHECK_TRANSFER" \
  --arg store "$STORE" --arg vs "$V_SHIELD" --arg vu "$V_UNSHIELD" --arg vt "$V_TRANSFER" --arg guard "$GUARD" \
  --arg controller "$CONTROLLER" --arg acceptCtl "${ACCEPT_CONTROLLER_TX:-}" \
  --arg memo "$MEMO" --argjson memoBlock "$MEMO_BLOCK" --arg memoTx "$MEMO_TX" --arg stage "$STAGE" \
  --arg usdc "$USDC" --arg usdt0 "$USDT0" \
  --arg ethPer "${WANT_ETH% *}" --arg ethTotal "${WANT_ETH#* }" --arg usdcPer "${WANT_USDC% *}" --arg usdcTotal "${WANT_USDC#* }" \
  --arg usdt0Per "${WANT_USDT0% *}" --arg usdt0Total "${WANT_USDT0#* }" \
  --arg deployer "$DEPLOYER" --arg treasury "$TREASURY" --arg relayer "$RELAYER" \
  --arg poseidonCode "$POSEIDON_T3_CODE" \
  '{
    deployedAt: $date,
    network: "Arbitrum One",
    chainId: $chainId,
    testnet: false,
    proofSystem: "pq",
    note: "Arbitrum One (mainnet, gas paid in ETH), born post-quantum: ShieldPoolPayments (the same runtime code as every other chain'"'"'s vault) with pq-core'"'"'s hash-based verifiers behind PQInputCheck and a DualProofVerifier, with the 0.5% cash-out fee, owned from its deploy by the stock VaultOwnerGuard (no proof checker can be replaced, ownership cannot move; its sweepStrayNative only reaches ETH outside the notes). No old vault and no move router. GloamProofStage carries cash outs and private sends, which are over the 95,000-byte transaction limit. Deployed with script/DeployPQVerifiers.s.sol and script/DeployArbitrumMainnet.s.sol (DEPLOY-ARBITRUM.md) and read back by arbitrum-mainnet-after-deploy.sh. Lists ETH (native, capped), USDC and USDT0.",
    deployer: $deployer,
    owner: $guard,
    guard: { address: $guard, controller: $controller, pendingController: null, acceptControllerTx: (if $acceptCtl == "" then null else $acceptCtl end) },
    feeRecipient: $treasury,
    withdrawFeeBps: 50,
    relayer: $relayer,
    rpc: "https://arb1.arbitrum.io/rpc",
    explorer: "https://arbiscan.io",
    contracts: {
      ShieldPoolPayments: $pool, deployBlock: $block, deployTx: $tx,
      PoseidonT3: $poseidon, PoseidonT3CodeHash: $poseidonCode,
      DualProofVerifier: $dual,
      PQInputCheckShield: $cs, PQInputCheckUnshield: $cu, PQInputCheckTransfer: $ct,
      PQDataStore: $store, PQShieldVerifier: $vs, PQUnshieldVerifier: $vu, PQTransferVerifier: $vt,
      VaultOwnerGuard: $guard,
      GloamPayMemo: $memo, GloamPayMemoDeployBlock: $memoBlock, GloamPayMemoDeployTx: $memoTx,
      GloamProofStage: $stage
    },
    assets: {
      ETH: { address: "0x0000000000000000000000000000000000000000", decimals: 18, perDeposit: $ethPer, total: $ethTotal },
      USDC: { address: $usdc, decimals: 6, perDeposit: $usdcPer, total: $usdcTotal },
      USDT0: { address: $usdt0, decimals: 6, perDeposit: $usdt0Per, total: $usdt0Total }
    }
  }' > "$OUT"
ok "wrote $OUT"

# The plan: the vault is in, so a rerun of the vault deploy stops (script/PQVaultDeploy.sol).
tmp=$(mktemp)
jq --indent 1 --arg pool "$(lc "$POOL")" --argjson block "$BLOCK" --arg guard "$(lc "$GUARD")" \
  --arg vs "$(lc "$V_SHIELD")" --arg vu "$(lc "$V_UNSHIELD")" --arg vt "$(lc "$V_TRANSFER")" \
  '.networks["arbitrum-mainnet"] |= ({network: .network, chainId: .chainId, testnet: .testnet,
    pqVault: $pool, pqDeployBlock: $block, pqGuard: $guard,
    pqVerifiers: {shield: $vs, unshield: $vu, transfer: $vt}} + .)' "$PLAN" > "$tmp"
mv "$tmp" "$PLAN_OUT"
ok "recorded the vault in $PLAN_OUT (arbitrum-mainnet: pqVault, pqDeployBlock, pqGuard, pqVerifiers)"

# The switch-on: the pool and its block, and the memo board.
swap "$SDK_ARBITRUM" "$POOL_OFF" "  pool: \"$POOL\","
swap "$SDK_ARBITRUM" "$BLOCK_OFF" "  deployBlock: ${BLOCK}n,"
swap "$SDK_ARBITRUM" "$MEMO_OFF" "  payMemo: \"$MEMO\","
swap "$SDK_ARBITRUM" "$MEMO_BLOCK_OFF" "  payMemoBlock: ${MEMO_BLOCK}n,"
for t in "  pool: \"$POOL\"," "  deployBlock: ${BLOCK}n," "  payMemo: \"$MEMO\"," "  payMemoBlock: ${MEMO_BLOCK}n,"; do
  [ "$(count "$SDK_ARBITRUM" "$t")" = "1" ] || { echo "STOP: could not write the switch-on into $SDK_ARBITRUM. Undo with: git checkout -- $SDK_ARBITRUM" >&2; exit 1; }
done
ok "$NAME filled in: the pool, its block and the memo board in $SDK_ARBITRUM"
echo
git --no-pager diff --stat -- "$SDK_ARBITRUM" "$OUT" "$PLAN_OUT" 2>/dev/null || true
echo
echo "Next: step 12 (verify the source), then the switch-on PR."
