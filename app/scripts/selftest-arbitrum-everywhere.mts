/**
 * Self-test: Arbitrum One everywhere Gloam lists its chains, and nowhere as a
 * Gloam network while it is off.
 *
 * Arbitrum is already a place money comes from (Bring money over) and lands
 * (cash outs to arbitrum-usdc) whether this is on or not: those move money from
 * or to a wallet there, not into a Gloam vault. What this switch adds is the
 * vault on Arbitrum One, chain 42161.
 *
 * Four runs of this file (the last three as child processes):
 *
 *  - unset (no NEXT_PUBLIC_ARBITRUM_* at all, as a preview build or a missing
 *    variable leaves it) and "0": Arbitrum One is off. No network, chain list,
 *    count, contract list, claim-page CSP entry, token list, bridge landing into
 *    the vault, swap on Arbitrum, cash-out route out of the vault, relay network
 *    or spend cap, Glim fact or remote MCP text names it. The flag's words are
 *    checked: only "1", "true", "on" and "yes" turn it on.
 *  - flag-only ("1" and no pool): still off, but /verify lists its planned
 *    addresses as next, like Arc's and BNB Chain's before their deploys.
 *  - on (flag "1", its pool, deploy block and live-since date from
 *    NEXT_PUBLIC_ARBITRUM_*): Arbitrum One is the last mainnet in every list and
 *    count, gas in ETH, the vault's USDC and USDT0 (6 decimals each) and ETH,
 *    native ETH shieldable, a cash out able to leave from the vault (never to
 *    arbitrum-usdc) and still land on Arbitrum from elsewhere, Bring money over
 *    landing as USDC in the vault and the ETH swap on Arbitrum, /verify naming
 *    the stock VaultOwnerGuard, the Safe and its own deployer, Glim and the
 *    remote MCP naming it (public RPC only), the relay's 0.02 ETH an hour and
 *    0.2 gwei ceiling, and no private swaps there.
 *
 * Arbitrum One is born post-quantum, in every run: its network proves
 * post-quantum whatever NEXT_PUBLIC_PQ_VAULTS says, with no old vault and no
 * move router; the SDK's PQ_VAULTS row for 42161 is the SDK's own pool with no
 * router; the plan (contracts/deployments/pq-plan.json, arbitrum-mainnet) names
 * no old vault and lists ETH capped at 11 and 110, USDC and USDT0 with no limit;
 * and a proof too large for one transaction goes in parts of at most 95,000
 * bytes, three a transaction.
 *
 * Every run also reads the source: a file under src/ that writes "Arbitrum
 * One" or "arbitrum-mainnet" outside a comment must be gated (it imports
 * lib/arbitrum, names NETWORK_KEYS or an ARBITRUM_* value, or keys off family
 * "arbitrum" or key "arbitrum-mainnet"). A new ungated line of copy fails here.
 *
 * /verify's planned addresses (lib/contractDirectory BORN_GUARDED) must match
 * contracts/deployments/arbitrum-mainnet.json, the plan before the deploy and
 * the read-back after it.
 *
 * Placeholder values reach no host: fetch fails the run if anything tries,
 * except with XCHAIN_LIVE=1, which asks Relay's /quote/v3 for live strict
 * quotes out of Arbitrum One's USDC and USDT0 and into USDC there, and a
 * private-landing shaped order, through the app's own request and reader (no
 * funds move). v3 takes no call without a key: that run reads RELAY_API_KEY
 * from the environment, sends it as x-api-key and never prints it.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-arbitrum-everywhere.mts
 *                 XCHAIN_LIVE=1 ../mcp/node_modules/.bin/tsx scripts/selftest-arbitrum-everywhere.mts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData } from "viem";

const MODE = process.env.GLOAM_SELFTEST_ARBITRUM_EVERYWHERE ?? "unset";
const LIVE = process.env.XCHAIN_LIVE === "1";
/** Is the pool written into the SDK file yet (arbitrum-mainnet-after-deploy.sh)? The CSP reads the same file. */
const SDK_POOL_IN = /^\s*pool:\s*"0x[0-9a-fA-F]{40}",\s*$/m.test(readFileSync(new URL("../../packages/sdk/src/arbitrum.ts", import.meta.url), "utf8"));
const CHAIN_ID = 42161;
// The planned post-quantum vault (nonce 22) and its guard (nonce 29): contracts/deployments/arbitrum-mainnet.json
const POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210";
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const USDT0 = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9";
const SAFE = "0x8E74b2b85b40f36771f92392b42BBaeacDC75507";
const GUARD = "0x984277ab3BF691b1d52CA3d08a826f674354047c";
const ZERO = "0x0000000000000000000000000000000000000000";
const PUBLIC_RPC = "https://arb1.arbitrum.io/rpc";
const RPC_ORIGIN = "https://arb1.arbitrum.io";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

for (const k of Object.keys(process.env)) if (k.startsWith("NEXT_PUBLIC_ARBITRUM_")) delete process.env[k];
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.GLOAM_RELAY_HOURLY_SPEND_42161;
delete process.env.GLOAM_RELAY_MAX_GAS_GWEI_42161;
if (MODE === "zero") process.env.NEXT_PUBLIC_ARBITRUM_ENABLED = "0";
if (MODE === "flag-only") process.env.NEXT_PUBLIC_ARBITRUM_ENABLED = "1";
if (MODE === "on") {
  Object.assign(process.env, {
    NEXT_PUBLIC_ARBITRUM_ENABLED: "1",
    NEXT_PUBLIC_ARBITRUM_POOL: POOL,
    NEXT_PUBLIC_ARBITRUM_DEPLOY_BLOCK: "534200000",
    NEXT_PUBLIC_ARBITRUM_LIVE_SINCE: "17 December 2026",
  });
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-arbitrum-everywhere: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const APP = fileURLToPath(new URL("..", import.meta.url));

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};

// ---------------------------------------------------------------- the source: Arbitrum One copy is gated

/** Files that may name Arbitrum One with no gate of their own, and why that is fine. */
const ALLOWED: Record<string, string> = {
  "src/lib/networks.ts": "the network entry; listed only through NETWORK_KEYS (hasPool)",
  "src/lib/arbitrum.ts": "the switch itself",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** The text with comments taken out, roughly: enough to tell copy from notes. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** The vault network named in copy: "Arbitrum One" or its key. Plain "Arbitrum" is a bridge origin and a cash-out destination either way. */
const NAMED = /Arbitrum One|arbitrum-mainnet/;
const GATE = /from "(?:@\/lib\/|\.\.?\/)arbitrum"|NETWORK_KEYS|family === "arbitrum"|key === "arbitrum-mainnet"|\bARBITRUM(?:_[A-Z_]+)?\b|arbitrumFacts/;
const ungated: string[] = [];
for (const file of walk(join(APP, "src"))) {
  const rel = file.slice(APP.length).replace(/^\/+/, "");
  const body = code(readFileSync(file, "utf8"));
  if (!NAMED.test(body)) continue;
  if (ALLOWED[rel]) continue;
  if (!GATE.test(body)) ungated.push(rel);
}
ok(ungated.length === 0, `Arbitrum One copy with no gate: ${ungated.join(", ")}`);

// /verify's planned addresses match the deployments record, before and after the deploy.
const { BORN_GUARDED } = await import("../src/lib/contractDirectory");
const record = JSON.parse(readFileSync(join(APP, "../contracts/deployments/arbitrum-mainnet.json"), "utf8"));
const planned = BORN_GUARDED["arbitrum-mainnet"]!;
const same = (a: string | undefined | null, b: string | undefined | null) => Boolean(a && b) && a!.toLowerCase() === b!.toLowerCase();
if (record.contracts?.ShieldPoolPayments) {
  ok(same(planned.deployer, record.deployer), "BORN_GUARDED[arbitrum-mainnet].deployer = the deploy's");
  ok(same(planned.poseidon, record.contracts.PoseidonT3), "BORN_GUARDED[arbitrum-mainnet].poseidon = the deploy's PoseidonT3");
  ok(same(planned.guard, record.contracts.VaultOwnerGuard), "BORN_GUARDED[arbitrum-mainnet].guard = the deploy's VaultOwnerGuard");
  ok(same(planned.controller, record.guard?.controller) || same(planned.controller, record.guard?.pendingController), "BORN_GUARDED[arbitrum-mainnet].controller = the guard's controller");
} else {
  ok(record.proofSystem === "pq" && record.deployedAt === null && /NOT DEPLOYED/.test(record.note), "the record is the post-quantum plan, marked not deployed");
  ok(same(record.plan.ShieldPoolPayments, POOL), "the planned vault is the one this test uses");
  ok(same(planned.deployer, record.plan.deployer), "BORN_GUARDED[arbitrum-mainnet].deployer = the plan's");
  ok(same(planned.poseidon, record.plan.PoseidonT3), "BORN_GUARDED[arbitrum-mainnet].poseidon = the plan's PoseidonT3");
  ok(same(planned.guard, record.plan.VaultOwnerGuard) && same(planned.guard, GUARD), "BORN_GUARDED[arbitrum-mainnet].guard = the plan's VaultOwnerGuard");
  ok(same(planned.controller, record.plan.guardController) && same(planned.controller, SAFE), "BORN_GUARDED[arbitrum-mainnet].controller = the Safe");
}

// The post-quantum plan the deploy reads (contracts/deployments/pq-plan.json): no old vault; ETH capped, the stablecoins not.
const pqPlan = JSON.parse(readFileSync(join(APP, "../contracts/deployments/pq-plan.json"), "utf8")).networks["arbitrum-mainnet"];
ok(pqPlan && pqPlan.chainId === CHAIN_ID && !pqPlan.testnet && pqPlan.bornPostQuantum, "pq-plan.json has arbitrum-mainnet, chain 42161, born post-quantum");
ok(pqPlan.oldVaultKind === "none" && pqPlan.oldVault === ZERO, "Arbitrum One's plan names no old vault: no move router");
{
  const byAddr = new Map<string, { decimals: number; perDeposit: string; total: string }>(
    pqPlan.assets.map((a: { address: string; decimals: number; perDeposit: string; total: string }) => [a.address.toLowerCase(), a]),
  );
  const MAX = (2n ** 128n - 1n).toString();
  ok(pqPlan.assets.length === 3 && pqPlan.allowNative === true, "the plan lists three assets, ETH natively");
  const eth = byAddr.get(ZERO);
  ok(eth && eth.decimals === 18 && eth.perDeposit === (11n * 10n ** 18n).toString() && eth.total === (110n * 10n ** 18n).toString(), "ETH: 11 per deposit, 110 in total");
  for (const [sym, addr] of [["USDC", USDC], ["USDT0", USDT0]] as const) {
    const t = byAddr.get(addr);
    ok(t && t.decimals === 6 && t.perDeposit === MAX && t.total === MAX, `${sym}: 6 decimals, no limit`);
  }
}
ok(same(pqPlan.controller, SAFE) && pqPlan.withdrawFeeBps === 50 && same(pqPlan.poseidon2, record.plan?.PoseidonT3 ?? record.contracts?.PoseidonT3), "the Safe runs the guard, 0.5% fee, the deployer's PoseidonT3");
if (!record.contracts?.ShieldPoolPayments) ok(same(pqPlan.plan.ShieldPoolPayments, POOL) && same(pqPlan.plan.VaultOwnerGuard, GUARD), "pq-plan.json and arbitrum-mainnet.json plan the same vault and guard");

// ---------------------------------------------------------------- the lists

const arb = await import("../src/lib/arbitrum");
const nets = await import("../src/lib/networks");
const mainnet = await import("../src/lib/mainnet");
const tokens = await import("../src/lib/tokens");
const { chainLogoSrc } = await import("../src/lib/chainLogo");
const { contractDirectory, vaultChecks, chainRows } = await import("../src/lib/contractDirectory");
const { arbitrumConnectSources, claimPagesCsp, CSP_CONNECT_SOURCES } = await import("../csp.config.mjs");
const { knowledgeBlock, arbitrumFacts } = await import("../src/lib/telegramBot/knowledge");
const { chainFix } = await import("../src/lib/telegramBot/rules");
const { TOOLS, callTool } = await import("../src/lib/mcpRemote/tools");
const { vaultSwapRouter, swapMainnets } = await import("../src/lib/vaultSwap");
const { relayNetworks, networkForChain, sendGasMost } = await import("../src/lib/relay/server");
const { hourlySpendWei } = await import("../src/lib/relay/spendCap");
const { maxGasPriceWei } = await import("../src/lib/relay/gasCeiling");
const { chainTxGasCap, txGasCap } = await import("../src/lib/relay/txGasCap");
const { amountOf } = await import("../src/components/verify/ProofVerdict");
const { approveGasFor, depositGasFor, gasFor, nativeDepositGas, SHIELD_BOUND_GAS_LIMIT } = await import("../src/lib/shield");
const { walkTuning } = await import("../src/lib/leafIndex");
const pqv = await import("../src/lib/pqVaults");
const sdk = await import("@gloamtrade/sdk");
const { BRIDGE_DESTINATIONS, BRIDGE_CHAINS, SWAP_SOURCES, bridgeSources, bridgeVisible, swapSource, privateLandingAllowance } = await import("../src/lib/bridge");
const xc = await import("../src/lib/cashOutCrossChain");

const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await callTool(name, args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
};
const toolText = JSON.stringify(TOOLS);
const mainnetKeys = () => nets.NETWORK_KEYS.filter((k) => !nets.getNetwork(k).testnet);
const claimConnect = (env: Record<string, string | undefined>) => /connect-src ([^;]*)/.exec(claimPagesCsp(env as unknown as NodeJS.ProcessEnv))?.[1]?.split(" ") ?? [];

// Every run: born post-quantum, whatever the post-quantum switch says.
for (const on of [false, true]) {
  const w = pqv.withPqVault({ chainId: CHAIN_ID, pool: POOL, deployBlock: 534_200_000n, testnet: false }, on);
  ok(w.pool === POOL && w.proofSystem === "pq" && w.legacyVault === null && w.moveRouter === null, `switch ${on ? "on" : "off"}: Arbitrum One's vault proves post-quantum, nothing older, no router`);
  ok(pqv.movedToPq(CHAIN_ID, on), `switch ${on ? "on" : "off"}: Arbitrum One counts as post-quantum (gas, swaps)`);
}
ok(pqv.proofSystemFor({ chainId: CHAIN_ID, pool: POOL }) === "pq", "every vault on Arbitrum One is post-quantum by address too");
ok(sdk.isPqOnlyChain(CHAIN_ID) && sdk.proofSystemOf(CHAIN_ID, POOL) === "pq", "the SDK says the same");
{
  const row = sdk.PQ_VAULTS[CHAIN_ID];
  ok(row && row.router === null, "the SDK's PQ_VAULTS row for Arbitrum One has no move router");
  ok(row.pool === sdk.ARBITRUM_MAINNET.pool && row.deployBlock === sdk.ARBITRUM_MAINNET.deployBlock, "and is the SDK's own Arbitrum One pool (written once, by the after-deploy script)");
  ok(!pqv.everyMoveRouter().some((r) => same(r, ZERO)), "no move router is address(0)");
}
ok(sdk.txMaxBytes(CHAIN_ID) === 95_000 && sdk.partsPerTx(CHAIN_ID) === 3, "a proof too large for one transaction: parts in transactions up to 95,000 bytes, three a transaction");
{
  // a private send's call: transfer(proof, root, nullifier, [c0, c1]) with a 152 KB proof goes in parts on Arbitrum One
  const proof = `0x${"ab".repeat(152_400)}` as `0x${string}`;
  const H = `0x${"11".repeat(32)}` as `0x${string}`;
  const data = encodeFunctionData({ abi: sdk.POOL_TRANSFER_ABI, functionName: "transfer", args: [proof, H, H, [H, H]] });
  const plan = sdk.stagePlan(CHAIN_ID, POOL, data);
  ok(plan !== null && plan.stage === sdk.PROOF_STAGE_ADDRESS && plan.writes.every((w) => w.parts.length <= 3), "a post-quantum private send on Arbitrum One goes through GloamProofStage, at most three parts a write");
  ok(sdk.fitsOneTx(CHAIN_ID, (plan!.forward.length - 2) / 2) && plan!.writes.every((w) => sdk.fitsOneTx(CHAIN_ID, (w.data.length - 2) / 2)), "and every transaction of it fits Arbitrum One's 95,000 bytes");
  // a deposit's 61 KB proof fits one transaction
  ok(sdk.fitsOneTx(CHAIN_ID, 61_472 + 4 + 32 * 6), "a deposit (about 61 KB) goes in one transaction");
}
// Gas caps, whatever the flag: Arbitrum One takes 32M of execution a transaction (ArbOS 61, 17 Dec 2026).
ok(chainTxGasCap(CHAIN_ID) === 32_000_000n && txGasCap(CHAIN_ID) === 25_000_000n, "Arbitrum One's per-transaction cap is 32M; the relay's own 25M ceiling sits under it");
// The leaf list's reads on Arbitrum One: two at a time, spaced, only while it is on (else the plain default).
{
  const t = walkTuning(CHAIN_ID, 1_000_000n);
  ok(t.parallel === 2 && t.span === 1_000_000n && t.spacingMs === (arb.ARBITRUM_ENABLED ? 120 : 0), `${MODE}: leaf reads on 42161 tuned exactly while it is on`);
}

// Every run: no private swaps on Arbitrum One, and the flag's words.
ok(vaultSwapRouter(CHAIN_ID) === null, "no swap router on Arbitrum One");
ok(!swapMainnets().includes("Arbitrum One"), "the swap chains leave Arbitrum One out");
for (const raw of ["1", "true", "TRUE", "on", "yes", " 1 "]) {
  ok(arb.arbitrumFlagFrom(raw), `${JSON.stringify(raw)} turns it on`);
  ok(arbitrumConnectSources({ NEXT_PUBLIC_ARBITRUM_ENABLED: raw, NEXT_PUBLIC_ARBITRUM_POOL: POOL } as unknown as NodeJS.ProcessEnv).join() === RPC_ORIGIN, `${JSON.stringify(raw)} with a pool: the CSP allows Arbitrum One's public RPC`);
  ok(arbitrumConnectSources({ NEXT_PUBLIC_ARBITRUM_ENABLED: raw } as unknown as NodeJS.ProcessEnv).length === (SDK_POOL_IN ? 1 : 0), `${JSON.stringify(raw)} with no pool in the env: ${SDK_POOL_IN ? "the SDK's pool, its RPC" : "nothing to allow yet"}`);
}
for (const raw of [undefined, "", "0", "false", "off", "no", "enabled", "2"]) {
  ok(!arb.arbitrumFlagFrom(raw), `${JSON.stringify(raw)} leaves it off`);
  ok(arbitrumConnectSources({ NEXT_PUBLIC_ARBITRUM_ENABLED: raw, NEXT_PUBLIC_ARBITRUM_POOL: POOL } as unknown as NodeJS.ProcessEnv).length === 0, `${JSON.stringify(raw)}: no Arbitrum One RPC from its switch`);
}
// The claim pages list no bridge origins: Arbitrum's RPC is there exactly while the vault is on.
ok(claimConnect({ NEXT_PUBLIC_ARBITRUM_ENABLED: "1", NEXT_PUBLIC_ARBITRUM_POOL: POOL }).includes(RPC_ORIGIN), "claim pages: Arbitrum One's RPC while it is on");
ok(!claimConnect({}).includes(RPC_ORIGIN), "claim pages: no Arbitrum RPC while it is off");
// The app's own policy keeps arb1 as a bridge origin either way.
ok(CSP_CONNECT_SOURCES.includes(RPC_ORIGIN), `${MODE}: the app's CSP keeps arb1.arbitrum.io (a bridge origin)`);

// Arbitrum as a bridge origin and a cash-out destination is not the vault: there in every run.
ok(BRIDGE_CHAINS.some((c) => c.id === CHAIN_ID), `${MODE}: Arbitrum is a bridge origin either way`);
ok(xc.crossChainDestination("arbitrum-usdc") !== null, `${MODE}: a cash out can land on Arbitrum either way`);
ok(xc.crossChainDestinations(8453, BASE_USDC).some((x) => x.id === "arbitrum-usdc"), `${MODE}: Base USDC can land on Arbitrum either way`);
// The vault parts exactly while it is on.
ok(("arbitrum" in BRIDGE_DESTINATIONS) === arb.ARBITRUM_ENABLED, `${MODE}: Bring money over lands in the Arbitrum One vault exactly when it is on`);
ok(("arbitrum" in SWAP_SOURCES) === arb.ARBITRUM_ENABLED, `${MODE}: the ETH swap on Arbitrum One exactly when it is on`);
ok((xc.crossChainSource(CHAIN_ID, USDC) !== null) === arb.ARBITRUM_ENABLED, `${MODE}: a cash out leaves the Arbitrum One vault exactly when it is on`);
ok((xc.crossChainSource(CHAIN_ID, USDT0) !== null) === arb.ARBITRUM_ENABLED, `${MODE}: USDT0 too`);
ok((hourlySpendWei(CHAIN_ID) !== null) === arb.ARBITRUM_ENABLED, `${MODE}: the relay's hourly spend cap on Arbitrum One exactly when it is on`);
ok((maxGasPriceWei(CHAIN_ID) !== null) === arb.ARBITRUM_ENABLED, `${MODE}: the relay's gas ceiling on Arbitrum One exactly when it is on`);

if (MODE !== "on") {
  ok(arb.ARBITRUM === null && !arb.ARBITRUM_ENABLED, `${MODE}: Arbitrum One is off`);
  ok(arb.ARBITRUM_FLAG === (MODE === "flag-only"), `${MODE}: the flag reads as set`);
  ok(arb.ARBITRUM_LIVE_SINCE === "", `${MODE}: no live-since date`);
  ok(!nets.NETWORK_KEYS.some((k) => nets.getNetwork(k).family === "arbitrum") && !nets.isNetworkKey("arbitrum-mainnet"), `${MODE}: no Arbitrum One network key`);
  ok(!nets.SHOWN_NETWORK_KEYS.includes("arbitrum-mainnet"), `${MODE}: not shown`);
  ok(!mainnet.MAINNET_CHAINS.some((c) => c.name === "Arbitrum One"), `${MODE}: not in MAINNET_CHAINS`);
  ok(!/Arbitrum/.test(mainnet.liveMainnetNames()) && !/Arbitrum/.test(mainnet.liveMainnetsSinceText()), `${MODE}: not in the live mainnet names`);
  if (MODE === "flag-only") {
    // the flag alone puts its planned addresses on /verify as next, like Arc's before its deploy
    const next = contractDirectory(true).find((d) => d.key === "arbitrum-mainnet");
    ok(next && !next.live, `${MODE}: /verify lists it as next, not live`);
  } else {
    ok(!contractDirectory(true).some((d) => d.key === "arbitrum-mainnet" || /Arbitrum/.test(d.name)), `${MODE}: /verify does not list it`);
  }
  ok(tokens.shieldTokensFor(CHAIN_ID).every((t) => t.address.toLowerCase() !== USDC && t.address.toLowerCase() !== USDT0) && tokens.ARBITRUM_MAINNET_TOKENS.length === 0, `${MODE}: no Arbitrum One token list`);
  ok(!tokens.knownTokens().some((t) => t.address.toLowerCase() === USDC || t.address.toLowerCase() === USDT0), `${MODE}: its USDC and USDT0 are not known vault tokens`);
  ok(depositGasFor(CHAIN_ID, true) === undefined, `${MODE}: no Arbitrum One deposit limit is fixed`);
  ok(arbitrumFacts() === null, `${MODE}: Glim has no Arbitrum One facts`);
  ok(!/Arbitrum One|chain ID 42161|ARBITRUM/.test(knowledgeBlock()), `${MODE}: Glim never names an Arbitrum One vault`);
  ok(!/arbitrum-mainnet|Arbitrum One/.test(toolText), `${MODE}: no remote MCP tool names it`);
  ok(!/arbitrum-mainnet|Arbitrum One/.test((await tool("gloam_networks")).text), `${MODE}: the remote MCP's networks say nothing`);
  ok((await tool("gloam_networks", { network: "arbitrum-mainnet" })).isError, `${MODE}: the remote MCP refuses the key`);
  ok(!relayNetworks().some((n) => n.family === "arbitrum"), `${MODE}: the relay does not serve it`);
  let refused = false;
  try {
    networkForChain(CHAIN_ID);
  } catch {
    refused = true;
  }
  ok(refused, `${MODE}: the relay refuses chain 42161`);
  ok(!chainFix("Ada", { wallet: 1, want: CHAIN_ID }).includes("Arbitrum One"), `${MODE}: Glim's wrong-network help never names Arbitrum One`);
} else {
  ok(arb.ARBITRUM?.chainId === CHAIN_ID && arb.ARBITRUM.pool === POOL && arb.ARBITRUM.deployBlock === 534_200_000n, "on: Arbitrum One is on with its pool");
  ok(arb.ARBITRUM_LIVE_SINCE === "17 December 2026", "on: its live-since date");
  const mk = mainnetKeys();
  ok(mk[mk.length - 1] === "arbitrum-mainnet", "on: the last mainnet key");
  ok(nets.shownNetworks().some((n) => n.key === "arbitrum-mainnet"), "on: shown in the network selector");
  ok(mainnet.MAINNET_CHAINS[mainnet.MAINNET_CHAINS.length - 1]?.name === "Arbitrum One", "on: last in MAINNET_CHAINS");
  ok(mainnet.liveMainnetNames().endsWith("and Arbitrum One"), "on: last in the live mainnet names");
  ok(mainnet.liveMainnetsSinceText().endsWith("Arbitrum One since 17 December 2026"), "on: in the since-when line");
  ok(chainLogoSrc(CHAIN_ID) === "/brand/chains/42161.png" && chainLogoSrc(CHAIN_ID, true) === "/brand/chains/42161-dark.png", "on: Arbitrum's mark path");
  const n = nets.getNetwork("arbitrum-mainnet");
  ok(n.label === "Arbitrum One" && n.family === "arbitrum" && n.chainId === CHAIN_ID, "on: the Arbitrum One network");
  ok(n.primaryAsset.symbol === "ETH" && n.primaryAsset.decimals === 18 && n.chain.nativeCurrency.symbol === "ETH" && n.chain.nativeCurrency.decimals === 18, "on: gas in ETH");
  ok(n.ceremony === "production" && n.paymentsPool && !n.logCanary && n.logRange === 1_000_000n, "on: final keys for shareable proofs, payments pool, logs in 1,000,000-block ranges");
  ok(n.pool === POOL && n.proofSystem === "pq" && n.legacyVault === null && n.moveRouter === null, "on: the network is the post-quantum vault, with no old vault and no move router");
  ok(n.chain.rpcUrls.default.http[0] === PUBLIC_RPC, "on: the chain reads arb1.arbitrum.io/rpc");
  // Gas: the wallet estimates like on Base, but a deposit goes with 10M (the post-quantum check plus the posting to Ethereum).
  ok(depositGasFor(CHAIN_ID, true) === 10_000_000n && nativeDepositGas(CHAIN_ID) === 10_000_000n, "on: a deposit goes with 10M gas, so the wallet never estimates right after its approve");
  ok(gasFor(CHAIN_ID, SHIELD_BOUND_GAS_LIMIT) === undefined && approveGasFor(CHAIN_ID) === undefined, "on: everything else the wallet estimates, as on Base");
  ok(networkForChain(CHAIN_ID).key === "arbitrum-mainnet", "on: the relay serves it on its public RPC");
  ok(relayNetworks().some((x) => x.family === "arbitrum"), "on: listed among the relay's networks");
  ok(hourlySpendWei(CHAIN_ID) === 2n * 10n ** 16n, "on: the relay spends at most 0.02 ETH of gas an hour on Arbitrum One");
  ok(maxGasPriceWei(CHAIN_ID) === 2n * 10n ** 8n, "on: the relay waits while Arbitrum One's gas is above 0.2 gwei");
  ok(sendGasMost(CHAIN_ID, "unshield") === (1_200_000n + pqv.PQ_VERIFY_GAS) * 2n, "on: a relayed cash out's estimate may carry twice the room, for the posting to Ethereum");
  ok(walkTuning(CHAIN_ID, n.logRange).span === 1_000_000n, "on: the leaf list reads 1,000,000 blocks at a time");
  // The vault's assets: USDC and USDT0, 6 decimals each; ETH native and shieldable.
  const list = tokens.shieldTokensFor(CHAIN_ID);
  ok(list.length === 2 && list[0]!.symbol === "USDC" && list[0]!.decimals === 6 && list[0]!.address.toLowerCase() === USDC, "on: USDC, 6 decimals");
  ok(list[1]!.symbol === "USDT0" && list[1]!.decimals === 6 && list[1]!.address.toLowerCase() === USDT0 && list[1]!.id === "usdt0", "on: USDT0, 6 decimals, with its logo");
  ok(tokens.nativeTokenFor(CHAIN_ID).symbol === "ETH" && tokens.nativeTokenFor(CHAIN_ID).decimals === 18, "on: the native coin is ETH");
  ok(tokens.supportsNativeShield(CHAIN_ID), "on: ETH is added privately as the native coin");
  ok(!list.some((t) => same(t.address ?? undefined, ZERO)), "on: address(0) is never in the token list (ETH is the native entry)");
  ok(amountOf("1500000", USDC, CHAIN_ID) === "1.5" && amountOf("2500000", USDT0, CHAIN_ID) === "2.5", "on: an Arbitrum One proof reads USDC and USDT0 in 6 decimals");
  // Bring money over lands in the vault as USDC; ETH on Arbitrum swaps into it in one transaction.
  const d = BRIDGE_DESTINATIONS.arbitrum!;
  ok(d.chainId === CHAIN_ID && d.chain === "Arbitrum One" && d.token.symbol === "USDC" && d.token.address.toLowerCase() === USDC && d.token.decimals === 6, "on: the bridge lands on Arbitrum One as USDC, 6 decimals");
  ok(bridgeVisible(n), "on: Bring money over shows on Arbitrum One");
  ok(swapSource(n)?.id === CHAIN_ID && swapSource(n)?.tokens[0]?.symbol === "ETH", "on: ETH on Arbitrum One swaps into USDC and lands in one step");
  ok(!bridgeSources(BRIDGE_CHAINS, CHAIN_ID).some((c) => c.id === CHAIN_ID), "on: Arbitrum is never a bridge origin into its own vault (add from the wallet)");
  const allowance = privateLandingAllowance(n);
  ok(allowance > 0.18 && allowance < 1, `on: a private landing keeps back ${allowance} USD for the deposit's gas`);
  // Cash outs: from Arbitrum One to every other destination, never to Arbitrum itself.
  for (const asset of [USDC, USDT0]) {
    const out = xc.crossChainDestinations(CHAIN_ID, asset).map((x) => x.id);
    ok(out.includes("base-usdc") && out.includes("ethereum-usdc") && out.includes("solana-usdc") && !out.includes("arbitrum-usdc"), `on: ${asset === USDC ? "USDC" : "USDT0"} leaves for Base, Ethereum or Solana, never for Arbitrum`);
  }
  ok(xc.crossChainDestinations(CHAIN_ID, ZERO).length === 0, "on: ETH never leaves this way");
  // /verify: the stock guard, the Safe and its own deployer, and checks that pass for a vault as planned.
  const entry = contractDirectory().find((x) => x.key === "arbitrum-mainnet");
  ok(entry?.live && entry.kind === "mainnet" && entry.name === "Arbitrum One", "on: /verify lists it");
  const rows = entry!.rows;
  ok(rows.some((r) => r.name === "Owner guard" && same(r.address, GUARD) && r.contract === "VaultOwnerGuard"), "on: the guard row, the stock VaultOwnerGuard");
  ok(rows.some((r) => r.name === "Guard controller" && same(r.address, SAFE)), "on: the Safe runs the guard");
  ok(!rows.some((r) => same(r.address, "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8")), "on: no owner-wallet row");
  ok(rows.some((r) => r.role === "deployer" && same(r.address, "0xec9993765e249e8e9DC677B7BCB61F78b31c6b60")), "on: its own deployer");
  ok(rows.some((r) => r.role === "proof_stage" && same(r.address, "0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2")), "on: /verify lists GloamProofStage");
  ok(!rows.some((r) => r.role === "original_vault" || r.role === "move_router"), "on: /verify lists no original vault and no move router");
  ok(!rows.some((r) => same(r.address, ZERO)), "on: /verify lists no address(0)");
  const read = {
    owner: GUARD,
    pendingOwner: ZERO,
    setupMode: false,
    changeDelay: 3n * 24n * 60n * 60n,
    // the planned DualProofVerifier (nonce 21) and shield PQInputCheck (nonce 18)
    verifier: "0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79",
    shieldVerifier: "0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB",
    poseidon: planned.poseidon,
    feeRecipient: "0xB3900ac9350903218e4c7597bAb0f008F01B30B8",
    withdrawFeeBps: 50,
    cashOutVerifier: null,
    sendVerifier: null,
  } as Parameters<typeof vaultChecks>[1];
  const vc = vaultChecks(n, read);
  ok(vc.every((c) => c.ok), `on: a vault as planned passes every check (${vc.filter((c) => !c.ok).map((c) => c.label).join(", ")})`);
  ok(!vc.some((c) => /original vault/.test(c.detail)), "on: no check speaks of an original vault");
  ok(!vaultChecks(n, { ...read, owner: "0xEA326913e4CC1ff1C1d61e766Cc28853d4ecaC14" }).every((c) => c.ok), "on: a vault held by any other guard (Arc's) fails the owner check");
  const checkers = chainRows(n, { ...read, cashOutVerifier: "0x474C66c65878ff4A43070ab0EDa7A6650b3B1871", sendVerifier: "0x2dCF76cB1cD70d3f735958779e2e8266EE7038e6" });
  ok(checkers.filter((r) => /proof_checker/.test(r.role) && r.role !== "proof_checker").every((r) => r.contract?.startsWith("PQInputCheck")), "on: /verify names the post-quantum checkers, never Groth16 keys");
  // Glim: live facts, the public RPC, no partnership, no first or only.
  const facts = arbitrumFacts() ?? "";
  ok(facts.includes("chain ID 42161") && facts.includes("USDC") && facts.includes("USDT0") && facts.includes("6 decimals") && facts.includes("17 December 2026"), "on: Glim's live facts");
  ok(facts.includes("11 per deposit and 110 in total"), "on: Glim knows the ETH cap");
  ok(facts.includes(PUBLIC_RPC) && !/\/v\d+\/|apikey|api_key/i.test(facts), "on: Glim names the public RPC only");
  ok(!/partner(ed|ship) with|official partner|\bfirst\b|\bonly\b|audited/i.test(facts.replace(/no partnership with Arbitrum or Offchain Labs/, "")), "on: Glim claims no partnership, no first, no only, no audit");
  ok(knowledgeBlock().includes(facts), "on: the facts are in Glim's block");
  const fix = chainFix("Ada", { wallet: 1, want: CHAIN_ID });
  ok(fix.includes('"Switch to Arbitrum One"') && fix.includes("currency ETH") && fix.includes(PUBLIC_RPC), "on: Glim's wrong-network help names Arbitrum One");
  // The remote MCP.
  ok(/arbitrum-mainnet/.test(toolText), "on: the remote MCP's tool text names it");
  const one = await tool("gloam_networks", { network: "arbitrum-mainnet" });
  ok(!one.isError && one.text.includes("Arbitrum One's gas coin") && /\b42161\b/.test(one.text), "on: the remote MCP names it, gas in ETH");
  const mpp = await tool("gloam_mpp_how_to", { network: "arbitrum-mainnet", role: "both" });
  ok(!mpp.isError && mpp.text.includes("ARBITRUM_MAINNET.usdc.address") && mpp.text.includes("50_000n"), "on: the MPP snippet uses Arbitrum One's USDC in 6 decimals");
  ok(!/RH_MAINNET_USDG|ARC_MAINNET/.test(mpp.text), "on: never another chain's stablecoin for Arbitrum One");
  // Logo files the picker and /verify point at. Missing ones show a broken image, so they block the flip, not this test.
  const missing = ["public/brand/networks/arbitrum.png", "public/brand/chains/42161.png", "public/brand/chains/42161-dark.png"].filter((f) => !existsSync(join(APP, f)));
  if (missing.length) console.log(`  BEFORE THE FLIP, add: ${missing.join(", ")}`);
}

// ---------------------------------------------------------------- live strict quotes (opt-in)

if (LIVE && MODE === "on") {
  globalThis.fetch = realFetch;
  const { fetchRelayQuote, relayDepositAddress } = await import("../src/lib/relayQuote");
  const KEY = process.env.RELAY_API_KEY?.trim() ?? "";
  if (!KEY) throw new Error("XCHAIN_LIVE=1 needs RELAY_API_KEY: /quote/v3 takes no call without it");
  const RECIPIENT = "0x1111111111111111111111111111111111111111";
  const REFUND = "0x2222222222222222222222222222222222222222";
  const USDG_RH = "0x5fc5360D0400a0fD4F2Af552ADd042D716F1D168";
  const quote = async (sourceChainId: number, asset: string, destId: string) => {
    const destination = xc.crossChainDestination(destId)!;
    const recipient = destination.kind === "svm" ? "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1" : RECIPIENT;
    const amount = 20n * 10n ** BigInt(xc.crossChainSource(sourceChainId, asset)!.decimals);
    const a = { sourceChainId, asset, amount, destination, recipient, refundTo: REFUND };
    const r = xc.readCrossChainQuote((await fetchRelayQuote(xc.crossChainRelayBody(a), KEY)).data, a);
    ok(r.ok, `live ${sourceChainId} to ${destId}: ${r.ok ? "" : r.reason}`);
    if (r.ok) console.log(`  live: 20 from ${sourceChainId} to ${destId}: ${r.quote.receive.amount} ${r.quote.destination.symbol}, at least ${r.quote.receive.minimum}`);
  };
  // out of the Arbitrum One vault, USDC and USDT0
  for (const id of ["base-usdc", "solana-usdc", "ethereum-usdc"]) await quote(CHAIN_ID, USDC, id);
  await quote(CHAIN_ID, USDT0, "base-usdc");
  // into a wallet on Arbitrum, from other vaults (already offered before the vault)
  await quote(8453, BASE_USDC, "arbitrum-usdc");
  await quote(4663, USDG_RH, "arbitrum-usdc");
  // Bring money over: Base USDC to a one-time deposit address that lands USDC on Arbitrum (the bridge's own order shape).
  const answer = await fetchRelayQuote(
    {
      user: "0x000000000000000000000000000000000000dEaD",
      recipient: RECIPIENT,
      originChainId: 8453,
      destinationChainId: CHAIN_ID,
      originCurrency: BASE_USDC,
      destinationCurrency: BRIDGE_DESTINATIONS.arbitrum!.token.address,
      amount: "20000000",
      tradeType: "EXACT_INPUT",
      useDepositAddress: true,
      refundTo: RECIPIENT,
    },
    KEY,
  );
  const data = answer.data;
  ok(answer.ok && relayDepositAddress(data?.steps?.[0]) !== "" && data?.details?.currencyOut?.currency?.decimals === 6, "live: bring money over from Base lands USDC on Arbitrum through a deposit address");
  console.log(`  live: bring 20 USDC from Base to Arbitrum: ${data?.details?.currencyOut?.amountFormatted} USDC`);
}

if (MODE === "unset") {
  for (const mode of ["zero", "flag-only", "on"]) {
    const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
      env: { ...process.env, GLOAM_SELFTEST_ARBITRUM_EVERYWHERE: mode },
      encoding: "utf8",
    });
    if (child.status !== 0) {
      console.error(child.stdout, child.stderr);
      assert.fail(`the ${mode} run failed`);
    }
    process.stdout.write(child.stdout);
    checks++;
  }
}
console.log(`selftest-arbitrum-everywhere (${MODE}): ok (${checks} checks)`);
