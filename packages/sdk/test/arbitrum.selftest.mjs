/**
 * SDK self-test: Arbitrum One (42161), before and after its pool is filled in.
 *
 * Arbitrum One stays hidden until the pool and its deploy block are in
 * src/arbitrum.ts. This file checks that state (chain 42161 is a mainnet on the
 * final keys either way, and the builders refuse it by name), then runs itself
 * again in a child process with a placeholder pool put in before the SDK loads,
 * so the network can be checked: payments only, USDC and USDT0 (6 decimals) with
 * no limit, ETH native and capped at 11 per deposit and 110 in total, no testnet,
 * no swaps, the memo board only once it is in. Bad values (Arbitrum Sepolia's id,
 * another Gloam chain's id, a plain http RPC, a stablecoin at another address or
 * with other decimals, a keyed RPC in the file) throw.
 *
 * Arbitrum One is born post-quantum: its one vault proves post-quantum
 * (PQ_VAULTS[42161] is that vault, with no move router), pqNetwork never finds an
 * older vault, and a cash out or private send (about 153 KB) goes in parts, each
 * transaction at most 95,000 bytes (Nitro's sequencer limit), three parts a write.
 * A deposit (about 61 KB) fits one transaction.
 *
 * Nothing here reaches any host: fetch throws.
 *
 * Run after build:  node test/arbitrum.selftest.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeFunctionData } from "viem";

globalThis.fetch = async (url) => {
  throw new Error(`arbitrum selftest: no network calls allowed (${String(url)})`);
};

const arb = await import("../dist/arbitrum.js");
const MODE = process.env.GLOAM_SELFTEST_ARBITRUM ?? (arb.arbitrumMainnetConfig() ? "live" : "empty");

// The planned addresses (contracts/deployments/arbitrum-mainnet.json): the post-quantum vault and the memo board.
const POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210";
const MEMO = "0xE7A187d36c64ABc93512787155a994BCF5D1D6Fa";
if (MODE === "filled" || MODE === "filled-memo") {
  Object.assign(arb.ARBITRUM_MAINNET, {
    pool: POOL,
    deployBlock: 534_200_000n,
    ...(MODE === "filled-memo" ? { payMemo: MEMO, payMemoBlock: 534_200_100n } : {}),
  });
}
if (MODE === "keyed") {
  Object.assign(arb.ARBITRUM_MAINNET, { rpcUrls: ["https://arb-mainnet.g.alchemy.com/v2/abcdefghijklmnopqrstuvwx"] });
  // The SDK builds its networks as it loads, so a keyed RPC in the file stops it there.
  let err = null;
  await import("../dist/index.js").catch((e) => (err = e));
  if (!err || !/API key/.test(err.message)) {
    console.error("FAIL: a keyed RPC in src/arbitrum.ts must stop the SDK from loading", err?.message);
    process.exit(1);
  }
  console.log("arbitrum selftest (keyed): 1 check passed");
  process.exit(0);
}
const sdk = await import("../dist/index.js");

let checks = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  checks++;
}
async function rejects(p, re, msg) {
  try {
    await p;
  } catch (e) {
    assert(re.test(String(e?.message ?? e)), `${msg} (threw: ${e?.message ?? e})`);
    return e;
  }
  assert(false, `${msg} (did not throw)`);
}
function throws(fn, re, msg) {
  try {
    fn();
  } catch (e) {
    assert(re.test(String(e?.message ?? e)), `${msg} (threw: ${e?.message ?? e})`);
    return;
  }
  assert(false, `${msg} (did not throw)`);
}

const NO_LIMIT = (1n << 128n) - 1n;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDT0 = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";
const ZERO = "0x0000000000000000000000000000000000000000";
const ETH = 10n ** 18n;

// ── the values, pool or not ────────────────────────────────────────────────────────
{
  assert(sdk.ARBITRUM_MAINNET_CHAIN_ID === 42161 && arb.ARBITRUM_MAINNET.chainId === 42161, "chain id 42161");
  assert(arb.ARBITRUM_MAINNET.usdc.address === USDC && arb.ARBITRUM_MAINNET.usdc.decimals === 6, "Circle's USDC, 6 decimals (checked on chain)");
  assert(arb.ARBITRUM_MAINNET.usdt0.address === USDT0 && arb.ARBITRUM_MAINNET.usdt0.decimals === 6, "USDT0, 6 decimals (checked on chain)");
  assert(arb.ARBITRUM_MAINNET.rpcUrls[0] === "https://arb1.arbitrum.io/rpc", "Arbitrum's own RPC first (it keeps every log)");
  assert(!arb.ARBITRUM_MAINNET.rpcUrls.some((u) => /publicnode/.test(u)), "never publicnode: it refuses every eth_getLogs without a token");
  assert(arb.ARBITRUM_MAINNET.explorerUrl === "https://arbiscan.io", "Arbiscan");
  assert(sdk.ARBITRUM_MAINNET_CHAIN.id === 42161 && sdk.ARBITRUM_MAINNET_CHAIN.nativeCurrency.symbol === "ETH" && sdk.ARBITRUM_MAINNET_CHAIN.nativeCurrency.decimals === 18, "viem chain: 42161, gas in ETH");
  assert(sdk.ARBITRUM_MAINNET_CHAIN.rpcUrls.default.http[0] === "https://arb1.arbitrum.io/rpc", "viem chain carries the file's RPC");
  assert(sdk.ARBITRUM_MAINNET_CHAIN.contracts?.multicall3?.address?.toLowerCase() === "0xca11bde05977b3631167028862be2a173976ca11", "Multicall3 at its usual address");

  const assets = sdk.arbitrumMainnetAssets();
  assert(assets.map((a) => a.symbol).join() === "USDC,USDT0,ETH", "USDC, USDT0 and ETH");
  const by = Object.fromEntries(assets.map((a) => [a.symbol, a]));
  assert(by.USDC.address === USDC && by.USDC.decimals === 6 && by.USDC.depositLimit.perDeposit === NO_LIMIT && by.USDC.depositLimit.total === NO_LIMIT, "USDC: no limit, like Base");
  assert(by.USDT0.address === USDT0 && by.USDT0.decimals === 6 && by.USDT0.depositLimit.perDeposit === NO_LIMIT, "USDT0: no limit");
  assert(by.ETH.address === ZERO && by.ETH.decimals === 18 && by.ETH.depositLimit.perDeposit === 11n * ETH && by.ETH.depositLimit.total === 110n * ETH, "ETH native, 11 per deposit and 110 in total");

  assert(sdk.isMainnetChainId(42161) && sdk.isPaymentsPoolChainId(42161), "42161 is a mainnet payments pool");
  assert(sdk.ceremonyForChainId(42161) === "production", "a shareable proof (funds, payment) for 42161 uses the final keys");
  // Born post-quantum: no Groth16 vault, ever.
  assert(sdk.isPqOnlyChain(42161) && sdk.PQ_ONLY_CHAIN_IDS.has(42161), "Arbitrum One is born post-quantum");
  assert(sdk.isPqOnlyChain(5042), "and Arc still is");
  assert([1, 56, 4663, 4217, 8453, 99901, 84532].every((id) => !sdk.isPqOnlyChain(id)), "no chain that moved is born post-quantum");
  assert(sdk.proofSystemOf(42161, POOL) === "pq" && sdk.proofSystemOf(42161, "0x1111111111111111111111111111111111111111") === "pq", "every vault on Arbitrum One proves post-quantum");
  {
    const v = sdk.networkVaults({ chainId: 42161, pool: POOL, deployBlock: 1n });
    assert(v.current.pool === POOL && v.current.proofSystem === "pq" && v.legacy === null && v.router === null, "networkVaults: the vault itself, post-quantum, nothing older, no router");
    const p = sdk.pqNetwork({ chainId: 42161, pool: POOL, deployBlock: 1n });
    assert(p.pool === POOL && p.proofSystem === "pq" && p.legacyPool === null && p.moveRouter === null, "pqNetwork: the same");
    const other = sdk.networkVaults({ chainId: 42161, pool: POOL, deployBlock: 1n }, { 42161: { pool: MEMO, deployBlock: 2, router: null } });
    assert(other.current.pool === POOL && other.legacy === null, "a table never gives Arbitrum One an old vault");
  }
  // Size: Nitro's 95,000 bytes a transaction, three parts a write (32M gas of execution a transaction).
  assert(sdk.txMaxBytes(42161) === 95_000, "Arbitrum One's sequencer takes 95,000 bytes");
  assert(sdk.partsPerTx(42161) === 3, "three parts a transaction on Arbitrum One, as on Robinhood Chain");
  {
    const H = `0x${"11".repeat(32)}`;
    // A deposit with a 61 KB post-quantum proof fits one transaction.
    const deposit = encodeFunctionData({
      abi: [{ type: "function", name: "shieldBound", stateMutability: "payable", inputs: [{ type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes" }], outputs: [] }],
      functionName: "shieldBound",
      args: [USDC, 1_000_000n, H, `0x${"ab".repeat(60_736)}`],
    });
    assert(sdk.fitsOneTx(42161, (deposit.length - 2) / 2), "a 61 KB deposit fits one transaction");
    assert(sdk.stagePlan(42161, POOL, deposit) === null, "so it is sent whole, no GloamProofStage");
    // A private send with a 152 KB proof goes in parts, one write of up to three, then the forward.
    const send = encodeFunctionData({ abi: sdk.POOL_TRANSFER_ABI, functionName: "transfer", args: [`0x${"ab".repeat(152_384)}`, H, H, [H, H]] });
    const plan = sdk.stagePlan(42161, POOL, send);
    assert(plan !== null && plan.stage === sdk.PROOF_STAGE_ADDRESS, "a 152 KB private send goes through GloamProofStage");
    assert(plan.writes.length === 1 && plan.writes[0].parts.length <= 3, `one write of at most three parts (${plan.writes.map((w) => w.parts.length).join(",")})`);
    assert(sdk.fitsOneTx(42161, (plan.forward.length - 2) / 2) && plan.writes.every((w) => sdk.fitsOneTx(42161, (w.data.length - 2) / 2)), "every transaction of it fits 95,000 bytes");
  }
  assert(sdk.circuitArtifactUrls("shield", 42161).zkey.endsWith("/final/shield_final.zkey"), "final-key artifacts for 42161");
  assert(sdk.networkName(42161) === "Arbitrum One", "named Arbitrum One");
  assert(!sdk.isMainnetChainId(421614) && sdk.ceremonyForChainId(421614) === "dev", "421614, Arbitrum Sepolia, is not a Gloam chain");
  assert(sdk.testnetNetwork("arbitrum") === null, "no Gloam testnet on Arbitrum");
  assert(sdk.treeLogRange(42161) === 10_000_000n, "10,000,000 blocks a log read (arb1.arbitrum.io refuses 10,000,001)");

  // bad values throw
  const good = { ...arb.ARBITRUM_MAINNET, pool: POOL, deployBlock: 1n };
  throws(() => arb.checkArbitrumMainnet({ ...good, chainId: 421614 }), /Arbitrum Sepolia/, "Arbitrum Sepolia's id is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, chainId: 4663 }), /another chain Gloam runs on/, "Robinhood Chain's id is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, chainId: 5042 }), /another chain Gloam runs on/, "Arc's id is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, chainId: 42170 }), /must be 42161/, "any other id is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, rpcUrls: ["http://arb.example"] }), /https/, "a plain http RPC is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, rpcUrls: [] }), /at least one/, "no RPC is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, pool: ZERO }), /pool/, "the zero address is not a pool");
  throws(() => arb.checkArbitrumMainnet({ ...good, deployBlock: 0n }), /deploy block/, "block 0 is not a deploy block");
  throws(() => arb.checkArbitrumMainnet({ ...good, usdc: { address: USDC, decimals: 18 } }), /must be 6/, "USDC with 18 decimals is refused");
  // bridged USDC.e on Arbitrum One is another token: never the vault's USDC
  throws(() => arb.checkArbitrumMainnet({ ...good, usdc: { address: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", decimals: 6 } }), /0xaf88/, "bridged USDC.e is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, usdt0: { address: USDC, decimals: 6 } }), /USDT0/, "USDC as USDT0 is refused");
  throws(() => arb.checkArbitrumMainnet({ ...good, payMemo: MEMO, payMemoBlock: null }), /payMemoBlock/, "a board needs its block");
  assert(arb.checkArbitrumMainnet({ ...good, pool: null }) === null, "no pool: not there yet");
  assert(arb.checkArbitrumMainnet({ ...good, explorerUrl: "https://arbiscan.io/" }).explorerUrl === "https://arbiscan.io", "explorer trailing slash dropped");
  // Arbitrum One's id is taken by no other chain's config either.
  throws(() => sdk.checkArcMainnet({ ...sdk.ARC_MAINNET, chainId: 42161 }), /another chain Gloam runs on/, "Arc's check refuses Arbitrum One's id");
  throws(() => sdk.checkBnbMainnet({ ...sdk.BNB_MAINNET, chainId: 42161 }), /another chain Gloam runs on/, "BNB Chain's check refuses Arbitrum One's id");
}

// ── before the pool is in ──────────────────────────────────────────────────────────
if (MODE === "empty") {
  assert(arb.arbitrumMainnetConfig() === null, "no pool: no config");
  assert(sdk.mainnetNetwork("arbitrum") === null, "no pool: no mainnet network");
  assert(!sdk.gloamNetworks().some((n) => n.chainId === 42161), "no pool: not in gloamNetworks()");
  assert(sdk.networkForChainId(42161) === undefined, "no pool: networkForChainId(42161) is nothing");
  throws(() => sdk.poolForChainId(42161), /Arbitrum One mainnet is not in this version/, "builders refuse 42161 by name");
  assert(!(42161 in sdk.PAY_MEMO_BOARDS) || sdk.PAY_MEMO_BOARDS[42161] === null, "no board yet");
  assert(sdk.pqVaultFor(42161) === null, "no post-quantum vault row until the pool is in");
}

// ── with the pool in ────────────────────────────────────────────────────────────────
if (MODE === "filled" || MODE === "filled-memo" || MODE === "live") {
  const n = sdk.mainnetNetwork("arbitrum");
  assert(n && n.key === "arbitrum-mainnet" && n.label === "Arbitrum One" && n.family === "arbitrum", "the network");
  assert(n.chainId === 42161 && !n.testnet && n.ceremony === "production" && n.nativeShield, "mainnet, final keys for shareable proofs, ETH deposits on");
  if (MODE !== "live") assert(n.pool === POOL && n.deployBlock === 534_200_000n, "pool and deploy block from the file");
  const row = sdk.pqVaultFor(42161);
  assert(row && row.pool.toLowerCase() === n.pool.toLowerCase() && row.deployBlock === n.deployBlock && row.router === null, "PQ_VAULTS[42161] is Arbitrum One's vault, with no move router");
  const pn = sdk.pqNetwork(n);
  assert(pn.pool === n.pool && pn.deployBlock === n.deployBlock && pn.proofSystem === "pq" && pn.legacyPool === null && pn.moveRouter === null, "pqNetwork: Arbitrum One's own vault, post-quantum, nothing to move from");
  assert(n.rpcUrl === "https://arb1.arbitrum.io/rpc" && n.explorerUrl === "https://arbiscan.io" && n.historyRpc === null, "RPC and explorer");
  assert(!n.logCanary, "no pruned-logs canary: the RPC keeps every log");
  assert(sdk.gloamNetworks().at(-1 - sdk.gloamNetworks().filter((x) => x.testnet).length).key === "arbitrum-mainnet", "Arbitrum One is the last mainnet");
  assert(sdk.networkForChainId(42161) === n && sdk.getGloamNetwork("arbitrum-mainnet") === n, "found by chain id and key");
  assert(sdk.poolForChainId(42161) === n.pool, "builders find the pool");
  sdk.assertDepositAllowed(42161, USDC, 1_000_000n);
  sdk.assertDepositAllowed(42161, USDT0, 1_000_000n);
  sdk.assertDepositAllowed(42161, ZERO, ETH / 100n);
  throws(() => sdk.assertDepositAllowed(42161, "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", 1n), /does not list/, "bridged USDC.e is refused");
  assert(sdk.cashOutTargetProblem(n.pool, { chainId: 42161 }) === sdk.CASH_OUT_TO_VAULT_MESSAGE, "cash out to the vault refused");
  assert(sdk.cashOutTargetProblem(USDC, { chainId: 42161 }) === sdk.CASH_OUT_TO_TOKEN_MESSAGE, "cash out to USDC's contract refused");
  assert(sdk.cashOutTargetProblem("0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8", { chainId: 42161 }) === null, "a wallet is fine");
  await rejects(sdk.planVaultSwap(null, 42161, { assetIn: USDC, assetOut: USDT0, amountIn: 1n, feeBps: 50 }), /not on Arbitrum One yet/, "a swap on Arbitrum One is refused by name");
  if (MODE === "filled") assert(n.payMemo === null && !sdk.PAY_MEMO_BOARDS[42161], "no board until it is in");
  if (MODE === "filled-memo") {
    assert(n.payMemo === MEMO, "board on the network");
    assert(sdk.PAY_MEMO_BOARDS[42161]?.address === MEMO && sdk.PAY_MEMO_BOARDS[42161].deployBlock === 534_200_100n, "board scanned for incoming payments");
    assert(sdk.cashOutTargetProblem(MEMO, { chainId: 42161 }) === sdk.CASH_OUT_TO_BOARD_MESSAGE, "cash out to the board refused");
  }
}

console.log(`arbitrum selftest (${MODE}): ${checks} checks passed`);

// ── the other states, each in its own process ──────────────────────────────────────
if (!process.env.GLOAM_SELFTEST_ARBITRUM && MODE === "empty") {
  const self = fileURLToPath(import.meta.url);
  for (const mode of ["filled", "filled-memo", "keyed"]) {
    const r = spawnSync(process.execPath, [self], { env: { ...process.env, GLOAM_SELFTEST_ARBITRUM: mode }, encoding: "utf8" });
    process.stdout.write(r.stdout);
    if (r.status !== 0) {
      process.stderr.write(r.stderr);
      console.error(`FAIL: arbitrum selftest (${mode}) exited ${r.status}`);
      process.exit(1);
    }
  }
}
