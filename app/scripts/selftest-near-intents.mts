/**
 * Self-test: money in and out through NEAR Intents' 1Click (lib/nearIntents,
 * /api/near-intents/*). Every fetch is stubbed: nothing leaves the process.
 *
 *  - the flag: off by default, "in" for bringing money over only, and every
 *    route answers 404 while it is off (run again in a child process);
 *  - the assets match 1Click's own list (fixture, 2026-12-23) and the vaults'
 *    stablecoins, decimals included. Elysium and Tempo are on neither;
 *  - address checks with checksums, on made-up and published addresses and on
 *    every Bitcoin, Zcash, Litecoin and Tron address in ofacCoins.json. Never
 *    a vault, a token, intents.near, a testnet address or the wrong chain's;
 *  - Gloam's fee: only with the partner key, a rate and a NEAR account, asked
 *    for so that Gloam's half is the rate set, and refused when the answer
 *    sends it elsewhere or takes more;
 *  - readNearQuote reads three recorded answers and refuses one with any bound
 *    field changed: recipient, refund address, amount, assets, slippage,
 *    deadline, deposit address, memo, signature, minimum, units;
 *  - crossChainProblem holds a NEAR Intents cash out to the proof's own call,
 *    and neither route's destination can be priced by the other;
 *  - the routes: strict bodies, screening before 1Click is asked, the key sent
 *    to 1Click only and never returned, and a status with no wallet in it;
 *  - the copy: two steps said up front, what is public said, no em dashes.
 *
 * NEAR_INTENTS_LIVE=1 also asks 1Click for one live dry quote per asset and
 * direction (no key, no deposit address, no funds move).
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-near-intents.mts
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- stubbed bodies and 1Click JSON, read field by field */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { base58, bech32, bech32m } from "@scure/base";
import { sha256 } from "viem";

const APP = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? `${APP}/scripts/server-only-stub.cjs` : resolve.call(this, req, ...rest);
};

const OFF = process.argv[2] === "off";
const KEY = "selftest-near-key";
const env = process.env as Record<string, string | undefined>;
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "CHAINALYSIS_API_KEY", "VERCEL", "BRIDGE_FEE_BPS", "NEAR_INTENTS_FEE_RECIPIENT"]) delete env[k];
env.SCREENING_CHAINALYSIS_ORACLE = "0";
env.GLOAM_RATE_LIMIT_KEY = "11".repeat(32);
env.NEAR_INTENTS_API_KEY = KEY;
env.NEXT_PUBLIC_BNB_ENABLED = "1";
env.NEXT_PUBLIC_BNB_LIVE_SINCE = "19 November 2026";
if (OFF) delete env.NEXT_PUBLIC_NEAR_INTENTS_ENABLED;
else env.NEXT_PUBLIC_NEAR_INTENTS_ENABLED = "1";

const realFetch = globalThis.fetch;
type Seen = { url: string; body: any; key: string | null };
const seen: Seen[] = [];
let oneClick: (url: string, body: any) => Response = () => {
  throw new Error("no 1Click stub");
};
let solana: "wallet" | "token" | "down" = "wallet";
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : (input.url ?? String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (url.startsWith("https://1click.chaindefuser.com/")) {
    seen.push({ url, body, key: new Headers(init?.headers).get("x-api-key") });
    return oneClick(url, body);
  }
  if (body?.jsonrpc && /solana|helius/.test(url)) {
    if (solana === "down") return new Response("bad gateway", { status: 502 });
    const value =
      solana === "wallet"
        ? { owner: "11111111111111111111111111111111", executable: false, lamports: 5_000_000, data: ["", "base64"] }
        : { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, lamports: 2_039_280, data: [Buffer.alloc(165).toString("base64"), "base64"] }; // ggignore
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: [value] } });
  }
  throw new Error(`blocked outbound fetch: ${url}`);
}) as typeof fetch;

const near = await import("../src/lib/nearIntents");
const x = await import("../src/lib/cashOutCrossChain");
const { BRIDGE_DESTINATIONS } = await import("../src/lib/bridge");
const add = await import("../src/app/api/near-intents/add/route");
const out = await import("../src/app/api/near-intents/cash-out/route");
const stat = await import("../src/app/api/near-intents/status/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

let ip = 0;
const post = async (route: { POST: (r: Request) => Promise<Response> }, body: unknown, from?: string) => {
  const res = await route.POST(
    new Request("http://localhost/api/near-intents", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": from ?? `198.51.${100 + Math.floor(++ip / 200)}.${(ip % 200) + 1}` },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
  const text = await res.text();
  const json = JSON.parse(text) as { ok: boolean; data?: any; error?: { message: string } };
  return { status: res.status, text, data: json.data, message: json.error?.message ?? "" };
};
const status = async (address: string) => {
  const res = await stat.GET(new Request(`http://localhost/api/near-intents/status?depositAddress=${encodeURIComponent(address)}`, { headers: { "x-forwarded-for": `203.0.113.${(++ip % 200) + 1}` } }));
  const text = await res.text();
  return { status: res.status, text, data: (JSON.parse(text) as any).data, message: (JSON.parse(text) as any).error?.message ?? "" };
};

const ME = "0x1111111111111111111111111111111111111111";
const REFUND = "0x2222222222222222222222222222222222222222";
const T1 = "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs";
const BC1 = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDT_BNB = "0x55d398326f99059fF775485246999027B3197955";

if (OFF) {
  await test("off: every route answers 404 and asks nobody", async () => {
    assert.equal(near.NEAR_INTENTS_MODE, "off");
    assert.equal((await post(add, { network: "robinhood-mainnet", coin: "zec", amount: "0.14", recipient: ME, refundTo: T1 })).status, 404);
    assert.equal((await post(out, { network: "robinhood-mainnet", asset: USDG, amount: "99500000", destination: "near:btc", recipient: BC1, refundTo: REFUND })).status, 404);
    assert.equal((await status(REFUND)).status, 404);
    assert.equal(seen.length, 0);
  });
  await test("off: a cash out offers Relay's destinations alone", () => {
    assert.ok(x.crossChainDestinations(4663, USDG).every((d) => d.via === undefined));
  });
  process.exit(0);
}

type Recorded = { asked: any; answer: any };
const fixture = (name: string): Recorded => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const zecIn = fixture("near-1click-zec-to-robinhood");
const btcOut = fixture("near-1click-robinhood-to-btc");
const zecOut = fixture("near-1click-bnb-to-zec");
const NOW = Date.UTC(2026, 11, 23, 22, 1, 30);
const usdg = near.nearVaultAsset(4663, USDG)!;
const usdtBnb = near.nearVaultAsset(56, USDT_BNB)!;
const coin = (id: string) => near.nearCoin(id)!;
const askOf = (r: Recorded, origin: any, destination: any): any => ({
  origin,
  destination,
  amount: BigInt(r.asked.amount),
  recipient: r.asked.recipient,
  refundTo: r.asked.refundTo,
  deadline: Date.parse(r.asked.deadline),
  fee: null,
});
const askZec = askOf(zecIn, coin("zec"), usdg);
const askBtc = askOf(btcOut, usdg, coin("btc"));
const askBnb = askOf(zecOut, usdtBnb, coin("zec"));
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// ------------------------------------------------------------- the flag

await test("the flag: off unless it is asked for, and in-only on its own word", () => {
  for (const v of [undefined, "", "0", "false", "off", "no", "yes please"]) assert.equal(near.nearIntentsMode(v), "off", String(v));
  for (const v of ["1", "true", "on", "yes", " TRUE "]) assert.equal(near.nearIntentsMode(v), "all", v);
  assert.equal(near.nearIntentsMode("in"), "in");
});

await test("with the flag unset the routes are closed (child process)", () => {
  const said = execFileSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "off"], { encoding: "utf8", env: process.env });
  assert.equal(said.match(/^ok {2}off:/gm)?.length, 2, said);
});

// ------------------------------------------------------------- assets

await test("every asset is on 1Click's list with the same symbol and decimals", () => {
  const tokens = JSON.parse(readFileSync(new URL("./fixtures/near-1click-tokens.json", import.meta.url), "utf8")) as { assetId: string; decimals: number; symbol: string; contractAddress?: string }[];
  for (const a of [...near.NEAR_COINS, ...near.NEAR_VAULT_ASSETS]) {
    const t = tokens.find((r) => r.assetId === a.assetId);
    assert.ok(t, a.assetId);
    assert.equal(t.decimals, a.decimals, a.assetId);
    assert.equal(t.symbol.replace(/^w(?=NEAR$)/, ""), a.symbol, a.assetId);
    if ("address" in a) assert.equal(t.contractAddress?.toLowerCase(), a.address);
  }
});

await test("the vaults' stablecoins are the ones Gloam's own lists hold", () => {
  for (const a of near.NEAR_VAULT_ASSETS) {
    const s = x.crossChainSource(a.chainId, a.address);
    assert.ok(s, `${a.chain} ${a.symbol}`);
    assert.equal(s.decimals, a.decimals);
  }
  for (const family of ["robinhood", "base", "ethereum", "bnb"] as const) {
    const d = BRIDGE_DESTINATIONS[family]!;
    const id = { robinhood: 4663, base: 8453, ethereum: 1, bnb: 56 }[family];
    assert.equal(near.nearVaultAsset(id, d.token.address)?.symbol, d.token.symbol, family);
  }
  assert.ok(near.NEAR_VAULT_ASSETS.every((a) => a.chainId !== 99901 && a.chainId !== 4217), "Elysium and Tempo aren't on 1Click");
});

// ------------------------------------------------------------- addresses

const check58 = (version: number, fill = 7) => {
  const body = new Uint8Array([version, ...new Uint8Array(20).fill(fill)]);
  return base58.encode(new Uint8Array([...body, ...sha256(sha256(body, "bytes"), "bytes").slice(0, 4)]));
};
const segwit = (hrp: string, version: number, size: number, codec: typeof bech32 = version === 0 ? bech32 : bech32m) =>
  codec.encode(hrp, [version, ...codec.toWords(new Uint8Array(size).fill(9))]);
const SOL = base58.encode(new Uint8Array(32).fill(7)); // made up for this test

await test("addresses each chain can pay are taken", () => {
  const good: [any, string][] = [
    ["bvm", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"], // ggignore
    ["bvm", check58(0x05)],
    ["bvm", BC1],
    ["bvm", segwit("bc", 0, 32)],
    ["bvm", segwit("bc", 1, 32)],
    ["zec", T1],
    ["ltc", check58(0x30)],
    ["ltc", check58(0x32)],
    ["ltc", segwit("ltc", 0, 20)],
    ["doge", check58(0x1e)],
    ["doge", check58(0x16)],
    ["tvm", check58(0x41)],
    ["svm", SOL],
    ["near", "gloam.near"],
    ["near", "pay.gloam_team.near"],
    ["near", "someone.tg"],
    ["near", "ab".repeat(32)],
    ["near", ME],
  ];
  for (const [kind, v] of good) assert.equal(near.nearAddressProblem(kind, v), null, `${kind} ${v}`);
});

await test("anything else is refused: typos, testnets, other chains, contracts, shielded Zcash", () => {
  const typo = (v: string) => v.slice(0, -1) + (v.endsWith("s") ? "t" : "s");
  const bad: [any, string][] = [
    ["bvm", ""],
    ["bvm", typo(check58(0x00))],
    ["bvm", typo(BC1)],
    ["bvm", BC1.toUpperCase()],
    ["bvm", check58(0x6f)],
    ["bvm", segwit("tb", 0, 20)],
    ["bvm", segwit("bc", 1, 32, bech32)],
    ["bvm", segwit("bc", 0, 25)],
    ["bvm", segwit("ltc", 0, 20)],
    ["bvm", ME],
    ["zec", typo(T1)],
    ["zec", "zs1" + "q".repeat(75)],
    ["zec", "u1" + "q".repeat(100)],
    ["zec", BC1],
    ["ltc", check58(0x05)],
    ["ltc", BC1],
    ["ltc", "ltcmweb1qq" + "q".repeat(100)],
    ["doge", check58(0x00)],
    ["tvm", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"],
    ["tvm", check58(0x00)],
    ["svm", "11111111111111111111111111111111"],
    ["svm", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
    ["svm", ME],
    ["svm", "Recipient11111111111111111111111111111111111"], // 33 bytes
    ["near", "intents.near"],
    ["near", "wrap.near"],
    ["near", "zec.omft.near"],
    ["near", "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1"],
    ["near", "0".repeat(64)],
    ["near", "someone.testnet"],
    ["near", "Gloam.near"],
    ["near", "near@gloam"],
    ["near", ".near"],
    ["near", "0x" + "0".repeat(40)],
  ];
  for (const [kind, v] of bad) {
    const said = near.nearAddressProblem(kind, v);
    assert.ok(said && !said.includes("undefined"), `${kind} ${v}`);
  }
  assert.match(near.nearAddressProblem("zec", "u1" + "q".repeat(100))!, /Shielded and unified addresses aren't taken/);
  assert.match(near.nearAddressProblem("ltc", check58(0x05))!, /could be a Bitcoin address/);
});

await test("every address on OFAC's Bitcoin, Zcash, Litecoin and Tron lists passes the checksum rules", () => {
  const list = JSON.parse(readFileSync(`${APP}/src/lib/ofacCoins.json`, "utf8")) as { addresses: string[]; count: number };
  assert.equal(list.addresses.length, list.count);
  const odd = list.addresses.filter((a) => !(["bvm", "zec", "ltc", "tvm"] as const).some((k) => near.nearAddressProblem(k, a) === null));
  assert.deepEqual(odd, []);
});

await test("a vault, a token and the zero address are never where money lands", () => {
  for (const v of ["0xc62c2485f9cd4485f506be5f8a897645e7cf387e", "0x39e28cde55cab798874746ac52cb4b5cc99a0194", USDG, "0x" + "0".repeat(40), "nope"]) {
    assert.ok(near.nearEvmProblem(4663, "Robinhood Chain", v), v);
  }
  assert.equal(near.nearEvmProblem(4663, "Robinhood Chain", ME), null);
});

// ------------------------------------------------------------- the fee

await test("Gloam's fee needs the key, a rate and a NEAR account of its own", () => {
  const on = { NEAR_INTENTS_API_KEY: "k", BRIDGE_FEE_BPS: "25", NEAR_INTENTS_FEE_RECIPIENT: "gloam.near" };
  assert.deepEqual(near.nearFeeSetting(on), { bps: 25, recipient: "gloam.near" });
  // 1Click keeps half of what is asked for: Gloam's half is the rate set.
  assert.deepEqual(near.nearAppFees({ bps: 25, recipient: "gloam.near" }), [{ recipient: "gloam.near", fee: 50 }]);
  for (const patch of [
    { NEAR_INTENTS_API_KEY: "" },
    { BRIDGE_FEE_BPS: "0" },
    { BRIDGE_FEE_BPS: "101" },
    { BRIDGE_FEE_BPS: "2.5" },
    { BRIDGE_FEE_BPS: undefined },
    { NEAR_INTENTS_FEE_RECIPIENT: undefined },
    { NEAR_INTENTS_FEE_RECIPIENT: "not an account" },
    { NEAR_INTENTS_FEE_RECIPIENT: "intents.near" },
  ])
    assert.equal(near.nearFeeSetting({ ...on, ...patch }), null, JSON.stringify(patch));
  assert.equal(near.nearAppFees(null), undefined);
});

const withFee = (rows: unknown) => {
  const a = clone(zecIn.answer);
  a.quoteRequest.appFees = rows;
  return near.readNearQuote(a, { ...askZec, fee: { bps: 25, recipient: "gloam.near" } }, NOW);
};
await test("a fee is shown as Gloam's share, and refused when it goes elsewhere or is more", () => {
  const ok = withFee([{ recipient: "gloam.near", fee: 25 }]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.quote.appFee, { bps: 25, usd: 0.25 });
  for (const rows of [[], [{ recipient: "other.near", fee: 25 }], [{ recipient: "gloam.near", fee: 51 }], [{ recipient: "gloam.near", fee: 25 }, { recipient: "gloam.near", fee: 25 }], undefined])
    assert.equal(withFee(rows).ok, false, JSON.stringify(rows));
  // None asked for: none may appear.
  const sneaked = clone(zecIn.answer);
  sneaked.quoteRequest.appFees = [{ recipient: "other.near", fee: 25 }];
  assert.equal(near.readNearQuote(sneaked, askZec, NOW).ok, false);
});

// ------------------------------------------------------------- the quote

await test("the request is exact input, one plain deposit address, both ends on their own chains", () => {
  const b = near.nearQuoteBody(askZec);
  assert.equal(b.swapType, "EXACT_INPUT");
  assert.equal(b.depositMode, "SIMPLE");
  assert.equal(b.depositType, "ORIGIN_CHAIN");
  assert.equal(b.refundType, "ORIGIN_CHAIN");
  assert.equal(b.recipientType, "DESTINATION_CHAIN");
  assert.equal(b.dry, false);
  assert.equal(b.slippageTolerance, 100);
  assert.equal("appFees" in b, false);
  assert.equal(near.nearQuoteBody({ ...askZec, origin: coin("solana-usdc") }).slippageTolerance, 50);
});

await test("three recorded answers read back what they said", () => {
  const a = near.readNearQuote(zecIn.answer, askZec, NOW);
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(a.quote.amountIn, "14000000");
  assert.equal(a.quote.amountOut, "99827557");
  assert.equal(a.quote.minOut, "98829281");
  assert.equal(a.quote.depositAddress, zecIn.answer.quote.depositAddress);
  assert.equal(a.quote.deadline, Date.parse(zecIn.asked.deadline));
  const b = near.readNearQuote(btcOut.answer, askBtc, NOW);
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal(b.quote.amountOut, "209206");
  const c = near.readNearQuote(zecOut.answer, askBnb, NOW);
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(c.quote.amountIn, "99500000000000000000");
});

await test("one changed field and the answer is refused", () => {
  const cases: [string, (a: any) => void][] = [
    ["recipient", (a) => (a.quoteRequest.recipient = REFUND)],
    ["refundTo", (a) => (a.quoteRequest.refundTo = "t3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd")],
    ["amount asked", (a) => (a.quoteRequest.amount = "14000001")],
    ["amount taken in", (a) => (a.quote.amountIn = "14000001")],
    ["a range of amounts", (a) => (a.quote.minAmountIn = "13900000")],
    ["origin asset", (a) => (a.quoteRequest.originAsset = "nep141:btc.omft.near")],
    ["destination asset", (a) => (a.quoteRequest.destinationAsset = "nep141:zec.omft.near")],
    ["recipient type", (a) => (a.quoteRequest.recipientType = "INTENTS")],
    ["refund type", (a) => (a.quoteRequest.refundType = "INTENTS")],
    ["deposit mode", (a) => (a.quoteRequest.depositMode = "MEMO")],
    ["swap type", (a) => (a.quoteRequest.swapType = "FLEX_INPUT")],
    ["slippage", (a) => (a.quoteRequest.slippageTolerance = 500)],
    ["deadline", (a) => (a.quoteRequest.deadline = "2026-12-24T09:01:18.759Z")],
    ["a dry quote", (a) => (a.quoteRequest.dry = true)],
    ["no deposit address", (a) => delete a.quote.depositAddress],
    ["a deposit address on another chain", (a) => (a.quote.depositAddress = REFUND)],
    ["a deposit address that is the refund address", (a) => (a.quote.depositAddress = T1)],
    ["a memo", (a) => (a.quote.depositMemo = "12345")],
    ["no signature", (a) => delete a.signature],
    ["no id", (a) => delete a.correlationId],
    ["nothing out", (a) => (a.quote.amountOut = "0")],
    ["a minimum past the slippage", (a) => (a.quote.minAmountOut = "98000000")],
    ["a minimum over the amount", (a) => (a.quote.minAmountOut = "99827558")],
    ["a stablecoin read with other decimals", (a) => ((a.quote.amountOut = "99827557000000"), (a.quote.minAmountOut = "98829281430000"))],
    ["no dollar value", (a) => (a.quote.amountInUsd = null)],
    ["far more out than in", (a) => (a.quote.amountInUsd = "50")],
  ];
  for (const [name, change] of cases) {
    const a = clone(zecIn.answer);
    change(a);
    assert.equal(near.readNearQuote(a, askZec, NOW).ok, false, name);
  }
  for (const junk of [null, [], "x", {}, { quote: {} }]) assert.equal(near.readNearQuote(junk, askZec, NOW).ok, false);
});

await test("1Click's refusals come back as what to change", () => {
  const say = (m: string, a: any = askZec) => near.nearRefusal(m, a);
  assert.equal(say("Amount is too low for bridge, try at least 123456"), "That's too small for this route. It needs at least 0.001235 ZEC.");
  assert.equal(say("Amount is too low for bridge, try at least 10009679364443587", askBnb), "That's too small for this route. It needs at least 0.02 USDT.");
  assert.equal(say("recipient is not valid"), "Check the address on Robinhood Chain.");
  assert.equal(say("refundTo is not valid"), "Check the refund address on Zcash.");
  assert.equal(say("Internal server error"), null);
  assert.match(say("Internal server error", { ...askBtc, destination: coin("near") })!, /no NEAR account/);
});

// ------------------------------------------------------------- the cash out

const btcDest = x.nearCrossChainDestination("near:btc")!;
const btcRead = near.readNearQuote(btcOut.answer, askBtc, NOW);
assert.ok(btcRead.ok);
const btcQuote = x.nearCrossChainQuote(btcRead.quote, { origin: usdg, destination: btcDest.destination, recipient: btcOut.asked.recipient, refundTo: btcOut.asked.refundTo });
const bound = { chainId: 4663, asset: USDG, gross: 100_000_000n, feeBps: 50, to: btcQuote.depositAddress, destinationId: "near:btc", recipient: btcOut.asked.recipient, refundTo: btcOut.asked.refundTo };

await test("a cash out is held to the proof's own call", () => {
  assert.equal(x.crossChainProblem(btcQuote, bound, NOW), null);
  const wrong: [string, Partial<typeof bound>][] = [
    ["another address", { to: ME }],
    ["another amount", { gross: 100_000_001n + 200n }],
    ["a moved fee", { feeBps: 40 }],
    ["another chain", { chainId: 8453 }],
    ["another asset", { asset: USDC_BASE }],
    ["another destination", { destinationId: "near:zec" }],
    ["Relay's destination", { destinationId: "base-usdc" }],
    ["another recipient", { recipient: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" }], // ggignore
    ["the same recipient in capitals", { recipient: String(btcOut.asked.recipient).toUpperCase() }],
    ["another refund wallet", { refundTo: ME.replace(/1/g, "3") }],
  ];
  for (const [name, patch] of wrong) assert.ok(x.crossChainProblem(btcQuote, { ...bound, ...patch }, NOW), name);
});

await test("a quote too close to its deadline is asked for again", () => {
  const end = Date.parse(btcOut.asked.deadline);
  assert.equal(x.crossChainProblem(btcQuote, bound, end - near.NEAR_CASH_OUT_MARGIN_MS - 2_000), null);
  assert.ok(x.crossChainProblem(btcQuote, bound, end - near.NEAR_CASH_OUT_MARGIN_MS + 2_000));
});

await test("the two routes never stand in for each other", () => {
  assert.equal(x.crossChainDestination("near:btc"), null, "Relay's route doesn't know it");
  assert.equal(x.nearCrossChainDestination("base-usdc"), null);
  assert.equal(x.nearCrossChainDestination("near:solana-usdc"), null, "Relay lands USDC on Solana already");
  const relayLabelled = { ...btcQuote, via: undefined };
  assert.ok(x.crossChainProblem(relayLabelled, bound, NOW), "a NEAR destination on a Relay quote");
});

await test("destinations: after Relay's, only from chains 1Click reaches, and only when on", () => {
  const on = x.crossChainDestinations(4663, USDG, true);
  const ids = on.filter((d) => d.via === "near").map((d) => d.id);
  assert.deepEqual(ids, ["near:zec", "near:btc", "near:sol", "near:near", "near:near-usdc", "near:tron-usdt", "near:ltc", "near:doge"]);
  assert.equal(on.findIndex((d) => d.via === "near"), on.length - ids.length);
  assert.ok(x.crossChainDestinations(4663, USDG, false).every((d) => !d.via));
  assert.ok(x.crossChainDestinations(99901, "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65", true).every((d) => !d.via), "Elysium stays on Relay");
  assert.equal(new Set(on.map((d) => d.id)).size, on.length);
});

// ------------------------------------------------------------- status

await test("status: 1Click's words map to a stage, and no wallet is passed on", () => {
  const s = fixture("near-1click-status") as any;
  const answer = s.answer ?? s;
  const dep = answer.quoteResponse.quote.depositAddress as string;
  assert.deepEqual(near.readNearStatus(answer, dep), { stage: "waiting", outTx: null, short: null });
  assert.equal(near.readNearStatus(answer, T1), null, "another deposit's answer");
  const with_ = (st: string, d: any = {}) => near.readNearStatus({ ...answer, status: st, swapDetails: { ...answer.swapDetails, ...d } }, dep);
  assert.equal(with_("KNOWN_DEPOSIT_TX")?.stage, "moving");
  assert.equal(with_("PROCESSING")?.stage, "moving");
  assert.deepEqual(with_("SUCCESS", { destinationChainTxHashes: [{ hash: "0x" + "ab".repeat(32) }] }), { stage: "done", outTx: "0x" + "ab".repeat(32), short: null });
  assert.equal(with_("SUCCESS", { destinationChainTxHashes: [{ hash: "javascript:alert(1)" }] })?.outTx, null);
  assert.equal(with_("REFUNDED")?.stage, "refunded");
  assert.equal(with_("FAILED")?.stage, "failed");
  assert.equal(with_("INCOMPLETE_DEPOSIT", { depositedAmountFormatted: "0.1" })?.short, "0.1");
  assert.equal(with_("SOMETHING_NEW"), null);
});

// ------------------------------------------------------------- the routes

/** 1Click as it answered on 2026-12-23: the request repeated, and its half of a fee taken off the row. */
const live = (deposit: string, quote: (b: any) => any, tamper: (a: any) => void = () => {}) => (_url: string, b: any) => {
  const a = {
    quote: { ...quote(b), depositAddress: deposit, deadline: b.deadline },
    quoteRequest: { ...b, confidentiality: "public", insured: false, appFees: (b.appFees ?? []).map((f: any) => ({ ...f, fee: f.fee / 2 })) },
    signature: zecIn.answer.signature,
    timestamp: new Date().toISOString(),
    correlationId: zecIn.answer.correlationId,
  };
  tamper(a);
  return Response.json(a);
};
const inQuote = (b: any) => ({ ...zecIn.answer.quote, amountIn: b.amount, minAmountIn: b.amount });
const outQuote = (b: any) => ({ ...btcOut.answer.quote, amountIn: b.amount, minAmountIn: b.amount });
const zecDeposit = zecIn.answer.quote.depositAddress as string;
const evmDeposit = btcOut.answer.quote.depositAddress as string;
const addBody = { network: "robinhood-mainnet", coin: "zec", amount: "0.14", recipient: ME, refundTo: T1 };
const outBody = { network: "robinhood-mainnet", asset: USDG, amount: "99500000", destination: "near:btc", recipient: BC1, refundTo: REFUND };

await test("bring money over: the wallet and refund address asked for, the key kept server side", async () => {
  oneClick = live(zecDeposit, inQuote);
  const r = await post(add, addBody);
  assert.equal(r.status, 200, r.message);
  const sent = seen.at(-1)!;
  assert.equal(sent.url, "https://1click.chaindefuser.com/v0/quote");
  assert.equal(sent.key, KEY);
  assert.equal(sent.body.recipient, ME);
  assert.equal(sent.body.refundTo, T1);
  assert.equal(sent.body.amount, "14000000");
  assert.equal(sent.body.destinationAsset, usdg.assetId);
  assert.equal("appFees" in sent.body, false, "no fee until it is set up");
  assert.equal(r.text.includes(KEY), false);
  assert.equal(near.nearInProblem(r.data, { coin: "zec", amount: 14_000_000n, chainId: 4663, recipient: ME, refundTo: T1 }), null);
  assert.ok(near.nearInProblem(r.data, { coin: "zec", amount: 14_000_001n, chainId: 4663, recipient: ME, refundTo: T1 }));
  assert.ok(near.nearInProblem(r.data, { coin: "zec", amount: 14_000_000n, chainId: 4663, recipient: REFUND, refundTo: T1 }));
  assert.ok(near.nearInProblem(r.data, { coin: "btc", amount: 14_000_000n, chainId: 4663, recipient: ME, refundTo: T1 }));
  assert.ok(near.nearInProblem(r.data, { coin: "zec", amount: 14_000_000n, chainId: 4663, recipient: ME, refundTo: T1 }, r.data.sendBy + 1));
});

await test("bring money over: Gloam's fee goes on when it is set up, and is said", async () => {
  env.BRIDGE_FEE_BPS = "25";
  env.NEAR_INTENTS_FEE_RECIPIENT = "gloam.near";
  const r = await post(add, addBody);
  assert.deepEqual(seen.at(-1)!.body.appFees, [{ recipient: "gloam.near", fee: 50 }]);
  assert.deepEqual(r.data.appFee, { bps: 25, usd: 0.25 });
  oneClick = live(evmDeposit, outQuote);
  await post(out, outBody);
  assert.equal("appFees" in seen.at(-1)!.body, false, "a cash out adds none: the vault took its fee");
  delete env.BRIDGE_FEE_BPS;
  delete env.NEAR_INTENTS_FEE_RECIPIENT;
});

await test("bring money over: a bad request never reaches 1Click", async () => {
  oneClick = live(zecDeposit, inQuote);
  const n = seen.length;
  const bad: [string, any, number][] = [
    ["not JSON", "nope", 400],
    ["an array", [], 400],
    ["a testnet", { ...addBody, network: "robinhood" }, 400],
    ["Elysium", { ...addBody, network: "elysium-mainnet" }, 400],
    ["Tempo", { ...addBody, network: "tempo-mainnet" }, 400],
    ["an unknown coin", { ...addBody, coin: "xrp" }, 400],
    ["no amount", { ...addBody, amount: "0" }, 400],
    ["an exponent", { ...addBody, amount: "1e3" }, 400],
    ["a number", { ...addBody, amount: 0.14 }, 400],
    ["too many decimals", { ...addBody, amount: "0.140000001" }, 400],
    ["the vault as the wallet", { ...addBody, recipient: "0xc62c2485f9cd4485f506be5f8a897645e7cf387e" }, 400],
    ["the original vault", { ...addBody, recipient: "0x39e28cde55cab798874746ac52cb4b5cc99a0194" }, 400],
    ["no refund address", { ...addBody, refundTo: "" }, 400],
    ["a refund address on another chain", { ...addBody, refundTo: BC1 }, 400],
  ];
  for (const [name, body, want] of bad) assert.equal((await post(add, body)).status, want, name);
  assert.equal(seen.length, n);
});

await test("sanctioned addresses stop a transfer before 1Click is asked", async () => {
  const coins = (JSON.parse(readFileSync(`${APP}/src/lib/ofacCoins.json`, "utf8")) as { addresses: string[] }).addresses;
  const evm = (JSON.parse(readFileSync(`${APP}/src/lib/screeningList.json`, "utf8")) as { addresses: string[] }).addresses[0]!;
  const sol = (JSON.parse(readFileSync(`${APP}/src/lib/solanaRings/ofacSolana.json`, "utf8")) as { addresses: string[] }).addresses[0]!;
  const pick = (kind: any) => coins.find((a) => near.nearAddressProblem(kind, a) === null)!;
  const n = seen.length;
  assert.equal((await post(add, { ...addBody, refundTo: pick("zec") })).status, 403);
  assert.equal((await post(add, { ...addBody, recipient: evm })).status, 403);
  for (const [dest, to] of [["near:btc", pick("bvm")], ["near:zec", pick("zec")], ["near:ltc", pick("ltc")], ["near:tron-usdt", pick("tvm")], ["near:sol", sol], ["near:near", evm.toLowerCase()]]) {
    assert.equal((await post(out, { ...outBody, destination: dest, recipient: to })).status, 403, `${dest} ${to}`);
  }
  assert.equal((await post(out, { ...outBody, refundTo: evm })).status, 403);
  assert.equal(seen.length, n);
});

await test("a changed answer is refused by the route, not shown", async () => {
  for (const tamper of [
    (a: any) => (a.quoteRequest.recipient = REFUND),
    (a: any) => (a.quoteRequest.refundTo = "t3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd"),
    (a: any) => (a.quote.depositMemo = "1"),
    (a: any) => (a.quoteRequest.appFees = [{ recipient: "other.near", fee: 100 }]),
  ]) {
    oneClick = live(zecDeposit, inQuote, tamper);
    const r = await post(add, addBody);
    assert.equal(r.status, 502);
    assert.equal(r.data, undefined);
  }
});

await test("cash out: the deposit address is what the vault pays, bound to the request", async () => {
  oneClick = live(evmDeposit, outQuote);
  const r = await post(out, outBody);
  assert.equal(r.status, 200, r.message);
  assert.equal(r.text.includes(KEY), false);
  const q = r.data;
  assert.equal(q.via, "near");
  assert.equal(x.crossChainProblem(q, { ...bound, to: q.depositAddress, recipient: BC1, refundTo: REFUND }), null);
  assert.ok(x.requoteStillFine(q, q));
});

await test("cash out: Gloam's own contracts are never the deposit address", async () => {
  for (const a of ["0xc62c2485f9cd4485f506be5f8a897645e7cf387e", USDG]) {
    oneClick = live(a, outQuote);
    assert.equal((await post(out, outBody)).status, 502, a);
  }
  oneClick = live(evmDeposit, outQuote);
});

await test("cash out: a bad request never reaches 1Click", async () => {
  const n = seen.length;
  const bad: [string, any][] = [
    ["a testnet", { ...outBody, network: "robinhood" }],
    ["Elysium", { ...outBody, network: "elysium-mainnet", asset: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" }],
    ["an asset 1Click doesn't take", { ...outBody, asset: ME }],
    ["Relay's destination", { ...outBody, destination: "base-usdc", recipient: ME }],
    ["a coin id with no prefix", { ...outBody, destination: "btc" }],
    ["an address on another chain", { ...outBody, recipient: T1 }],
    ["no refund wallet", { ...outBody, refundTo: "" }],
    ["the vault as the refund wallet", { ...outBody, refundTo: "0xc62c2485f9cd4485f506be5f8a897645e7cf387e" }],
    ["under a dollar", { ...outBody, amount: "999999" }],
    ["over the limit", { ...outBody, amount: "25000000001" }],
    ["a decimal amount", { ...outBody, amount: "99.5" }],
  ];
  for (const [name, body] of bad) assert.equal((await post(out, body)).status, 400, name);
  assert.equal(seen.length, n);
});

await test("cash out to Solana: a token account is refused, and Solana not answering stops it", async () => {
  const n = seen.length;
  const body = { ...outBody, destination: "near:sol", recipient: SOL };
  solana = "token";
  assert.equal((await post(out, body)).status, 400);
  solana = "down";
  assert.equal((await post(out, body)).status, 502);
  solana = "wallet";
  assert.equal(seen.length, n);
});

await test("1Click refusing, breaking or being slow is said plainly, with no address in the log", async () => {
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void logged.push(JSON.stringify(a));
  try {
    oneClick = () => Response.json({ message: `Amount is too low for bridge, try at least 100000 for ${T1} and someone.near` }, { status: 400 });
    const low = await post(add, addBody);
    assert.equal(low.status, 400);
    assert.match(low.message, /at least 0\.001 ZEC/);
    oneClick = () => new Response("<html>", { status: 503 });
    assert.equal((await post(add, addBody)).status, 502);
    oneClick = () => {
      throw new Error("offline");
    };
    assert.equal((await post(add, addBody)).message, "Couldn't reach the bridge. Try again.");
  } finally {
    console.warn = warn;
  }
  assert.ok(logged.length > 0 && !logged.join().includes(T1) && !logged.join().includes("someone.near"));
});

await test("the dollar bounds hold on what is sent", async () => {
  oneClick = live(zecDeposit, (b) => ({ ...inQuote(b), amountInUsd: "26000", amountOutUsd: "25900", amountOut: "25900000000", minAmountOut: "25641000000" }));
  const r = await post(add, addBody);
  assert.equal(r.status, 400);
  assert.match(r.message, /at most \$25,000/);
});

await test("too many quotes from one address are held back", async () => {
  oneClick = live(zecDeposit, inQuote);
  const codes: number[] = [];
  for (let i = 0; i < 13; i++) codes.push((await post(add, addBody, "192.0.2.77")).status);
  assert.equal(codes.slice(0, 12).every((c) => c === 200), true);
  assert.equal(codes[12], 429);
});

await test("the status route says a stage and nothing about who", async () => {
  const s = fixture("near-1click-status") as any;
  const answer = s.answer ?? s;
  const dep = answer.quoteResponse.quote.depositAddress as string;
  oneClick = () => Response.json(answer);
  const r = await status(dep);
  assert.deepEqual(r.data, { stage: "waiting", outTx: null, short: null });
  assert.equal(r.text.includes(ME) || r.text.includes(T1), false);
  oneClick = () => Response.json({ message: "not found" }, { status: 404 });
  assert.equal((await status(dep)).status, 404);
  const n = seen.length;
  for (const v of ["", "nope", "../v0/tokens", "0x" + "0".repeat(40)]) assert.equal((await status(v)).status, 400, v);
  assert.equal(seen.length, n);
});

// ------------------------------------------------------------- the browser's own copy

await test("a transfer is picked up again after the sheet closes, never a broken or old one", async () => {
  oneClick = live(zecDeposit, inQuote);
  const q = (await post(add, addBody)).data;
  const kept = new Map<string, string>();
  const kv = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const key = near.nearTransferKey(4663, ME);
  assert.notEqual(key, near.nearTransferKey(8453, ME));
  near.saveNearTransfer(kv, key, q);
  assert.deepEqual(near.loadNearTransfer(kv, key), q);
  assert.equal(near.loadNearTransfer(kv, key, q.at + near.NEAR_TRANSFER_KEPT_MS + 1), null);
  for (const patch of [{ coin: "xrp" }, { depositAddress: ME }, { amountIn: "x" }, { sendBy: null }]) {
    kept.set(key, JSON.stringify({ ...q, ...patch }));
    assert.equal(near.loadNearTransfer(kv, key), null, JSON.stringify(patch));
  }
  kept.set(key, "{");
  assert.equal(near.loadNearTransfer(kv, key), null);
  near.saveNearTransfer(kv, key, null);
  assert.equal(kept.size, 0);
  assert.equal(near.loadNearTransfer(null, key), null);
});

await test("amounts: cut down, never up, and typed ones never rounded", () => {
  assert.equal(near.nearAmount("209206", coin("btc")), "0.002092");
  assert.equal(near.nearAmount("98829281", usdg), "98.82");
  assert.equal(near.nearUnits("0.14", 8), 14_000_000n);
  for (const v of ["0", "", ".", "-1", "1,5", "0.123456789", "1e9"]) assert.equal(near.nearUnits(v, 8), null, v);
  assert.equal(near.nearPaymentText(coin("zec"), zecDeposit, "14000000"), `zcash:${zecDeposit}?amount=0.14`);
  assert.equal(near.nearPaymentText(coin("sol"), SOL, "1"), SOL);
});

await test("the copy says two steps and what is public, with no em dashes or big claims", () => {
  const files = [
    "../src/lib/nearIntents.ts",
    "../src/lib/nearIntentsServer.ts",
    "../src/components/app/NearBridgeIn.tsx",
    "../src/components/app/NearRoute.tsx",
    "../src/app/api/near-intents/add/route.ts",
    "../src/app/api/near-intents/cash-out/route.ts",
    "../src/app/api/near-intents/status/route.ts",
  ].map((f) => readFileSync(new URL(f, import.meta.url), "utf8"));
  assert.equal(files.some((f) => f.includes("\u2014")), false);
  assert.match(files[2]!, /Two steps: it lands as/);
  assert.match(near.NEAR_PUBLIC_NOTE, /Anyone with the deposit address can look up the amount, your wallet and your refund address/);
  assert.match(near.NEAR_CASH_OUT_PUBLIC_NOTE, /anyone can look up where it went/);
  // The usual promises about the wallet and the deposit are too strong here: the refund wallet can be looked up.
  const pay = readFileSync(`${APP}/src/components/app/MoveView.tsx`, "utf8");
  assert.match(near.NEAR_HIDE_WALLET_LINE, /still shows it as the refund wallet/);
  assert.match(near.NEAR_CASH_OUT_LINE, /someone could link the two/);
  assert.ok(pay.includes('line: xDestination?.via === "near" ? NEAR_HIDE_WALLET_LINE : undefined'));
  assert.ok(pay.includes('!privateOn && xDestination?.via !== "near" && ('));
  assert.ok(pay.includes("{NEAR_CASH_OUT_LINE}"));
  for (const f of files.slice(2)) assert.equal(/anonymous|untraceable|trustless/i.test(f), false);
});

// ------------------------------------------------------------- live (opt-in)

if (process.env.NEAR_INTENTS_LIVE === "1") {
  const dry = async (origin: any, destination: any, usd: number, refundTo: string, recipient: string, prices: Map<string, number>) => {
    const units = BigInt(Math.round((usd / prices.get(origin.assetId)!) * 1e6)) * 10n ** BigInt(Math.max(origin.decimals - 6, 0));
    const body = { ...near.nearQuoteBody({ origin, destination, amount: units, recipient, refundTo, deadline: Date.now() + 7_200_000, fee: null }), dry: true };
    const res = await realFetch(`${near.NEAR_ONECLICK_API}/v0/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const j = (await res.json()) as any;
    return res.ok ? Number(j.quote.amountOutUsd) / Number(j.quote.amountInUsd) : String(j.message);
  };
  await test("live: 1Click still lists every asset, and quotes each one both ways", async () => {
    const tokens = (await (await realFetch(`${near.NEAR_ONECLICK_API}/v0/tokens`)).json()) as { assetId: string; decimals: number; price: number }[];
    const prices = new Map(tokens.map((t) => [t.assetId, Number(t.price)]));
    for (const a of [...near.NEAR_COINS, ...near.NEAR_VAULT_ASSETS]) assert.equal(tokens.find((t) => t.assetId === a.assetId)?.decimals, a.decimals, a.assetId);
    const wallet: Record<string, string> = { zec: T1, bvm: BC1, svm: SOL, near: "ab".repeat(32), tvm: check58(0x41), ltc: segwit("ltc", 0, 20), doge: check58(0x1e) };
    const rows = await Promise.all(
      near.NEAR_COINS.map(async (c) => ({ coin: c.id, in: await dry(c, usdg, 150, wallet[c.kind]!, ME, prices), out: await dry(usdg, c, 150, REFUND, wallet[c.kind]!, prices) }))
    );
    console.table(rows);
    for (const r of rows) for (const v of [r.in, r.out]) assert.ok(typeof v === "number" && v > 0.9 && v < 1.05, `${r.coin}: ${v}`);
  });
}

console.log(`\n${passed} passed`);
