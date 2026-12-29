/**
 * Self-test: cash out to another chain (lib/cashOutCrossChain).
 *
 *  - which assets can leave which chain, and to where (Tempo: none, Relay has
 *    no strict deposit addresses there);
 *  - the net amount matches ShieldPoolCore's fee math, so the deposit address
 *    gets exactly what the order asks for;
 *  - the Relay request is a strict deposit address, exact input, refunds to
 *    the person's wallet, no app fee on top of the vault's;
 *  - readCrossChainQuote takes a real strict quote (fixture captured from
 *    api.relay.link on 2026-11-09) and refuses one whose deposit address,
 *    amount, token, recipient, refund address, deadline or shape differ.
 *    The three strict-quote fixtures were recorded from POST /quote and
 *    rewritten into the POST /quote/v3 shape on 2026-12-11
 *    (scripts/relay-quote-v3-fixture.mjs: flat steps, the deposit address as
 *    { address, type: "strict", ... }, v3 fees); Relay's signed order in them
 *    is as recorded. A v2-shaped answer is refused;
 *  - BNB Chain: USDT and USDC land there with 18 decimals, read from a real
 *    strict quote (captured 2026-11-19), and an 18-decimal answer read as 6
 *    is refused instead of shown a trillion times too big;
 *  - BNB Chain as a source (USDT and USDC, 18 decimals): never its own
 *    destination; the dollar bounds, the Relay request, the order's exact
 *    amount and the fee split all in 18 decimals, read from a real strict quote
 *    from BNB Chain USDT into Base USDC (captured 2026-11-22), one wei off refused;
 *  - Elysium: only its USDC leaves (HYPE, KNTQ and CLOAK have no strict
 *    deposit addresses at Relay);
 *  - crossChainProblem refuses a proof call that isn't bound to the quote:
 *    another address, another amount, a moved fee, another chain or asset;
 *  - the copy carries no em dashes.
 *
 * XCHAIN_LIVE=1 also asks Relay's /quote/v3 for live strict quotes and reads
 * them (no funds move). v3 takes no call without a key: it reads RELAY_API_KEY
 * from the environment, sends it as x-api-key and never prints it.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-cashout-cross-chain.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  CROSS_CHAIN_DESTINATIONS,
  SOLANA_RELAY_ID,
  XCHAIN_DEADLINE_MARGIN_SEC,
  XCHAIN_SLIPPAGE_BPS,
  cashOutNet,
  crossChainAmountProblem,
  crossChainContractProblem,
  crossChainDestination,
  crossChainDestinations,
  crossChainProblem,
  crossChainRelayBody,
  crossChainSource,
  readCrossChainQuote,
  strictNotOffered,
  validSolanaRefund,
  requoteStillFine,
  validCrossChainRecipient,
} = await import("../src/lib/cashOutCrossChain");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const USDG_RH = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDC_TEMPO = "0x20c000000000000000000000b9537d11c60e8b50";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_ELY = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const REFUND = "0x2222222222222222222222222222222222222222";
const NOW = Date.UTC(2026, 10, 9, 12, 0, 0);

const fixture = JSON.parse(readFileSync(new URL("./fixtures/relay-xchain-strict-quote.json", import.meta.url), "utf8"));
const bnbFixture = JSON.parse(readFileSync(new URL("./fixtures/relay-xchain-strict-quote-bnb.json", import.meta.url), "utf8"));
const fromBnbFixture = JSON.parse(readFileSync(new URL("./fixtures/relay-xchain-strict-quote-from-bnb.json", import.meta.url), "utf8"));
const USDT_BNB = "0x55d398326f99059fF775485246999027B3197955";
const USDC_BNB = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d";
const DEPOSIT: string = fixture.steps[0].depositAddress.address;
const base = crossChainDestination("base-usdc")!;
const ask = { sourceChainId: 4663, asset: USDG_RH, amount: 9_950_000n, destination: base, recipient: RECIPIENT, refundTo: REFUND };
const padAddr = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const transferData = (to: string, amount: bigint) => `0xa9059cbb${padAddr(to)}${amount.toString(16).padStart(64, "0")}`;

// ------------------------------------------------------------- what can go where

await test("Robinhood Chain USDG can land on Base, Ethereum, Arbitrum, Solana, BNB Chain and X Layer", () => {
  const ids = crossChainDestinations(4663, USDG_RH).map((d) => d.id);
  assert.deepEqual(ids, ["base-usdc", "ethereum-usdc", "arbitrum-usdc", "solana-usdc", "bnb-usdt", "bnb-usdc", "xlayer-usdc", "xlayer-usdg"]);
  // any case of the address
  assert.equal(crossChainDestinations(4663, USDG_RH.toUpperCase().replace("0X", "0x")).length, 8);
});

await test("Base and Ethereum stablecoins can land as USDT or USDC on BNB Chain", () => {
  for (const [chainId, asset] of [
    [8453, USDC_BASE],
    [8453, "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2"],
    [1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"],
    [1, "0xdac17f958d2ee523a2206206994597c13d831ec7"],
    [1, "0xe343167631d89b6ffc58b88d6b7fb0228795491d"],
    [1, "0x6c3ea9036406852006290770bedfcaba0e23a0e8"],
  ] as const) {
    const ids = crossChainDestinations(chainId, asset).map((d) => d.id);
    assert.ok(ids.includes("bnb-usdt") && ids.includes("bnb-usdc"), `${chainId} ${asset}`);
  }
});

await test("a destination on the vault's own chain is never offered (that is today's cash out)", () => {
  assert.ok(!crossChainDestinations(8453, USDC_BASE).some((d) => d.chainId === 8453));
  assert.ok(!crossChainDestinations(1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48").some((d) => d.chainId === 1));
});

await test("Tempo, testnets, ETH and unknown assets get no cross-chain option", () => {
  assert.deepEqual(crossChainDestinations(4217, USDC_TEMPO), []);
  assert.deepEqual(crossChainDestinations(46630, USDG_RH), []);
  assert.deepEqual(crossChainDestinations(84532, USDC_BASE), []);
  assert.deepEqual(crossChainDestinations(8453, "0x0000000000000000000000000000000000000000"), []);
  assert.deepEqual(crossChainDestinations(4663, "0xDcD80000000000000000000000000000000724d0"), []);
  assert.equal(crossChainSource(4663, USDG_RH)?.symbol, "USDG");
});

await test("Elysium: USDC leaves for any destination, HYPE and its other coins stay", () => {
  assert.deepEqual(crossChainSource(99901, USDC_ELY), { symbol: "USDC", address: USDC_ELY.toLowerCase(), decimals: 6 });
  assert.equal(crossChainDestinations(99901, USDC_ELY).length, CROSS_CHAIN_DESTINATIONS.length);
  assert.deepEqual(crossChainDestinations(99901, "0x0000000000000000000000000000000000000000"), []);
  assert.deepEqual(crossChainDestinations(99901, "0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0"), []);
  assert.deepEqual(crossChainDestinations(99901, "0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877"), []);
  assert.deepEqual(crossChainDestinations(99801, USDC_ELY), []);
});

await test("every destination is USDC, USDT or USDG with an id the API can look up, 6 decimals or 18 on BNB Chain", () => {
  const ids = new Set<string>();
  const prefix: Record<string, string> = { "BNB Chain": "bnb", "X Layer": "xlayer" };
  for (const d of CROSS_CHAIN_DESTINATIONS) {
    assert.ok(d.token.symbol === "USDC" || d.token.symbol === "USDT" || d.token.symbol === "USDG", d.id);
    assert.equal(d.token.decimals, d.chainId === 56 ? 18 : 6, `${d.id} decimals`);
    assert.equal(d.id, `${prefix[d.chain] ?? d.chain.toLowerCase()}-${d.token.symbol.toLowerCase()}`);
    assert.equal(crossChainDestination(d.id), d);
    ids.add(d.id);
  }
  assert.equal(ids.size, CROSS_CHAIN_DESTINATIONS.length, "ids are unique");
  const usdt = crossChainDestination("bnb-usdt")!;
  const usdc = crossChainDestination("bnb-usdc")!;
  assert.equal(usdt.token.address, USDT_BNB);
  assert.equal(usdc.token.address, USDC_BNB);
  assert.equal(usdt.token.logo, "/brand/tokens/usdt.png");
  assert.equal(usdt.explorerTx("0xabc"), "https://bscscan.com/tx/0xabc");
  assert.equal(usdc.explorerTx("0xabc"), "https://bscscan.com/tx/0xabc");
  const xUsdc = crossChainDestination("xlayer-usdc")!;
  const xUsdg = crossChainDestination("xlayer-usdg")!;
  assert.equal(xUsdc.chainId, 196);
  assert.equal(xUsdc.token.address, "0xb6ceceab302e2e4948951ee7843fc24e92933061");
  assert.equal(xUsdg.token.address, "0x4ae46a509f6b1d9056937ba4500cb143933d2dc8");
  assert.equal(xUsdg.token.logo, "/brand/tokens/usdg.png");
  assert.equal(xUsdg.explorerTx("0xabc"), "https://www.oklink.com/x-layer/evm/tx/0xabc");
  assert.equal(crossChainDestination("tempo-usdc"), null);
  assert.equal(crossChainDestination(undefined), null);
});

await test("BNB Chain USDT and USDC are sources, in 18 decimals, and BNB Chain is never their destination", () => {
  for (const asset of [USDT_BNB, USDC_BNB, USDT_BNB.toLowerCase(), USDC_BNB.toUpperCase().replace("0X", "0x")]) {
    const ids = crossChainDestinations(56, asset).map((d) => d.id);
    assert.deepEqual(ids, ["base-usdc", "ethereum-usdc", "arbitrum-usdc", "solana-usdc", "xlayer-usdc", "xlayer-usdg"], asset);
    assert.ok(!ids.includes("bnb-usdt") && !ids.includes("bnb-usdc"));
  }
  assert.deepEqual(crossChainSource(56, USDT_BNB), { symbol: "USDT", address: USDT_BNB.toLowerCase(), decimals: 18 });
  assert.deepEqual(crossChainSource(56, USDC_BNB), { symbol: "USDC", address: USDC_BNB.toLowerCase(), decimals: 18 });
  // BNB (the gas coin) and BDX stay on BNB Chain
  assert.deepEqual(crossChainDestinations(56, "0x0000000000000000000000000000000000000000"), []);
  assert.deepEqual(crossChainDestinations(56, "0x9d10a1ec41Fe7878429BB457e31F9b050D38c633"), []);
});

await test("the BNB Chain sources are the vault's own listing (SDK BNB_MAINNET), decimals included", async () => {
  const { BNB_MAINNET } = await import("@gloamtrade/sdk");
  assert.equal(BNB_MAINNET.usdt.address.toLowerCase(), crossChainSource(56, USDT_BNB)!.address);
  assert.equal(BNB_MAINNET.usdc.address.toLowerCase(), crossChainSource(56, USDC_BNB)!.address);
  assert.equal(BNB_MAINNET.usdt.decimals, 18);
  assert.equal(BNB_MAINNET.usdc.decimals, 18);
});

await test("recipients: a 0x wallet for EVM chains, a Solana address for Solana", () => {
  const sol = crossChainDestination("solana-usdc")!;
  assert.ok(validCrossChainRecipient(base, RECIPIENT));
  assert.ok(!validCrossChainRecipient(base, "0x0000000000000000000000000000000000000000"));
  assert.ok(!validCrossChainRecipient(base, USDC_BASE), "the token contract itself");
  assert.ok(!validCrossChainRecipient(base, "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"));
  const bnbUsdt = crossChainDestination("bnb-usdt")!;
  assert.ok(validCrossChainRecipient(bnbUsdt, RECIPIENT));
  assert.ok(!validCrossChainRecipient(bnbUsdt, USDT_BNB.toLowerCase()), "the token contract itself");
  assert.ok(!validCrossChainRecipient(bnbUsdt, "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"));
  assert.ok(validCrossChainRecipient(sol, "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"));
  assert.ok(!validCrossChainRecipient(sol, RECIPIENT));
  assert.ok(!validCrossChainRecipient(sol, "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl"));
  // like the zero address and the token contract on an EVM chain: the token's account would be opened for no one
  assert.ok(!validCrossChainRecipient(sol, "11111111111111111111111111111111"), "Solana's system program (its zero address)");
  assert.ok(!validCrossChainRecipient(sol, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), "the USDC mint itself");
});

// GodwinXbt, 17 December 2026: a cash out to another chain took Gloam's own contracts there, which every
// cash out on a vault's own chain refuses. Each of these passed against main; money Relay delivers to one
// can't come back. Read with no flags set, as on a server where swaps or the new vaults are off.
await test("recipients: never one of Gloam's own contracts on the destination chain", () => {
  const eth = crossChainDestination("ethereum-usdc")!;
  const arb = crossChainDestination("arbitrum-usdc")!;
  const ours: [string, typeof base, string, RegExp][] = [
    ["Base vault", base, "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6", /Gloam's vault on Base/],
    ["Base old vault", base, "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", /Gloam's vault on Base/],
    ["Base swap router", base, "0x5a247cA472021d3C1DB876795072C71F459053f0", /swap router/],
    ["Base memo board", base, "0xfCa1887e77f738ef9C5751974b3f3873d029F2DC", /message board/],
    ["GloamProofStage", base, "0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2", /GloamProofStage/],
    ["Ethereum vault", eth, "0x0754b84232f18f6718cf4b7fc6463863a7dae51d", /Gloam's vault on Ethereum/],
    ["Ethereum old vault", eth, "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", /Gloam's vault on Ethereum/],
    ["Ethereum swap router", eth, "0x14508a97617Fd9b0ac8909F5d09cB98A12911935", /swap router/],
    ["Ethereum memo board", eth, "0x8699D015087dE6D25d55d5ceB63b34b9d773f135", /message board/],
    ["GloamProofStage on Arbitrum", arb, "0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2", /GloamProofStage/],
  ];
  for (const [what, dest, addr, says] of ours) {
    for (const a of [addr, addr.toLowerCase(), `0x${addr.slice(2).toUpperCase()}`]) {
      assert.ok(!validCrossChainRecipient(dest, a), `${what} is refused (${a})`);
    }
    assert.match(crossChainContractProblem(dest, addr) ?? "", says, `${what}: says what it is`);
  }
  // Another token Gloam lists there is no wallet either.
  assert.match(crossChainContractProblem(base, "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2") ?? "", /token contract/, "Base USDT");
  // Matched on its own chain only: Base's board is just an address on Ethereum, and a wallet passes.
  assert.equal(crossChainContractProblem(eth, "0xfCa1887e77f738ef9C5751974b3f3873d029F2DC"), null);
  assert.ok(validCrossChainRecipient(eth, "0xfCa1887e77f738ef9C5751974b3f3873d029F2DC"));
  assert.equal(crossChainContractProblem(base, RECIPIENT), null);
  assert.equal(crossChainContractProblem(crossChainDestination("solana-usdc")!, "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"), null, "Solana is read from Solana");
});

await test("the quote route says which contract it refused", () => {
  const route = readFileSync(new URL("../src/app/api/cashout/cross-chain/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(!validCrossChainRecipient\(destination, recipient\)\) \{\s*\/\/[^\n]*\n\s*const contract = crossChainContractProblem\(destination, recipient\);/);
});

// ------------------------------------------------------------- amounts

await test("cashOutNet is ShieldPoolCore's own fee math, for any amount", () => {
  const contract = (a: bigint, bps: bigint) => a - ((a / 10_000n) * bps + ((a % 10_000n) * bps) / 10_000n);
  for (const a of [1n, 9_999n, 10_000n, 10_000_000n, 12_345_678n, 25_000_000_000n, 2n ** 120n + 7n]) {
    for (const bps of [0, 25, 50, 100]) assert.equal(cashOutNet(a, bps), contract(a, BigInt(bps)), `${a} at ${bps}`);
  }
  assert.equal(cashOutNet(10_000_000n, 50), 9_950_000n);
  assert.equal(cashOutNet(10_000_000n, -5), 10_000_000n);
});

await test("amount bounds: 1 to 25,000 dollars reach Relay", () => {
  assert.equal(crossChainAmountProblem(1_000_000n, 6), null);
  assert.equal(crossChainAmountProblem(25_000_000_000n, 6), null);
  assert.ok(crossChainAmountProblem(999_999n, 6));
  assert.ok(crossChainAmountProblem(25_000_000_001n, 6));
});

const E18 = 10n ** 18n;

await test("amount bounds in 18 decimals (BNB Chain): the same dollars, never read as 6", () => {
  const d = crossChainSource(56, USDT_BNB)!.decimals;
  assert.equal(crossChainAmountProblem(E18, d), null);
  assert.equal(crossChainAmountProblem(25_000n * E18, d), null);
  assert.ok(crossChainAmountProblem(E18 - 1n, d), "a wei under a dollar");
  assert.ok(crossChainAmountProblem(25_000n * E18 + 1n, d), "a wei over 25,000");
  // 9.95 USDT read with 6 decimals would be about 10 trillion dollars: refused, never sent on
  assert.ok(crossChainAmountProblem(9_950_000_000_000_000_000n, 6));
});

await test("the fee split in 18 decimals is exact to the wei", () => {
  const gross = 1_223_109_888_000_000_000_001n;
  const net = cashOutNet(gross, 50);
  assert.equal(net, gross - (gross * 50n) / 10_000n);
  assert.equal(net, 1_216_994_338_560_000_000_001n);
  assert.equal(cashOutNet(10n * E18, 50), 9_950_000_000_000_000_000n);
});

// ------------------------------------------------------------- the Relay request

await test("the request is a strict deposit address, exact input, refunded to the wallet, no app fee", () => {
  const body = crossChainRelayBody(ask);
  assert.equal(body.strict, true);
  assert.equal(body.useDepositAddress, true);
  assert.equal(body.tradeType, "EXACT_INPUT");
  assert.equal(body.amount, "9950000");
  assert.equal(body.refundTo, REFUND);
  assert.equal(body.recipient, RECIPIENT);
  assert.equal(body.originChainId, 4663);
  assert.equal(body.destinationChainId, 8453);
  assert.equal(body.slippageTolerance, XCHAIN_SLIPPAGE_BPS);
  assert.equal("appFees" in body, false);
  assert.equal(body.referrer, "gloam.trade", "v3 is always asked with the key, so the order is always tagged");
});

// ------------------------------------------------------------- reading Relay's answer

await test("a real strict quote is read and bound to what was asked", () => {
  const r = readCrossChainQuote(fixture, ask, NOW);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const q = r.quote;
  assert.equal(q.depositAddress, DEPOSIT);
  assert.equal(q.amountIn, "9950000");
  assert.equal(q.recipient, RECIPIENT);
  assert.equal(q.refundTo, REFUND);
  assert.equal(q.destination.id, "base-usdc");
  assert.equal(q.sourceChain, "Robinhood Chain");
  assert.equal(q.sourceSymbol, "USDG");
  assert.ok(BigInt(q.receive.minimumRaw) <= BigInt(q.receive.amountRaw));
  assert.ok(BigInt(q.receive.minimumRaw) * 10_000n >= 9_950_000n * 9_800n, "a stablecoin route keeps most of it");
  assert.ok(q.deadline * 1000 > NOW);
  // Relay's side of v3's fees: execution 0.035438 + swap 0.002947 + platform 0.000994
  assert.equal(q.feeUsd, 0.04);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixture is Relay JSON, bent field by field
function refused(mutate: (d: any) => void, a = ask, now = NOW, source: unknown = fixture): string {
  const d = JSON.parse(JSON.stringify(source));
  mutate(d);
  const r = readCrossChainQuote(d, a, now);
  assert.equal(r.ok, false, "should be refused");
  return r.ok ? "" : r.reason;
}

await test("refused: another deposit address in the transfer than the step names", () => {
  refused((d) => (d.steps[0].data.data = transferData(RECIPIENT, 9_950_000n)));
  refused((d) => (d.steps[0].depositAddress.address = RECIPIENT));
  refused((d) => (d.steps[0].depositAddress.address = "0x0000000000000000000000000000000000000000"));
  refused((d) => delete d.steps[0].depositAddress);
  // v2's shape, a bare string, is not v3's
  refused((d) => (d.steps[0].depositAddress = DEPOSIT));
});

await test("refused: an amount that isn't exactly what the vault will pay", () => {
  // Relay's transfer for one unit more or less
  refused((d) => (d.steps[0].data.data = transferData(DEPOSIT, 9_950_001n)));
  refused((d) => (d.steps[0].data.data = transferData(DEPOSIT, 9_949_999n)));
  // the signed order for another amount
  refused((d) => (d.protocol.v2.orderData.inputs[0].payment.amount = "9950001"));
  // the fixture read against another ask (the fee moved, say)
  const r = readCrossChainQuote(fixture, { ...ask, amount: 9_975_000n }, NOW);
  assert.equal(r.ok, false);
});

await test("refused: another token or chain on the paying side", () => {
  refused((d) => (d.steps[0].data.to = USDC_BASE));
  refused((d) => (d.steps[0].data.chainId = 8453));
  refused((d) => (d.steps[0].data.value = "1"));
  refused((d) => (d.protocol.v2.orderData.inputs[0].payment.currency = USDC_BASE));
  refused((d) => (d.steps[0].data.data = "0x095ea7b3" + d.steps[0].data.data.slice(10)), ask);
});

await test("refused: another recipient, output token, refund address or extra calls", () => {
  refused((d) => (d.protocol.v2.orderData.output.payments[0].recipient = REFUND));
  refused((d) => (d.protocol.v2.orderData.output.payments[0].currency = "0xaf88d065e77c8cc2239327c5edb3a432268e5831"));
  refused((d) => d.protocol.v2.orderData.output.payments.push(d.protocol.v2.orderData.output.payments[0]));
  refused((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].recipient = RECIPIENT));
  refused((d) => (d.protocol.v2.orderData.inputs[0].refunds = []));
  refused((d) => (d.protocol.v2.orderData.output.calls = [{ to: RECIPIENT, data: "0x" }]));
  // the fixture read for someone else
  assert.equal(readCrossChainQuote(fixture, { ...ask, recipient: REFUND }, NOW).ok, false);
  assert.equal(readCrossChainQuote(fixture, { ...ask, refundTo: RECIPIENT }, NOW).ok, false);
  assert.equal(readCrossChainQuote(fixture, { ...ask, destination: crossChainDestination("arbitrum-usdc")! }, NOW).ok, false);
});

await test("refused: an order that ends too soon, odd shapes and odd amounts out", () => {
  const deadline = fixture.protocol.v2.orderData.output.deadline as number;
  assert.equal(readCrossChainQuote(fixture, ask, deadline * 1000 - XCHAIN_DEADLINE_MARGIN_SEC * 1000 + 1).ok, false);
  assert.equal(readCrossChainQuote(fixture, ask, deadline * 1000 - XCHAIN_DEADLINE_MARGIN_SEC * 1000 - 1000).ok, true);
  refused((d) => d.steps.push(d.steps[0]));
  refused((d) => (d.steps[0].id = "swap"));
  refused((d) => (d.steps[0].requestId = "0x1234"));
  // v3: the request id is top-level
  refused((d) => delete d.requestId);
  refused((d) => (d.requestId = "0x1234"));
  // v2's shape: the transaction in items[], not on the step
  refused((d) => {
    d.steps[0].items = [{ status: d.steps[0].status, data: d.steps[0].data, check: d.steps[0].check }];
    delete d.steps[0].data;
  });
  refused((d) => delete d.protocol);
  refused((d) => (d.protocol.v2.orderData.output.payments[0].minimumAmount = "99999999999"));
  refused((d) => (d.protocol.v2.orderData.output.payments[0].minimumAmount = "0"));
  refused((d) => (d.details.currencyOut.amount = "20000000"), ask);
  assert.equal(readCrossChainQuote(null, ask, NOW).ok, false);
  assert.equal(readCrossChainQuote({ message: "no route" }, ask, NOW).ok, false);
});

// ------------------------------------------------------------- out of a private account on Solana

const solFixture = JSON.parse(readFileSync(new URL("./fixtures/relay-xchain-quote-from-solana.json", import.meta.url), "utf8")).response;
const USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_SOL = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SOL_NOW = Date.UTC(2026, 11, 29, 4, 0, 0);
const SOL_REFUND: string = solFixture.protocol.v2.orderData.inputs[0].refunds[0].recipient;
const solAsk = { sourceChainId: SOLANA_RELAY_ID, asset: USDC_SOL, amount: 20_000_000n, destination: base, recipient: solFixture.protocol.v2.orderData.output.payments[0].recipient as string, refundTo: SOL_REFUND };

await test("Solana USDC and USDT can leave to every chain but Solana; a mint is matched exactly", () => {
  for (const mint of [USDC_SOL, USDT_SOL]) {
    const ids = crossChainDestinations(SOLANA_RELAY_ID, mint).map((d) => d.id);
    assert.deepEqual(ids, ["base-usdc", "ethereum-usdc", "arbitrum-usdc", "bnb-usdt", "bnb-usdc", "xlayer-usdc", "xlayer-usdg"]);
  }
  assert.equal(crossChainSource(SOLANA_RELAY_ID, USDC_SOL)?.decimals, 6);
  assert.equal(crossChainSource(SOLANA_RELAY_ID, USDC_SOL.toLowerCase()), null, "base58 has two cases");
  assert.equal(crossChainSource(SOLANA_RELAY_ID, "11111111111111111111111111111111"), null, "SOL doesn't leave this way");
  assert.equal(crossChainSource(8453, USDC_SOL), null);
});

await test("the request from Solana: strict first, refunds to the private account, no app fee", () => {
  const body = crossChainRelayBody(solAsk);
  assert.equal(body.strict, true);
  assert.equal(body.useDepositAddress, true);
  assert.equal(body.user, SOL_REFUND);
  assert.equal(body.refundTo, SOL_REFUND);
  assert.equal(body.originChainId, SOLANA_RELAY_ID);
  assert.equal(body.amount, "20000000");
  assert.equal("appFees" in body, false);
  assert.equal(crossChainRelayBody(solAsk, { strict: false }).strict, false);
});

await test("an open address is asked for only when Relay says it has no strict ones", () => {
  assert.ok(strictNotOffered({ message: "strict is not supported for this origin chain" }));
  for (const m of ["Amount is too low", "no routes found", "Authentication is required for deposit address quotes", "Deposit addresses only supported for major tokens", ""]) {
    assert.equal(strictNotOffered({ message: m }), false, m);
  }
  assert.equal(strictNotOffered(null), false);
});

await test("a quote out of Solana is read and bound to what was asked", () => {
  const r = readCrossChainQuote(solFixture, solAsk, SOL_NOW);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const q = r.quote;
  assert.equal(q.depositAddress, solFixture.steps[0].depositAddress.address);
  assert.equal(q.sourceChain, "Solana");
  assert.equal(q.sourceSymbol, "USDC");
  assert.equal(q.amountIn, "20000000");
  assert.equal(q.refundTo, SOL_REFUND);
  assert.equal(q.destination.id, "base-usdc");
  assert.equal(q.receive.amountRaw, "19974857");
  assert.equal(q.receive.minimumRaw, "19874983");
  assert.equal(q.feeUsd, 0.03);
});

await test("refused out of Solana: anything the order says differently", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixture is Relay JSON, bent field by field
  const no = (f: (d: any) => void, reason: string, a = solAsk) => assert.equal(refused(f, a, SOL_NOW, solFixture), reason);
  // the address: missing, a 0x one, the mint, the system program, or the private account itself
  no((d) => delete d.steps[0].depositAddress, "deposit address");
  for (const bad of [DEPOSIT, USDC_SOL, "11111111111111111111111111111111", SOL_REFUND]) no((d) => (d.steps[0].depositAddress.address = bad), "deposit address");
  // the order's coin, amount and chain
  no((d) => (d.protocol.v2.orderData.inputs[0].payment.currency = USDT_SOL), "order token");
  no((d) => (d.protocol.v2.orderData.inputs[0].payment.currency = USDC_SOL.toLowerCase()), "order token");
  no((d) => (d.protocol.v2.orderData.inputs[0].payment.amount = "20000001"), "order amount");
  no((d) => (d.protocol.v2.orderData.inputs[0].payment.chainId = "base"), "order chain");
  // every refund goes to the person
  no((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].recipient = DEPOSIT), "refund address");
  no((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].recipient = SOL_REFUND.toLowerCase()), "refund address");
  no((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].chainId = "base"), "order chain");
  no((d) => (d.protocol.v2.orderData.inputs[0].refunds[1].recipient = REFUND), "refund address");
  no((d) => (d.protocol.v2.orderData.inputs[0].refunds = []), "refund address");
  // what lands, and where
  no((d) => (d.protocol.v2.orderData.output.payments[0].recipient = RECIPIENT), "order recipient");
  no((d) => (d.protocol.v2.orderData.output.payments[0].currency = USDG_RH), "order output token");
  no((d) => (d.protocol.v2.orderData.output.calls = [{ to: RECIPIENT, data: "0x" }]), "order calls");
  no((d) => (d.details.currencyOut.currency.chainId = 1), "lands on");
  no((d) => (d.details.currencyOut.amount = "30000000"), "amount out");
  // asked for someone else, another amount, another coin or another chain
  assert.equal(readCrossChainQuote(solFixture, { ...solAsk, recipient: RECIPIENT }, SOL_NOW).ok, false);
  assert.equal(readCrossChainQuote(solFixture, { ...solAsk, amount: 19_900_000n }, SOL_NOW).ok, false);
  assert.equal(readCrossChainQuote(solFixture, { ...solAsk, asset: USDT_SOL }, SOL_NOW).ok, false);
  assert.equal(readCrossChainQuote(solFixture, { ...solAsk, destination: crossChainDestination("ethereum-usdc")! }, SOL_NOW).ok, false);
  // and never read as a vault's, or a vault's as this
  assert.equal(readCrossChainQuote(solFixture, ask, SOL_NOW).ok, false);
  assert.equal(readCrossChainQuote(fixture, { ...solAsk, amount: 9_950_000n }, NOW).ok, false);
});

await test("a refund address on Solana: an account, never the mint or the system program", () => {
  assert.ok(validSolanaRefund(SOL_REFUND, USDC_SOL));
  for (const bad of ["", REFUND, USDC_SOL, "11111111111111111111111111111111", "0OIl" + SOL_REFUND.slice(4)]) assert.equal(validSolanaRefund(bad, USDC_SOL), false, bad);
});

// ------------------------------------------------------------- BNB Chain, 18 decimals

const bnbAsk = { ...ask, destination: crossChainDestination("bnb-usdt")! };

await test("a real strict quote into BNB Chain USDT reads in 18 decimals", () => {
  const r = readCrossChainQuote(bnbFixture, bnbAsk, NOW);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const q = r.quote;
  assert.equal(q.depositAddress, bnbFixture.steps[0].depositAddress.address);
  assert.equal(q.amountIn, "9950000", "what the vault pays stays in USDG's 6 decimals");
  assert.equal(q.destination.id, "bnb-usdt");
  assert.equal(q.destination.chain, "BNB Chain");
  assert.equal(q.destination.symbol, "USDT");
  assert.equal(q.destination.decimals, 18);
  assert.equal(q.receive.amountRaw, "9900540005258612300");
  assert.equal(q.receive.amount, "9.9005400052586123");
  assert.equal(q.receive.minimum, "9.851037305232319239");
  assert.ok(Number(q.receive.minimum) > 9.8 && Number(q.receive.amount) < 9.95, "about what went in, less Relay's cut");
});

await test("an 18-decimal answer read as 6 decimals is refused, never shown a trillion times too big", () => {
  const sixes = { ...bnbAsk, destination: { ...bnbAsk.destination, token: { ...bnbAsk.destination.token, decimals: 6 } } };
  const r = readCrossChainQuote(bnbFixture, sixes, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.reason, "amount out");
});

await test("refused: a BNB Chain quote for the other stablecoin, or for Base", () => {
  assert.equal(readCrossChainQuote(bnbFixture, { ...bnbAsk, destination: crossChainDestination("bnb-usdc")! }, NOW).ok, false);
  assert.equal(readCrossChainQuote(bnbFixture, ask, NOW).ok, false);
  assert.equal(readCrossChainQuote(fixture, bnbAsk, NOW).ok, false);
  // each change alone, on the BNB Chain answer that otherwise reads clean
  assert.equal(refused((d) => (d.protocol.v2.orderData.output.payments[0].currency = USDC_BNB.toLowerCase()), bnbAsk, NOW, bnbFixture), "order output token");
  assert.equal(refused((d) => (d.protocol.v2.orderData.output.payments[0].recipient = REFUND), bnbAsk, NOW, bnbFixture), "order recipient");
  assert.equal(refused((d) => (d.protocol.v2.orderData.inputs[0].payment.amount = "9950001"), bnbAsk, NOW, bnbFixture), "order amount");
  assert.equal(refused((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].recipient = RECIPIENT), bnbAsk, NOW, bnbFixture), "refund address");
});

await test("a BNB Chain quote binds the proof the same way", () => {
  const r = readCrossChainQuote(bnbFixture, bnbAsk, NOW);
  assert.ok(r.ok);
  const bnbCall = { chainId: 4663, asset: USDG_RH, gross: 10_000_000n, feeBps: 50, to: r.quote.depositAddress, destinationId: "bnb-usdt", recipient: RECIPIENT, refundTo: REFUND };
  assert.equal(crossChainProblem(r.quote, bnbCall, NOW), null);
  assert.ok(crossChainProblem(r.quote, { ...bnbCall, destinationId: "bnb-usdc" }, NOW));
  assert.match(crossChainProblem(r.quote, { ...bnbCall, gross: 10_000_001n }, NOW) ?? "", /amount no longer matches/);
});

// ------------------------------------------------------------- from BNB Chain, 18 decimals in

const FROM_BNB_AMOUNT = 9_950_000_000_000_000_000n;
const fromBnbAsk = { sourceChainId: 56, asset: USDT_BNB, amount: FROM_BNB_AMOUNT, destination: base, recipient: RECIPIENT, refundTo: REFUND };

await test("the request from BNB Chain carries the 18-decimal amount exactly", () => {
  const body = crossChainRelayBody(fromBnbAsk);
  assert.equal(body.amount, "9950000000000000000");
  assert.equal(body.originChainId, 56);
  assert.equal(body.originCurrency, USDT_BNB);
  assert.equal(body.destinationChainId, 8453);
  assert.equal(body.strict, true);
  assert.equal(body.useDepositAddress, true);
});

await test("a real strict quote from BNB Chain USDT to Base USDC reads clean, 18 decimals in, 6 out", () => {
  const r = readCrossChainQuote(fromBnbFixture, fromBnbAsk, NOW);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const q = r.quote;
  assert.equal(q.sourceChainId, 56);
  assert.equal(q.sourceChain, "BNB Chain");
  assert.equal(q.sourceSymbol, "USDT");
  assert.equal(q.amountIn, "9950000000000000000");
  assert.equal(q.destination.id, "base-usdc");
  assert.equal(q.destination.decimals, 6);
  assert.equal(q.receive.amountRaw, "9894150");
  assert.equal(q.receive.amount, "9.89415");
  assert.equal(q.receive.minimum, "9.844679");
  assert.equal(q.depositAddress, fromBnbFixture.steps[0].depositAddress.address);
});

await test("refused from BNB Chain: one wei more or less, the other stablecoin, or the amount in 6 decimals", () => {
  const D = fromBnbFixture.steps[0].depositAddress.address as string;
  // Relay's transfer, or the signed order, one wei off
  assert.equal(refused((d) => (d.steps[0].data.data = transferData(D, FROM_BNB_AMOUNT + 1n)), fromBnbAsk, NOW, fromBnbFixture), "transfer amount");
  assert.equal(refused((d) => (d.steps[0].data.data = transferData(D, FROM_BNB_AMOUNT - 1n)), fromBnbAsk, NOW, fromBnbFixture), "transfer amount");
  assert.equal(refused((d) => (d.protocol.v2.orderData.inputs[0].payment.amount = "9950000000000000001"), fromBnbAsk, NOW, fromBnbFixture), "order amount");
  // the fixture read against another ask
  assert.equal(readCrossChainQuote(fromBnbFixture, { ...fromBnbAsk, amount: FROM_BNB_AMOUNT - 1n }, NOW).ok, false);
  assert.equal(readCrossChainQuote(fromBnbFixture, { ...fromBnbAsk, amount: 9_950_000n }, NOW).ok, false, "the amount in 6 decimals");
  assert.equal(readCrossChainQuote(fromBnbFixture, { ...fromBnbAsk, asset: USDC_BNB }, NOW).ok, false, "USDC instead of USDT");
  assert.equal(readCrossChainQuote(fromBnbFixture, { ...fromBnbAsk, sourceChainId: 1 }, NOW).ok, false, "another chain");
  assert.equal(refused((d) => (d.protocol.v2.orderData.inputs[0].refunds[0].recipient = RECIPIENT), fromBnbAsk, NOW, fromBnbFixture), "refund address");
});

await test("a quote from BNB Chain binds the proof to the wei", () => {
  const r = readCrossChainQuote(fromBnbFixture, fromBnbAsk, NOW);
  assert.ok(r.ok);
  const gross = 10n * E18;
  const c = { chainId: 56, asset: USDT_BNB, gross, feeBps: 50, to: r.quote.depositAddress, destinationId: "base-usdc", recipient: RECIPIENT, refundTo: REFUND };
  assert.equal(crossChainProblem(r.quote, c, NOW), null);
  assert.match(crossChainProblem(r.quote, { ...c, gross: gross + 1n }, NOW) ?? "", /amount no longer matches/);
  assert.match(crossChainProblem(r.quote, { ...c, gross: gross - 2n }, NOW) ?? "", /amount no longer matches/);
  // what counts is what the vault pays Relay, to the wei: one wei less in still pays exactly 9.95 out after the fee
  assert.equal(cashOutNet(gross - 1n, 50), FROM_BNB_AMOUNT);
  assert.equal(crossChainProblem(r.quote, { ...c, gross: gross - 1n }, NOW), null);
  assert.match(crossChainProblem(r.quote, { ...c, feeBps: 25 }, NOW) ?? "", /amount no longer matches/);
  assert.ok(crossChainProblem(r.quote, { ...c, asset: USDC_BNB }, NOW));
  assert.ok(crossChainProblem(r.quote, { ...c, chainId: 8453 }, NOW));
});

// ------------------------------------------------------------- binding the proof

const q = (() => {
  const r = readCrossChainQuote(fixture, ask, NOW);
  assert.ok(r.ok);
  return r.quote;
})();
const call = { chainId: 4663, asset: USDG_RH, gross: 10_000_000n, feeBps: 50, to: DEPOSIT, destinationId: "base-usdc", recipient: RECIPIENT, refundTo: REFUND };

await test("a proof call for Relay's address and the exact amount passes", () => {
  assert.equal(crossChainProblem(q, call, NOW), null);
  assert.equal(crossChainProblem(q, { ...call, to: DEPOSIT.toLowerCase(), asset: USDG_RH.toLowerCase() }, NOW), null);
});

await test("a proof call to any other address is refused", () => {
  assert.match(crossChainProblem(q, { ...call, to: RECIPIENT }, NOW) ?? "", /bridge address it was priced for/);
  assert.match(crossChainProblem(q, { ...call, to: REFUND }, NOW) ?? "", /bridge address it was priced for/);
});

await test("a proof call whose amount, after the fee, isn't the order's is refused", () => {
  assert.match(crossChainProblem(q, { ...call, gross: 10_000_001n }, NOW) ?? "", /amount no longer matches/);
  assert.match(crossChainProblem(q, { ...call, gross: 9_950_000n }, NOW) ?? "", /amount no longer matches/);
  // the vault's fee moved between the quote and the proof
  assert.match(crossChainProblem(q, { ...call, feeBps: 25 }, NOW) ?? "", /amount no longer matches/);
  assert.match(crossChainProblem(q, { ...call, feeBps: 0 }, NOW) ?? "", /amount no longer matches/);
});

await test("another chain, asset, destination, recipient, refund or a stale order is refused", () => {
  assert.ok(crossChainProblem(q, { ...call, chainId: 8453 }, NOW));
  assert.ok(crossChainProblem(q, { ...call, asset: USDC_BASE }, NOW));
  assert.ok(crossChainProblem(q, { ...call, destinationId: "arbitrum-usdc" }, NOW));
  assert.ok(crossChainProblem(q, { ...call, recipient: REFUND }, NOW));
  assert.ok(crossChainProblem(q, { ...call, refundTo: RECIPIENT }, NOW));
  assert.ok(crossChainProblem(q, call, q.deadline * 1000));
});

await test("a fresh price within 0.5% of the one shown goes ahead, a worse one is shown again", () => {
  const at = (minimumRaw: string) => ({ receive: { amount: "0", minimum: "0", amountRaw: "0", minimumRaw } });
  assert.ok(requoteStillFine(at("10000000"), at("10000000")));
  assert.ok(requoteStillFine(at("10000000"), at("10100000")));
  assert.ok(requoteStillFine(at("10000000"), at("9950000")));
  assert.ok(!requoteStillFine(at("10000000"), at("9949999")));
});

// ------------------------------------------------------------- the route: a Solana wallet, read from Solana

{
  // The route's server-only imports load here as in the other route self-tests; Solana is faked.
  const { default: Module } = await import("node:module");
  const { fileURLToPath } = await import("node:url");
  const M = Module as unknown as { _resolveFilename: (r: string, ...rest: unknown[]) => string };
  const resolve = M._resolveFilename;
  const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
  M._resolveFilename = function (r: string, ...rest: unknown[]) {
    return r === "server-only" ? stub : resolve.call(this, r, ...rest);
  };
  const env = process.env as Record<string, string | undefined>;
  const kept = { NEXT_PUBLIC_SOLANA_RINGS_ENABLED: env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED, RELAY_API_KEY: env.RELAY_API_KEY, CHAINALYSIS_API_KEY: env.CHAINALYSIS_API_KEY, SCREENING_CHAINALYSIS_ORACLE: env.SCREENING_CHAINALYSIS_ORACLE, HELIUS_API_KEY: env.HELIUS_API_KEY };
  delete env.RELAY_API_KEY; // the route stops just after the Solana read: no Relay call
  env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1"; // a cash out of a private account on Solana is offered only while it is on
  delete env.CHAINALYSIS_API_KEY;
  env.SCREENING_CHAINALYSIS_ORACLE = "0";
  env.HELIUS_API_KEY = "poc-helius-key-00000";
  const realFetch = globalThis.fetch;
  let at: "nothing" | "wallet" | "token_account" | "mint" | "program" | "squads" | "down" = "nothing";
  const asked: string[][] = [];
  // Relay's side, for the cash outs that get that far: what it was asked, and its answers in order.
  const relay: { asked: Record<string, unknown>[]; answers: { status: number; json: unknown }[] } = { asked: [], answers: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(input) === "https://api.relay.link/quote/v3") {
      relay.asked.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const a = relay.answers.shift();
      if (!a) throw new Error("Relay wasn't expected to be asked");
      return new Response(JSON.stringify(a.json), { status: a.status, headers: { "content-type": "application/json" } });
    }
    const body = JSON.parse(String(init.body ?? "{}")) as { id: unknown; method: string; params: unknown[] };
    if (body.method !== "getMultipleAccounts") throw new Error(`unexpected ${body.method}`);
    asked.push(body.params[0] as string[]);
    if (at === "down") return new Response("bad gateway", { status: 502 });
    const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"; // ggignore
    const one =
      at === "nothing"
        ? null
        : at === "wallet"
          ? { owner: "11111111111111111111111111111111", executable: false, lamports: 5_000_000, data: ["", "base64"] }
          : at === "token_account"
            ? { owner: TOKEN, executable: false, lamports: 2_039_280, data: [Buffer.alloc(165).toString("base64"), "base64"] }
            : at === "mint"
              ? { owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", executable: false, lamports: 1_461_600, data: [Buffer.alloc(82).toString("base64"), "base64"] } // ggignore
              : at === "program"
                ? { owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, lamports: 1, data: ["", "base64"] }
                : { owner: "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf", executable: false, lamports: 1, data: ["", "base64"] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: [one] } }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const route = await import("../src/app/api/cashout/cross-chain/route");
  const WALLET = "Recipient11111111111111111111111111111111111"; // made up for this test
  let ip = 0;
  const post = async (recipient: string, destination = "solana-usdc") => {
    const res = await route.POST(
      new Request("http://localhost/api/cashout/cross-chain", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip}` },
        body: JSON.stringify({ network: "robinhood-mainnet", asset: USDG_RH, amount: "9950000", destination, recipient, refundTo: REFUND }),
      }),
    );
    return { status: res.status, message: ((await res.json()) as { error?: { message?: string } }).error?.message ?? "" };
  };
  const OFF = "Cashing out to another chain isn't switched on right now.";
  try {
    for (const [state, want] of [
      ["token_account", 400],
      ["mint", 400],
      ["program", 400],
    ] as const) {
      await test(`the route refuses a Solana ${state.replace("_", " ")} pasted as the wallet`, async () => {
        at = state;
        const r = await post(WALLET);
        assert.equal(r.status, want);
        assert.match(r.message, /token account or a program, not a wallet/);
      });
    }
    await test("Solana not answering stops the quote (fail closed)", async () => {
      at = "down";
      const r = await post(WALLET);
      assert.equal(r.status, 502);
      assert.equal(r.message, "Solana is slow to answer. Try again.");
    });
    for (const state of ["nothing", "wallet", "squads"] as const) {
      await test(`a Solana address with ${state === "nothing" ? "nothing at it yet" : state === "wallet" ? "a wallet" : "a program's account for someone (a Squads vault)"} goes on`, async () => {
        at = state;
        const r = await post(WALLET);
        assert.equal(r.status, 503);
        assert.equal(r.message, OFF);
      });
    }
    await test("the read names the recipient alone, and a 0x destination never asks Solana", async () => {
      assert.ok(asked.length > 0 && asked.every((k) => k.length === 1 && k[0] === WALLET));
      const n = asked.length;
      const r = await post(RECIPIENT, "base-usdc");
      assert.equal(r.status, 503);
      assert.equal(asked.length, n);
    });

    const fromSolana = async (over: Record<string, unknown> = {}) => {
      const res = await route.POST(
        new Request("http://localhost/api/cashout/cross-chain", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip}` },
          body: JSON.stringify({ network: "solana-mainnet", asset: USDC_SOL, amount: "20000000", destination: "base-usdc", recipient: solAsk.recipient, refundTo: SOL_REFUND, ...over }),
        }),
      );
      const json = (await res.json()) as { data?: { depositAddress?: string; sourceChain?: string }; error?: { message?: string } };
      return { status: res.status, message: json.error?.message ?? "", data: json.data };
    };
    await test("out of Solana the route refuses another coin, a wallet's refund address, Solana itself, a wrong recipient and odd amounts", async () => {
      at = "nothing";
      for (const over of [{ asset: USDC_BASE }, { asset: "So11111111111111111111111111111111111111112" }, { refundTo: REFUND }, { refundTo: USDC_SOL }, { destination: "solana-usdc" }, { recipient: SOL_REFUND }, { amount: "999999" }, { amount: "25000000001" }]) {
        assert.equal((await fromSolana(over)).status, 400, JSON.stringify(over));
      }
      assert.equal(relay.asked.length, 0);
    });
    await test("out of Solana a refund address no one can sign for stops it, and so does Solana not answering", async () => {
      at = "token_account";
      assert.equal((await fromSolana()).status, 400);
      at = "down";
      assert.equal((await fromSolana()).status, 502);
      at = "nothing";
      const r = await fromSolana();
      assert.equal(r.status, 503);
      assert.equal(r.message, OFF);
      assert.deepEqual(asked.at(-1), [SOL_REFUND], "the 0x recipient is never asked of Solana");
      assert.equal(relay.asked.length, 0);
    });
    env.RELAY_API_KEY = "poc-relay-key";
    // The fixture's order, still open for the day this runs.
    const open = JSON.parse(JSON.stringify(solFixture));
    open.protocol.v2.orderData.output.deadline = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
    await test("out of Solana a strict quote is given as it is, after its address is read from Solana", async () => {
      relay.answers = [{ status: 200, json: open }];
      const r = await fromSolana();
      assert.equal(r.status, 200, r.message);
      assert.equal(r.data?.depositAddress, solFixture.steps[0].depositAddress.address);
      assert.equal(r.data?.sourceChain, "Solana");
      assert.deepEqual(asked.at(-1), [solFixture.steps[0].depositAddress.address]);
      assert.deepEqual(relay.asked.map((b) => b.strict), [true]);
    });
    await test("out of Solana an open address is asked for only after Relay says it has no strict ones", async () => {
      relay.asked = [];
      relay.answers = [{ status: 400, json: { message: "strict is not supported for this origin chain", errorCode: "INVALID_INPUT" } }, { status: 200, json: open }];
      assert.equal((await fromSolana()).status, 200);
      assert.deepEqual(relay.asked.map((b) => b.strict), [true, false]);
      relay.asked = [];
      relay.answers = [{ status: 400, json: { message: "Amount is too low", errorCode: "AMOUNT_TOO_LOW" } }];
      const low = await fromSolana();
      assert.equal(low.status, 502);
      assert.match(low.message, /too small/);
      assert.deepEqual(relay.asked.map((b) => b.strict), [true], "no second try for another reason");
    });
    await test("a vault's cash out stays strict: no open address, whatever Relay says", async () => {
      relay.asked = [];
      relay.answers = [{ status: 400, json: { message: "strict is not supported for this origin chain", errorCode: "INVALID_INPUT" } }];
      assert.equal((await post(RECIPIENT, "base-usdc")).status, 502);
      assert.deepEqual(relay.asked.map((b) => b.strict), [true]);
    });
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(kept)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
}

// ------------------------------------------------------------- copy

await test("no em dashes in the new copy", () => {
  for (const f of [
    "../src/lib/cashOutCrossChain.ts",
    "../src/components/app/CrossChainCashOut.tsx",
    "../src/app/api/cashout/cross-chain/route.ts",
  ]) {
    assert.equal(readFileSync(new URL(f, import.meta.url), "utf8").includes("—"), false, f);
  }
});

// ------------------------------------------------------------- live (opt-in)

if (process.env.XCHAIN_LIVE === "1") {
  const { RELAY_QUOTE_URL, fetchRelayQuote } = await import("../src/lib/relayQuote");
  // Read from the environment and sent as x-api-key only; never printed.
  const KEY = process.env.RELAY_API_KEY?.trim() ?? "";
  await test("live: /quote/v3 refuses a call with no key (why a route with no key refuses before it asks)", async () => {
    const res = await fetch(RELAY_QUOTE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(crossChainRelayBody(ask)),
    });
    const body = (await res.json()) as { errorCode?: string };
    assert.equal(res.status, 401);
    assert.equal(body.errorCode, "UNAUTHORIZED_QUOTE");
  });
  if (!KEY) throw new Error("the rest of XCHAIN_LIVE=1 needs RELAY_API_KEY: /quote/v3 takes no call without it");
  for (const [id, chainId, asset] of [
    // from BNB Chain, 18 decimals in
    ["base-usdc", 56, USDT_BNB],
    ["solana-usdc", 56, USDC_BNB],
    ["xlayer-usdg", 56, USDT_BNB],
    ["base-usdc", 4663, USDG_RH],
    ["solana-usdc", 4663, USDG_RH],
    ["arbitrum-usdc", 8453, USDC_BASE],
    ["bnb-usdt", 4663, USDG_RH],
    ["bnb-usdc", 8453, USDC_BASE],
    ["bnb-usdt", 1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"],
    ["xlayer-usdg", 4663, USDG_RH],
    ["xlayer-usdc", 8453, USDC_BASE],
    ["base-usdc", 99901, USDC_ELY],
    ["solana-usdc", 99901, USDC_ELY],
  ] as const) {
    await test(`live: a strict quote ${chainId} to ${id} reads clean`, async () => {
      const destination = crossChainDestination(id)!;
      const recipient = destination.kind === "svm" ? "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1" : RECIPIENT;
      // 9.95 in the source's own decimals (18 on BNB Chain)
      const amount = 995n * 10n ** BigInt(crossChainSource(chainId, asset)!.decimals - 2);
      const a = { sourceChainId: chainId, asset, amount, destination, recipient, refundTo: REFUND };
      const answer = await fetchRelayQuote(crossChainRelayBody(a), KEY);
      const r = readCrossChainQuote(answer.data, a);
      assert.ok(r.ok, r.ok ? "" : r.reason);
      console.log(`    ${r.quote.receive.amount} ${r.quote.destination.symbol} on ${r.quote.destination.chain}, at least ${r.quote.receive.minimum}, deposit ${r.quote.depositAddress}`);
    });
  }
  await test("live: Elysium HYPE has no strict deposit addresses (why only its USDC leaves)", async () => {
    const answer = await fetchRelayQuote(crossChainRelayBody({ sourceChainId: 99901, asset: "0x0000000000000000000000000000000000000000", amount: 10n ** 18n, destination: base, recipient: RECIPIENT, refundTo: REFUND }), KEY);
    assert.equal(answer.ok, false);
    assert.match(String(answer.data?.message), /deposit address/i);
  });
  await test("live: Tempo has no strict deposit addresses (why it is left out)", async () => {
    const answer = await fetchRelayQuote(crossChainRelayBody({ sourceChainId: 4217, asset: USDC_TEMPO, amount: 9_950_000n, destination: base, recipient: RECIPIENT, refundTo: REFUND }), KEY);
    assert.equal(answer.ok, false);
    assert.match(String(answer.data?.message), /strict/i);
  });
}

console.log(`\n${passed} passed`);
