/**
 * Nothing the SDK builds sends tokens or the native coin to GloamProofStage, or approves it.
 *
 * GloamProofStage.forward() makes any call for anyone, as the stage (contracts/src/pq), so
 * whatever it holds, or any token it may pull, can be taken by whoever calls it next. The
 * stage must only ever get the writes and the forward() of a stagePlan, with no value.
 *
 *  - a static tripwire over src/: the only calls the SDK encodes are the stage's own
 *    (stage, stageMany, forward), the swap routers' swap and exit and the move router's
 *    migrate, and the only ERC-20 call it describes is the approve in the signing
 *    allowlist, whose spender is the vault. A new encoder fails here until it is checked.
 *  - every chain: a post-quantum cash out's and private send's plan writes only
 *    stageMany, forward() calls the vault (never the stage) with no value, and the call it
 *    forwards is the vault's, never an ERC-20 transfer, transferFrom, approve or permit
 *  - the short receive address write is stage(bytes), with no value
 *  - the signing allowlist names no call to the stage, and every approve names the vault
 *  - every builder refuses GloamProofStage passed as the vault, before it proves, and no
 *    cash out (buildUnshieldIntent, the gloam-cashout payee) may go to it
 * Run after build:  node test/proofStageFunds.selftest.mjs
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, getAddress, size, sliceHex, toHex } from "viem";
import {
  CASH_OUT_TO_STAGE_MESSAGE,
  GLOAM_CASHOUT_ASSET,
  GLOAM_CASHOUT_NETWORK,
  IncrementalMerkleTreePoseidon,
  NATIVE_ASSET,
  PQ_VAULTS,
  PROOF_STAGE_ABI,
  PROOF_STAGE_ADDRESS,
  PROOF_STAGE_NOT_A_VAULT_MESSAGE,
  RH_MAINNET_CHAIN_ID,
  agentSigningAllowlist,
  buildGloamPayment,
  buildPrivatePaymentWithReceipt,
  buildPrivateSendIntent,
  buildPrivateTradeIntent,
  buildShieldBoundIntent,
  buildShieldIntent,
  buildUnshieldIntent,
  cashOutTargetProblem,
  fieldToHex,
  generateReceiveKey,
  gloamCashoutProblem,
  gloamNetworks,
  isProofStage,
  joinPlan,
  poseidon3,
  shortReceiveTagStageCall,
  stagePlan,
} from "../dist/index.js";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};
const STAGE = PROOF_STAGE_ADDRESS.toLowerCase();
const lc = (a) => String(a).toLowerCase();

// ERC-20 and permit calls that move or allow tokens: none may be forwarded through, or sent to, the stage
const FUND_SELECTORS = {
  "0xa9059cbb": "transfer(address,uint256)",
  "0x23b872dd": "transferFrom(address,address,uint256)",
  "0x095ea7b3": "approve(address,uint256)",
  "0x39509351": "increaseAllowance(address,uint256)",
  "0xd505accf": "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
  "0x8fcbaf0c": "permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)",
};

ok(isProofStage(PROOF_STAGE_ADDRESS) && isProofStage(STAGE) && isProofStage(` ${PROOF_STAGE_ADDRESS.toUpperCase().replace("0X", "0x")} `), "isProofStage in any case");
ok(!isProofStage(PQ_VAULTS[RH_MAINNET_CHAIN_ID].pool) && !isProofStage(null), "a vault is not the stage");

// ── the static tripwire ─────────────────────────────────────────────────────────

const src = new URL("../src/", import.meta.url);
const files = readdirSync(src).filter((f) => f.endsWith(".ts"));
// VAULT_MOVE_ROUTER2_ABI (the move router with an exit): migrate pays the new vault; exit pays the address the exit
// key signed for, which buildVaultMoveExit and the router both refuse when it is the stage (test/vaultMove.selftest.mjs)
const ENCODERS = new Set([
  "PROOF_STAGE_ABI.stage",
  "PROOF_STAGE_ABI.stageMany",
  "PROOF_STAGE_ABI.forward",
  "vaultSwapV3Abi.swap",
  "vaultSwapV3Abi.exit",
  "vaultSwapAbi.swap",
  "VAULT_MOVE_ROUTER_ABI.migrate",
  "VAULT_MOVE_ROUTER2_ABI.migrate",
  "VAULT_MOVE_ROUTER2_ABI.exit",
]);
const seen = new Set();
for (const f of files) {
  const text = readFileSync(new URL(f, src), "utf8");
  for (const m of text.matchAll(/encodeFunctionData\(\s*\{([^}]*)\}/g)) {
    const abi = /abi:\s*([A-Za-z0-9_]+)/.exec(m[1])?.[1];
    const fn = /functionName:\s*"([A-Za-z0-9_]+)"/.exec(m[1])?.[1];
    ok(abi && fn, `${f}: an encodeFunctionData the tripwire can read (${m[0].slice(0, 80)})`);
    const key = `${abi}.${fn}`;
    ok(ENCODERS.has(key), `${f}: ${key} is a call the SDK did not encode before. Check that it never sends tokens to, or approves, GloamProofStage, then add it to ENCODERS.`);
    seen.add(key);
  }
  for (const [sel, sig] of Object.entries(FUND_SELECTORS)) ok(!text.toLowerCase().includes(sel), `${f}: no raw ${sig} selector`);
  // the one ERC-20 call the SDK describes is the allowlist's approve of the vault (commerce.ts)
  if (f !== "commerce.ts") ok(!/name:\s*"(approve|transferFrom|increaseAllowance|permit)"/.test(text), `${f}: no ERC-20 approve/transferFrom/permit ABI`);
}
ok(seen.has("PROOF_STAGE_ABI.forward") && seen.has("PROOF_STAGE_ABI.stageMany"), "the tripwire reads the stage's encoders");

// ── stage plans on every chain ──────────────────────────────────────────────────

const fixtures = new URL("../../../contracts/test/fixtures/pq/", import.meta.url);
const proof = (name) => toHex(readFileSync(new URL(name, fixtures)));
const VAULT_ABI = [
  {
    type: "function",
    name: "unshield",
    stateMutability: "nonpayable",
    inputs: [
      { name: "proof", type: "bytes" },
      { name: "root", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "proof", type: "bytes" },
      { name: "root", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "newCommitments", type: "bytes32[2]" },
    ],
    outputs: [],
  },
];
const w = (n) => toHex(n, { size: 32 });
const PAYEE = "0x00000000000000000000000000000000000000aa";
const calls = {
  unshield: encodeFunctionData({ abi: VAULT_ABI, functionName: "unshield", args: [proof("unshield.proof"), w(1n), w(2n), NATIVE_ASSET, PAYEE, 10n ** 16n] }),
  transfer: encodeFunctionData({ abi: VAULT_ABI, functionName: "transfer", args: [proof("transfer.proof"), w(1n), w(2n), [w(3n), w(4n)]] }),
};

const chains = [...new Set([...gloamNetworks().map((n) => n.chainId), ...Object.keys(PQ_VAULTS).map(Number)])];
ok(chains.length >= 8, `every chain the SDK knows (${chains.length})`);
for (const chainId of chains) {
  const vault = PQ_VAULTS[chainId]?.pool ?? gloamNetworks().find((n) => n.chainId === chainId)?.pool;
  if (!vault) continue;
  for (const [kind, call] of Object.entries(calls)) {
    const plan = stagePlan(chainId, vault, call);
    ok(plan, `a post-quantum ${kind} on ${chainId} is staged`);
    ok(lc(plan.stage) === STAGE, `${kind} on ${chainId}: the plan's stage is GloamProofStage`);
    ok(!("value" in plan) && !plan.writes.some((x) => "value" in x), `${kind} on ${chainId}: no value anywhere in the plan`);
    for (const wr of plan.writes) ok(decodeFunctionData({ abi: PROOF_STAGE_ABI, data: wr.data }).functionName === "stageMany", `${kind} on ${chainId}: each write is stageMany`);
    const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: plan.forward });
    ok(f.functionName === "forward", `${kind} on ${chainId}: the last call is forward()`);
    ok(lc(f.args[0]) === lc(vault) && lc(f.args[0]) !== STAGE, `${kind} on ${chainId}: forward() calls the vault, never the stage`);
    const joined = joinPlan(plan);
    ok(joined === call, `${kind} on ${chainId}: the parts put back give the vault's own call`);
    const sel = sliceHex(joined, 0, 4);
    ok(!(sel in FUND_SELECTORS), `${kind} on ${chainId}: what forward() passes on is not an ERC-20 ${FUND_SELECTORS[sel]}`);
    ok(decodeFunctionData({ abi: VAULT_ABI, data: joined }).functionName === kind, `${kind} on ${chainId}: the vault's ${kind}`);
  }
}

// the short receive address: one stage(bytes) write, nothing else
{
  const key = await generateReceiveKey({ postQuantum: true });
  const c = shortReceiveTagStageCall(key.tag);
  ok(lc(c.to) === STAGE, "the short address write goes to the stage");
  ok(!("value" in c), "with no value");
  ok(decodeFunctionData({ abi: PROOF_STAGE_ABI, data: c.data }).functionName === "stage", "as stage(bytes)");
  ok(size(c.data) > 4, "carrying the key bytes");
}

// ── the signing allowlist ───────────────────────────────────────────────────────

for (const chainId of chains) {
  let list;
  try {
    list = agentSigningAllowlist({ chainId });
  } catch {
    continue; // a chain this build has no vault on
  }
  ok(list.length > 0, `an allowlist for ${chainId}`);
  ok(list.every((e) => lc(e.to) !== STAGE), `${chainId}: no entry calls GloamProofStage`);
  ok(list.every((e) => e.value === "0"), `${chainId}: no entry sends the native coin`);
  for (const e of list.filter((x) => x.selector === "0x095ea7b3")) {
    const spender = /spender must be the vault (0x[0-9a-fA-F]{40})/.exec(e.rules.join(" "))?.[1];
    ok(spender && lc(spender) !== STAGE, `${chainId} ${e.id}: the approve names a vault as spender, not the stage`);
  }
}

// ── builders refuse the stage as the vault, before proving ──────────────────────

const SECRET = 12345678901234567890n;
const AMOUNT = 10n ** 15n;
const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(await poseidon3(SECRET, AMOUNT, 0n));
const path = await tree.path(0);
const secretHex = fieldToHex(SECRET);
let proved = 0;
const prove = async () => {
  proved++;
  return { proofBytes: "0xdeadbeef" };
};
const refusesStage = async (what, run) => {
  const err = await run().then(
    () => null,
    (e) => e
  );
  ok(err && err.message === PROOF_STAGE_NOT_A_VAULT_MESSAGE, `${what}: refused with the stage message (${err?.message ?? "built"})`);
};
for (const pool of [PROOF_STAGE_ADDRESS, STAGE]) {
  for (const chainId of [undefined, RH_MAINNET_CHAIN_ID, 46630]) {
    const at = chainId === undefined ? {} : { chainId };
    await refusesStage(`buildShieldIntent ${chainId}`, () => buildShieldIntent({ amountWei: AMOUNT, poolAddress: pool, ...at }));
    await refusesStage(`buildShieldBoundIntent ${chainId}`, () => buildShieldBoundIntent({ amountWei: AMOUNT, poolAddress: pool, prove, ...at }));
    await refusesStage(`buildShieldBoundIntent ERC-20 ${chainId}`, () =>
      buildShieldBoundIntent({ amountWei: AMOUNT, asset: "0x7E955252E15c84f5768B83c41a71F9eba181802F", poolAddress: pool, prove, ...at })
    );
    await refusesStage(`buildUnshieldIntent ${chainId}`, () => buildUnshieldIntent({ secretHex, amountWei: AMOUNT, to: PAYEE, path, prove, poolAddress: pool, ...at }));
    await refusesStage(`buildPrivateSendIntent ${chainId}`, () => buildPrivateSendIntent({ secretHex, amountInWei: AMOUNT, amountPayWei: AMOUNT, path, prove, poolAddress: pool, ...at }));
    await refusesStage(`buildPrivateTradeIntent ${chainId}`, () =>
      buildPrivateTradeIntent({
        secretHex, amountInWei: AMOUNT, amountSwapWei: AMOUNT, assetIn: NATIVE_ASSET, assetOut: PAYEE,
        amountOutMinWei: 1n, rateIn: 1n, rateOut: 1n, market: "X", side: "buy", path, prove, poolAddress: pool, ...at,
      })
    );
  }
}
const payee = await generateReceiveKey({ postQuantum: true });
await refusesStage("buildPrivatePaymentWithReceipt", () =>
  buildPrivatePaymentWithReceipt({
    payTo: payee.tag, chainId: RH_MAINNET_CHAIN_ID, poolAddress: PROOF_STAGE_ADDRESS, asset: NATIVE_ASSET, amountWei: AMOUNT,
    from: { secretHex, amountWei: AMOUNT, path }, prove, receipt: { verifier: "test" },
  })
);
await refusesStage("buildGloamPayment (a payee's requirements naming the stage as the pool)", () =>
  buildGloamPayment({
    requirements: {
      x402Version: 1, scheme: "gloam-private", network: RH_MAINNET_CHAIN_ID, maxAmountRequired: "1", asset: NATIVE_ASSET,
      payTo: payee.tag, resource: "https://example.com/x", poolAddress: PROOF_STAGE_ADDRESS, maxTimeoutSeconds: 60,
    },
    senderSecretHex: secretHex, senderNoteAmountWei: AMOUNT, path, prove,
  })
);
ok(proved === 0, "nothing was proved for any of them");

// ── no cash out to the stage ────────────────────────────────────────────────────

for (const chainId of chains) ok(cashOutTargetProblem(PROOF_STAGE_ADDRESS, { chainId }) === CASH_OUT_TO_STAGE_MESSAGE, `a cash out to the stage is refused on ${chainId}`);
{
  const err = await buildUnshieldIntent({ secretHex, amountWei: AMOUNT, to: PROOF_STAGE_ADDRESS, path, prove, chainId: RH_MAINNET_CHAIN_ID }).then(() => null, (e) => e);
  ok(err && err.message === CASH_OUT_TO_STAGE_MESSAGE && proved === 0, "buildUnshieldIntent refuses the stage as `to` before proving");
  const lost = gloamCashoutProblem(
    { scheme: "gloam-cashout", network: GLOAM_CASHOUT_NETWORK, asset: GLOAM_CASHOUT_ASSET, payTo: getAddress(PROOF_STAGE_ADDRESS), amount: "1", quoteId: "q" },
    { maxAmount: 10n }
  );
  ok(lost?.code === "bad_payee" && lost.message === CASH_OUT_TO_STAGE_MESSAGE, `a gloam-cashout payee at the stage is refused (${lost?.code})`);
}

console.log(`proofStageFunds selftest: ${checks} checks passed`);
