/**
 * Self-test: AI, ORBIO, PONS and CASHCAT on Robinhood Chain mainnet are delisted.
 * Gloam no longer takes new deposits of them, and a balance already held in one
 * keeps every way out. GRIFT is delisted too: it never opened (nothing was ever
 * deposited), the app stopped listing it on 26 Nov 2026, and no swap router lists
 * it, so it is checked apart: no way in anywhere, and nothing offers it.
 *
 * Closed: Add (even with a limit read open), payment requests (the app, the
 * partner API and the hosted MCP), a deposit plan, a swap or a swap link that
 * lands in one (the app's planner, the hosted quote, the relay's check).
 * Open: the vault's token list (so the balance, a private send and a cash out
 * read it), claim links, a swap out of one to USDG or ETH through the
 * post-quantum router, and every router that lists it for a refund, the old
 * vault's included. The SDK holds the same (packages/sdk/test: mainnet, requests,
 * swap, swapIntent).
 *
 * Nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-delist.mts
 */
import assert from "node:assert/strict";
import type { Address, PublicClient } from "viem";

// as it ships: the post-quantum vaults and their swap routers on
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_SWAPS = "1";

const tokens = await import("../src/lib/tokens");
const { getNetwork } = await import("../src/lib/networks");
const { claimNetworkProblem, findDelistedRequestAsset, findRequestAsset, readPaymentRequest, requestAssetsFor } = await import("../src/lib/paymentRequest");
const swap = await import("../src/lib/vaultSwap");
const { SwapQuoteError, quoteSwapServer } = await import("../src/lib/swapQuote");
const { readSwapLink, swapsOn } = await import("../src/lib/swapLink");
const { vaultAssets } = await import("../src/app/api/v1/_lib/vaults");
const { callTool } = await import("../src/lib/mcpRemote/tools");
// What a deposit plan says while deposits are open; selftest-deposits-pause checks it paused.
(await import("../src/lib/depositsPause")).DEPOSIT_PAUSE.all = false;
const sdk = await import("@gloamtrade/sdk");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const RH = "robinhood-mainnet" as const;
const net = getNetwork(RH);
const DELISTED: Record<string, Address> = {
  PONS: "0x39dBED3a2bd333467115dE45665cC57F813C4571",
  CASHCAT: "0x020bfC650A365f8BB26819deAAbF3E21291018b4",
  AI: "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
  ORBIO: "0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3",
};
const GRIFT = "0x9f4BA41F91a59A34e17eE8C9EB3A51363B11aBD5" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const GLOAM = "0xDcD885F5c60b3aD49F6D58718696417314e8724d" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

await test("listed still, so a held balance shows, sends and cashes out; each marked delisted", () => {
  for (const [symbol, address] of Object.entries(DELISTED)) {
    const t = tokens.shieldTokensFor(4663).find((x) => same(x.address, address));
    assert.ok(t && t.symbol === symbol && t.delisted, `${symbol} in the vault's list, delisted`);
    assert.equal(tokens.delistedTokenFor(4663, address)?.symbol, symbol);
    assert.ok(tokens.knownTokens(4663).some((x) => same(x.address, address)), `${symbol}: a known token (activity, notes)`);
    assert.ok(tokens.walletDisplayTokensFor(4663).some((x) => same(x.address, address)), `${symbol}: the wallet card reads it`);
  }
  for (const a of [USDG, GLOAM]) assert.equal(tokens.delistedTokenFor(4663, a), null);
  for (const id of [4217, 8453, 1, 46630]) assert.ok(!tokens.shieldTokensFor(id).some((t) => t.delisted), `${id}: nothing delisted`);
});

await test("Add never offers one, with or without a live limit read open; USDG, GLOAM and ETH stay", () => {
  const everyOpen = new Set(tokens.limitGatedAssetsFor(4663).map((a) => a.address.toLowerCase()));
  for (const open of [undefined, new Set<string>(), everyOpen]) {
    const ids = tokens.addableTokensFor(4663, open).map((t) => t.symbol);
    assert.deepEqual(ids, ["USDG", "GLOAM"]);
    for (const address of Object.values(DELISTED)) assert.equal(tokens.isAddableToken(4663, { address }, open), false);
  }
  assert.equal(tokens.isNativeAddable(4663, everyOpen), true, "ETH, once its limit is open");
  assert.match(tokens.delistedMessage("PONS"), /no longer takes new deposits of PONS\. .*swaps to USDG\./);
});

await test("no new payment request in one; an older request and a claim link still read", () => {
  const offered = requestAssetsFor(RH).map((a) => a.symbol);
  for (const [symbol, address] of Object.entries(DELISTED)) {
    assert.ok(!offered.includes(symbol), `${symbol}: not offered`);
    for (const raw of [symbol, symbol.toLowerCase(), address]) {
      assert.equal(findRequestAsset(RH, raw), null, `${raw}: not found for a new request`);
      assert.equal(findDelistedRequestAsset(RH, raw)?.symbol, symbol, `${raw}: named as delisted`);
    }
    assert.equal(claimNetworkProblem({ key: RH, pool: net.pool }, { pool: net.pool!, asset: address, chainId: 4663 }), null, `${symbol}: its claim link claims`);
  }
  assert.equal(findDelistedRequestAsset(RH, "USDG"), null);
  assert.ok(findRequestAsset(RH, "USDG") && findRequestAsset(RH, "GLOAM"), "the rest still asked for");
  const older = readPaymentRequest(new URLSearchParams({ to: "0x1111111111111111111111111111111111111111", chain: RH, asset: DELISTED.PONS!, amount: "5" }), RH);
  assert.equal(older?.asset?.symbol, "PONS", "a request made before still pays from a held balance");
  assert.equal(older?.amount, "5");
});

await test("the hosted MCP refuses a request or a deposit plan in one, saying why", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const tag = "gloamr1." + Buffer.from(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))).toString("base64url");
  const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
  for (const asset of ["PONS", DELISTED.AI!]) {
    const req = await callTool("gloam_create_payment_request", { to: tag, network: RH, asset, amount: "1" }, ctx);
    assert.ok(req.isError, `request in ${asset} refused`);
    assert.match(JSON.stringify(req.content), /no longer takes new deposits/);
    const plan = await callTool("gloam_plan_deposit", { network: RH, asset, amount: "1" }, ctx);
    assert.ok(plan.isError, `deposit plan in ${asset} refused`);
    assert.match(JSON.stringify(plan.content), /no longer takes new deposits/);
  }
  const ok = await callTool("gloam_create_payment_request", { to: tag, network: RH, asset: "USDG", amount: "1" }, ctx);
  assert.ok(!ok.isError, "USDG still asked for");
});

await test("the partner API marks them in a vault's assets", () => {
  const assets = vaultAssets(net);
  for (const address of Object.values(DELISTED)) assert.equal(assets.find((a) => same(a.address, address))?.delisted, true);
  assert.ok(assets.filter((a) => !Object.values(DELISTED).some((d) => same(d, a.address))).every((a) => !a.delisted), "nothing else");
});

/** A Uniswap v4 quoter that pays 1:1 (decimals aside), for the planner. */
const quoter = {
  multicall: async ({ contracts }: { contracts: { functionName: string; args: [{ exactAmount: bigint }] }[] }) =>
    contracts.map((c) => (c.functionName === "allowedPool" ? true : { status: "success", result: [c.args[0].exactAmount, 0n] })),
  simulateContract: async () => ({ result: [1n, 0n] }),
} as unknown as PublicClient;

await test("swaps: sell-only, so a swap out of one goes and a swap into one never does", async () => {
  assert.ok(swapsOn(RH), "swaps on, as it ships");
  for (const [symbol, address] of Object.entries(DELISTED)) {
    assert.ok(swap.isSwapSellOnly(4663, address) && !swap.isSwapTarget(4663, address), `${symbol}: sell-only`);
    // every router that lists it keeps it: the post-quantum router for a swap out, the old vault's for a refund
    for (const r of swap.swapRoutersOn(4663)) {
      if (r.assets.some((a) => same(a, address))) assert.ok(swap.isSwapAsset(4663, address, r.address), `${symbol} on ${r.address}`);
    }
    assert.ok(swap.isSwapAsset(4663, address), `${symbol}: the router new swaps use lists it`);
    await assert.rejects(swap.planVaultSwap(quoter, 4663, { assetIn: USDG, assetOut: address, amountIn: 100_000_000n, feeBps: 25 }), /no longer takes new deposits/);
    const plan = await swap.planVaultSwap(quoter, 4663, { assetIn: address, assetOut: USDG, amountIn: 10n ** 20n, feeBps: 25 });
    assert.ok(plan.amountOut > 0n && swap.isKnownRoute(4663, address, USDG, plan.route), `${symbol} to USDG plans`);
    await assert.rejects(
      quoteSwapServer(net, { assetIn: USDG, assetOut: address, amountIn: "1000000" }, { client: quoter }),
      (e: unknown) => e instanceof SwapQuoteError && e.code === "sell_only"
    );
  }
  assert.ok(swap.isSwapTarget(4663, USDG) && swap.isSwapTarget(4663, GLOAM) && !swap.isSwapSellOnly(4663, ZERO), "USDG, GLOAM and ETH are still targets");
});

await test("a swap link that lands in one leaves the token to get out, and says why; one that pays with it still fills in", () => {
  const into = readSwapLink(new URLSearchParams({ from: "USDG", to: "PONS", amount: "10", chain: RH }), RH);
  assert.equal(into?.to, null);
  assert.equal(into?.from?.symbol, "USDG");
  assert.ok(into?.problems.some((p) => /no longer takes new deposits of PONS/.test(p)), "says why");
  const outOf = readSwapLink(new URLSearchParams({ from: "PONS", to: "USDG", amount: "10", chain: RH }), RH);
  assert.equal(outOf?.from?.symbol, "PONS");
  assert.equal(outOf?.to?.symbol, "USDG");
  assert.deepEqual(outOf?.problems, []);
});

await test("GRIFT: the SDK marks it delisted and refuses a deposit; the app offers it nowhere; no swap lands in it", async () => {
  // the SDK still lists it (an address people may look up), delisted
  const s = sdk.RH_MAINNET_ASSETS.find((a) => same(a.address, GRIFT));
  assert.ok(s && s.symbol === "GRIFT" && s.delisted === true, "SDK: listed, delisted");
  assert.throws(() => sdk.assertNotDelisted(4663, GRIFT), /no longer takes new deposits of GRIFT/);
  const rh = sdk.mainnetNetwork("robinhood");
  if (rh) assert.ok(!sdk.depositableAssets(rh).some((a) => same(a.address, GRIFT)), "SDK: not among what takes a deposit");
  // the app: not in the vault's list, so Add, requests and the partner API never offer it
  assert.ok(!tokens.shieldTokensFor(4663).some((t) => same(t.address, GRIFT)), "not in the app's vault list");
  assert.equal(tokens.isAddableToken(4663, { address: GRIFT }, new Set([GRIFT.toLowerCase()])), false, "Add: no, even with a limit read open");
  assert.ok(!tokens.limitGatedAssetsFor(4663).some((a) => same(a.address, GRIFT)), "no limit read that could open it");
  assert.ok(!requestAssetsFor(RH).some((a) => same(a.address, GRIFT)), "no new request");
  for (const raw of ["GRIFT", "grift", GRIFT]) assert.equal(findRequestAsset(RH, raw), null, `${raw}: not found for a new request`);
  assert.ok(!vaultAssets(net).some((a) => same(a.address, GRIFT)), "the partner API does not list it");
  // the hosted MCP: no request and no deposit plan in it
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const tag = "gloamr1." + Buffer.from(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))).toString("base64url");
  const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
  for (const asset of ["GRIFT", GRIFT]) {
    assert.ok((await callTool("gloam_create_payment_request", { to: tag, network: RH, asset, amount: "1" }, ctx)).isError, `request in ${asset} refused`);
    assert.ok((await callTool("gloam_plan_deposit", { network: RH, asset, amount: "1" }, ctx)).isError, `deposit plan in ${asset} refused`);
  }
  // swaps: sell-only, no router lists it, and nothing plans or quotes into it
  assert.ok(swap.isSwapSellOnly(4663, GRIFT) && !swap.isSwapTarget(4663, GRIFT), "sell-only");
  assert.ok(!swap.swapRoutersOn(4663).some((r) => r.assets.some((a) => same(a, GRIFT))), "no router lists it");
  await assert.rejects(swap.planVaultSwap(quoter, 4663, { assetIn: USDG, assetOut: GRIFT, amountIn: 100_000_000n, feeBps: 25 }), /no longer takes new deposits/);
  await assert.rejects(
    quoteSwapServer(net, { assetIn: USDG, assetOut: GRIFT, amountIn: "1000000" }, { client: quoter }),
    (e: unknown) => e instanceof SwapQuoteError && e.code === "sell_only"
  );
  const into = readSwapLink(new URLSearchParams({ from: "USDG", to: "GRIFT", amount: "10", chain: RH }), RH);
  assert.equal(into?.to, null, "a swap link into GRIFT leaves the token out");
  assert.ok((into?.problems.length ?? 0) > 0, "and says why");
});

console.log(`selftest-delist: ${passed} passed`);
