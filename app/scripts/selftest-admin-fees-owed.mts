/**
 * Self-test: /admin's Overview, its fees waiting to collect and its Recent
 * activity pages.
 *
 * Fees waiting (lib/feesOwed, components/admin/FeesWaiting), against a stubbed
 * chain (no network):
 *  - feeVaults: every mainnet network's post-quantum vault (the SDK's PQ_VAULTS)
 *    and its old vault, each once, new first, whether or not this build has moved
 *    to the new vaults (run with NEXT_PUBLIC_PQ_VAULTS on and off); no testnet
 *  - readFeesOwed: each asset read with its own decimals (6 on Base, 18 for USDT
 *    and USDC on BNB Chain, 18 for the native coins) and priced as the admin
 *    prices (stablecoins $1, ETH, BNB and HYPE at today's price, EURC never);
 *    the old and the new vault of a network both counted; 0 left out; a vault
 *    whose read fails, answers nothing, or hangs is unavailable, never 0, and out
 *    of the total; one asset whose read fails is unavailable on its own
 *  - owedRows: the table says Unavailable where a read failed, one row for a
 *    network with nothing waiting, and the total last
 *
 * Recent activity (lib/adminFeed, api/admin/activity, components/admin):
 *  - feed order: newest first, ties kept apart by network, transaction and log
 *    index, so two rows of one transaction are two rows
 *  - feedPage: 25 a page after a cursor, every row once across the pages, none
 *    skipped when newer rows land at the top between two pages; the cursor reads
 *    back, and one this page did not make is refused
 *  - a private payment or swap carries no asset or amount (lib/onchainMetrics
 *    rows) and shows Hidden twice in the table, on the first page and later ones
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-admin-fees-owed.mts
 *   (and with NEXT_PUBLIC_PQ_VAULTS=1)
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// BNB Chain on, as production runs it (off unless set; the values CI uses elsewhere).
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_POOL ??= "0x89d3042390204f57b8b4F8949D3c2203E4002164";
process.env.NEXT_PUBLIC_BNB_DEPLOY_BLOCK ??= "134431196";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE ??= "19 November 2026";
const PQ_ON = /^(1|true|on|yes)$/i.test(process.env.NEXT_PUBLIC_PQ_VAULTS ?? "");

const { getNetwork } = await import("../src/lib/networks");
const { PQ_VAULTS } = await import("@gloamtrade/sdk");
const { shieldTokensFor } = await import("../src/lib/tokens");
const { feeVaults, owedAssets, readFeesOwed } = await import("../src/lib/feesOwed");
type FeeVault = import("../src/lib/feesOwed").FeeVault;
type OwedRead = import("../src/lib/feesOwed").OwedRead;
type FeesOwed = import("../src/lib/feesOwed").FeesOwed;
const { owedRows } = await import("../src/components/admin/FeesWaiting");
const { figures } = await import("../src/lib/onchainMetrics");
type Prices = import("../src/lib/onchainMetrics").Prices;
type ChainEvent = import("../src/lib/onchainMetrics").ChainEvent;
const { FEED_PAGE, feedCursor, feedId, feedOrder, feedPage, mergeFeed, parseCursor, sortFeed } = await import("../src/lib/adminFeed");
type AdminFeedRow = import("../src/lib/starknetPrivacy/metrics").AdminFeedRow;
const { RecentActivity } = await import("../src/components/admin/AdminCharts");

let checks = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  checks++;
  console.log("ok  ", name);
};

const lc = (a: string) => a.toLowerCase();
const tok = (chain: number, sym: string) => lc(shieldTokensFor(chain).find((t) => t.symbol === sym)!.address);
const E18 = 10n ** 18n;

/* ------------------------------------------------------------------ the vaults */

const OLD = lc("0x39e28cde55cab798874746ac52cb4b5cc99a0194");
const OLD_GUARDED = lc("0x89d3042390204f57b8b4F8949D3c2203E4002164"); // Elysium and BNB Chain
const MAINNETS: [string, number, string][] = [
  ["robinhood-mainnet", 4663, OLD],
  ["tempo-mainnet", 4217, OLD],
  ["base-mainnet", 8453, OLD],
  ["ethereum-mainnet", 1, OLD],
  ["elysium-mainnet", 99901, OLD_GUARDED],
  ["bnb-mainnet", 56, OLD_GUARDED],
];

const vaults = feeVaults();

await check(`feeVaults: every mainnet's post-quantum vault and its old one, each once (post-quantum switch ${PQ_ON ? "on" : "off"})`, () => {
  assert.equal(getNetwork("base-mainnet").legacyVault != null, PQ_ON, "the switch is what this run says");
  for (const [key, chainId, old] of MAINNETS) {
    const mine = vaults.filter((v) => v.network === key);
    const pq = lc(PQ_VAULTS[chainId]!.pool!);
    assert.deepEqual(
      mine.map((v) => [v.kind, v.pool, v.chainId]),
      [
        ["pq", pq, chainId],
        ["old", old, chainId],
      ],
      `${key}: the new vault, then the old one`
    );
  }
  assert.ok(!vaults.some((v) => getNetwork(v.network as never).testnet), "no testnet vault (Base Sepolia has a new vault too)");
  const ids = vaults.map((v) => `${v.chainId}:${v.pool}`);
  assert.equal(new Set(ids).size, ids.length, "each vault once");
});

await check("owedAssets: the native coin where the vault shields it, then every holdable token", () => {
  assert.equal(owedAssets(8453)[0], "native", "ETH on Base");
  assert.ok(owedAssets(56).includes("native") && owedAssets(56).includes(tok(56, "USDT")), "BNB and USDT on BNB Chain");
  assert.ok(!owedAssets(4217).includes("native"), "Tempo shields no native coin");
  assert.ok(owedAssets(4663).length > shieldTokensFor(4663).length, "Robinhood Chain: the tokens a swap lands in too");
});

/* ------------------------------------------------------------------ the read */

const PRICES: Prices = { at: Date.now(), ethUsd: 3_000, hypeUsd: 40, bnbUsd: 600, marks: new Map(), stocks: "live" };
const pool = (key: string, kind: "pq" | "old") => vaults.find((v) => v.network === key && v.kind === kind)!;
type Answer = Record<string, bigint | null> | "throw" | "nothing" | "hang";
const answers = new Map<string, Answer>();
const answer = (v: FeeVault, a: Answer) => answers.set(v.pool + v.chainId, a);
const asked: string[] = [];
const stub: OwedRead = async (n, p, assets) => {
  asked.push(`${n.chainId}:${p}`);
  const a = answers.get(lc(p) + n.chainId) ?? {};
  if (a === "throw") throw new Error("HTTP request failed. URL: https://rpc.example/v2/secret-key");
  if (a === "nothing") return assets.map(() => null);
  if (a === "hang") return new Promise(() => {});
  return assets.map((x) => (x in a ? a[x]! : 0n));
};

const USDC_BASE = tok(8453, "USDC");
const EURC_BASE = tok(8453, "EURC");
const USDT_BNB = tok(56, "USDT");
const USDC_BNB = tok(56, "USDC");
const USDT_ETH = tok(1, "USDT");
const USDC_ELY = tok(99901, "USDC");
answer(pool("base-mainnet", "pq"), { [USDC_BASE]: 2_500_000n, native: E18 / 100n, [EURC_BASE]: 7_000_000n }); // 2.5 USDC, 0.01 ETH, 7 EURC
answer(pool("base-mainnet", "old"), { [USDC_BASE]: 1_234_567n }); // 1.234567 USDC
answer(pool("bnb-mainnet", "pq"), { [USDT_BNB]: 3n * E18 + E18 / 2n, [USDC_BNB]: E18 / 4n }); // 3.5 USDT, 0.25 USDC, 18 decimals each
answer(pool("bnb-mainnet", "old"), { native: E18 / 10n, [USDT_BNB]: 1n }); // 0.1 BNB, and one wei of USDT
answer(pool("ethereum-mainnet", "pq"), "throw");
answer(pool("ethereum-mainnet", "old"), { [USDT_ETH]: 10_000_000n, native: null }); // 10 USDT; the ETH read failed
answer(pool("elysium-mainnet", "pq"), "hang");
answer(pool("elysium-mainnet", "old"), { [USDC_ELY]: 500_000n, native: E18 }); // 0.5 USDC, 1 HYPE
answer(pool("tempo-mainnet", "old"), "nothing");
// Robinhood Chain and Tempo's new vault: nothing waiting

const warn = console.warn;
const warned: string[] = [];
console.warn = (...a: unknown[]) => warned.push(a.map(String).join(" "));
const got = await readFeesOwed(vaults, stub, PRICES, 300);
console.warn = warn;
const vaultOf = (key: string, kind: "pq" | "old") => got.vaults.find((v) => v.network === key && v.kind === kind)!;
const assetOf = (key: string, kind: "pq" | "old", sym: string) => vaultOf(key, kind).assets.find((a) => a.symbol === sym);

await check("readFeesOwed: every vault asked once, nothing else", () => {
  assert.equal(asked.length, vaults.length);
  assert.equal(new Set(asked).size, vaults.length);
});

await check("readFeesOwed: amounts in each asset's own decimals, and dollars from them", () => {
  const base = assetOf("base-mainnet", "old", "USDC")!;
  assert.equal(base.decimals, 6);
  assert.equal(base.amount, "1.234567");
  assert.equal(base.usd, 1.234567);
  const eth = assetOf("base-mainnet", "pq", "ETH")!;
  assert.equal(eth.amount, "0.01");
  assert.equal(eth.usd, 30, "0.01 ETH at $3,000");
  const usdt = assetOf("bnb-mainnet", "pq", "USDT")!;
  assert.equal(usdt.decimals, 18, "USDT on BNB Chain has 18 decimals");
  assert.equal(usdt.amount, "3.5");
  assert.equal(usdt.usd, 3.5, "3.5 USDT is $3.50, not $3.5 trillion");
  const usdc = assetOf("bnb-mainnet", "pq", "USDC")!;
  assert.equal(usdc.decimals, 18, "USDC on BNB Chain has 18 decimals");
  assert.equal(usdc.usd, 0.25);
  const bnb = assetOf("bnb-mainnet", "old", "BNB")!;
  assert.equal(bnb.usd, 60, "0.1 BNB at $600, never at ETH's price");
  assert.equal(assetOf("bnb-mainnet", "old", "USDT")!.amount, "0.000000000000000001", "one wei is still something waiting");
  const hype = assetOf("elysium-mainnet", "old", "HYPE")!;
  assert.equal(hype.usd, 40, "1 HYPE at $40");
  assert.equal(assetOf("elysium-mainnet", "old", "USDC")!.usd, 0.5);
});

await check("readFeesOwed: EURC has no dollar price: named, out of the dollars, its amount kept", () => {
  const eurc = assetOf("base-mainnet", "pq", "EURC")!;
  assert.equal(eurc.amount, "7");
  assert.equal(eurc.usd, null);
  assert.deepEqual(got.unpriced, ["EURC"]);
});

await check("readFeesOwed: a network's old and new vault both counted", () => {
  assert.equal(vaultOf("base-mainnet", "pq").usd, 2.5 + 30);
  assert.equal(vaultOf("base-mainnet", "old").usd, 1.234567);
  assert.equal(vaultOf("bnb-mainnet", "pq").usd, 3.75);
  assert.ok(Math.abs(vaultOf("bnb-mainnet", "old").usd! - (60 + 1e-18)) < 1e-9);
});

await check("readFeesOwed: nothing waiting is no row, and a vault with nothing waiting reads $0", () => {
  const rh = vaultOf("robinhood-mainnet", "pq");
  assert.equal(rh.error, null);
  assert.deepEqual(rh.assets, []);
  assert.equal(rh.usd, 0);
  assert.ok(!vaultOf("base-mainnet", "old").assets.some((a) => a.symbol === "ETH"), "an asset at 0 is left out");
});

await check("readFeesOwed: a vault that fails, answers nothing or hangs is unavailable, never 0, and out of the total", () => {
  for (const [key, kind] of [
    ["ethereum-mainnet", "pq"],
    ["elysium-mainnet", "pq"],
    ["tempo-mainnet", "old"],
  ] as const) {
    const v = vaultOf(key, kind);
    assert.ok(v.error, `${key} ${kind}: unavailable`);
    assert.equal(v.usd, null, `${key} ${kind}: no dollars, not $0`);
    assert.deepEqual(v.assets, []);
  }
  assert.equal(got.unavailableVaults, 3);
  assert.ok(!warned.join("\n").includes("secret-key"), "the RPC URL never reaches a log");
});

await check("readFeesOwed: one asset whose read failed is unavailable on its own, the rest of its vault counted", () => {
  const v = vaultOf("ethereum-mainnet", "old");
  assert.equal(v.error, null);
  const eth = v.assets.find((a) => a.symbol === "ETH")!;
  assert.equal(eth.raw, null);
  assert.equal(eth.amount, null);
  assert.equal(eth.usd, null);
  assert.equal(v.usd, 10, "10 USDT counted");
  assert.equal(got.unavailableAssets, 1);
  assert.ok(!got.unpriced.includes("ETH"), "an unread asset is not called unpriced");
});

await check("readFeesOwed: the total is every priced dollar read, old and new vaults together", () => {
  const want = 2.5 + 30 + 1.234567 + 3.75 + 60 + 1e-18 + 10 + 0.5 + 40;
  assert.ok(Math.abs(got.totalUsd - want) < 1e-9, `${got.totalUsd} vs ${want}`);
});

await check("owedRows: Unavailable where a read failed, one row for nothing waiting, the total last", () => {
  const data: FeesOwed = { ...got, asOf: new Date().toISOString(), source: "fresh", ageSec: 0 };
  const rows = owedRows(data) as string[][];
  const text = rows.map((r) => r.join(" | "));
  const eth = rows.findIndex((r) => r[0] === "Ethereum");
  assert.ok(eth >= 0, "Ethereum named");
  assert.deepEqual(rows[eth], ["Ethereum", "Post-quantum", "", "Unavailable", ""], "its new vault could not be read");
  assert.ok(text.some((t) => t === " | Old | ETH | Unavailable | "), "its old vault's ETH could not be read");
  assert.ok(text.some((t) => t === " | Old | USDT | 10.00 | $10.00"), "its old vault's USDT");
  assert.ok(text.some((t) => t === "Robinhood Chain | Both | Nothing waiting |  | $0.00"), "nothing waiting on Robinhood Chain: one row");
  assert.ok(text.some((t) => t.endsWith("| Old | BNB | 0.10 | $60.00")), "BNB to two places");
  assert.ok(text.some((t) => t.endsWith("| Post-quantum | EURC | 7.00 | Not priced")), "EURC not priced");
  assert.ok(text.some((t) => t.endsWith("| Old | USDT | <0.01 | <$0.01")), "one wei reads as less than a cent, never 0");
  assert.equal(rows.filter((r) => r[0] && r[0] !== "Total").length, 6, "each network named once");
  assert.deepEqual(rows.at(-1), ["Total", "", "", "", "$147.98"]);
});

/* ------------------------------------------------------------------ the feed */

const T = 1_765_000_000;
let seq = 0;
const row = (network: string, ts: number, block: number, kind: AdminFeedRow["kind"], over: Partial<AdminFeedRow> = {}): AdminFeedRow =>
  ({
    network,
    kind,
    tx: `0x${(++seq).toString(16).padStart(64, "0")}`,
    block: String(block),
    ts,
    wallet: null,
    detail: kind === "transfer" ? "Private transfer" : kind === "trade" ? "Private trade" : "1 USDC",
    ...(kind === "deposit" || kind === "cashout" ? { asset: "USDC", usd: 1 } : {}),
    ...over,
  }) as AdminFeedRow;

// 70 rows over four networks, some at the same time and block, two in one transaction
const all: AdminFeedRow[] = [];
for (let k = 0; k < 60; k++) {
  const net = ["base-mainnet", "robinhood-mainnet", "solana", "starknet"][k % 4]!;
  all.push(row(net, T - Math.floor(k / 3) * 60, 1_000 - Math.floor(k / 3), (["deposit", "transfer", "cashout", "trade"] as const)[k % 4]!));
}
const payroll = `0x${"ab".repeat(32)}`;
for (let i = 0; i < 6; i++) all.push(row("base-mainnet", T - 300, 995, "cashout", { tx: payroll, i: 10 + i }));
for (let k = 0; k < 4; k++) all.push(row("ethereum-mainnet", 0, 50 + k, "deposit")); // not dated yet: last
const shuffled = [...all].sort(() => Math.random() - 0.5);

await check("feed order: newest first, every row its own place, two rows of one transaction kept apart", () => {
  const sorted = sortFeed(shuffled);
  for (let k = 1; k < sorted.length; k++) assert.ok(feedOrder(sorted[k - 1]!, sorted[k]!) < 0, `row ${k} after row ${k - 1}`);
  assert.equal(new Set(all.map(feedId)).size, all.length, "no two rows share an id");
  const pay = sorted.filter((r) => r.tx === payroll);
  assert.deepEqual(
    pay.map((r) => r.i),
    [15, 14, 13, 12, 11, 10],
    "a payroll's six cash-outs, later log first"
  );
  assert.ok(sorted.slice(-4).every((r) => r.ts === 0), "rows not dated yet come last");
});

await check("feedPage: 25 a page after a cursor, every row once, none skipped", () => {
  const seen: AdminFeedRow[] = [];
  let after: ReturnType<typeof parseCursor> = null;
  let pages = 0;
  for (;;) {
    const page = feedPage(shuffled, after, FEED_PAGE);
    pages++;
    seen.push(...page.rows);
    assert.ok(page.rows.length <= FEED_PAGE);
    if (!page.more) break;
    after = parseCursor(feedCursor(page.rows.at(-1)!));
    assert.ok(after, "the cursor reads back");
  }
  assert.equal(pages, Math.ceil(all.length / FEED_PAGE));
  assert.deepEqual(seen.map(feedId), sortFeed(all).map(feedId), "the pages together are the whole feed, in order");
});

await check("feedPage: rows that land at the top between two pages move nothing", () => {
  const first = feedPage(shuffled, null).rows;
  const cursor = feedCursor(first.at(-1)!);
  const newer = [row("base-mainnet", T + 60, 1_100, "deposit"), row("solana", T + 120, 9_000_000, "transfer")];
  const second = feedPage([...newer, ...shuffled], parseCursor(cursor)).rows;
  assert.deepEqual(second.map(feedId), sortFeed(all).slice(FEED_PAGE, 2 * FEED_PAGE).map(feedId));
  // what the Overview keeps: the new top, what it showed, and the page after, each row once
  const shown = mergeFeed(sortFeed([...newer, ...all]).slice(0, FEED_PAGE), first, second);
  assert.equal(shown.length, 2 + 2 * FEED_PAGE, "nothing skipped and nothing twice");
  assert.deepEqual(shown.slice(2).map(feedId), sortFeed(all).slice(0, 2 * FEED_PAGE).map(feedId));
});

await check("parseCursor: one feedCursor made reads back; anything else is refused", () => {
  const r = all.find((x) => x.tx === payroll)!;
  const c = parseCursor(feedCursor(r))!;
  assert.equal(feedOrder(c, r), 0, "the same place");
  for (const bad of ["", "x", "1~2~3", `${T}~1~base-mainnet~0xab~0~withdraw`, `${T}~1~Base Mainnet~0xab~0~deposit`, `${T}~1~base-mainnet~../etc~0~deposit`, "9".repeat(400)]) {
    assert.equal(parseCursor(bad), null, `refused: ${bad.slice(0, 40)}`);
  }
  assert.deepEqual(feedPage(all, parseCursor(feedCursor({ ...r, ts: 1 })), FEED_PAGE).rows.length > 0, true, "a place older than most rows still pages");
  assert.deepEqual(feedPage(all, parseCursor(`0~0~zzz~zz~-1~trade`), FEED_PAGE), { rows: [], more: false }, "after the last row: nothing");
});

await check("private rows: no asset or amount from the chain read, Hidden twice in the table on any page", () => {
  const rh = getNetwork("robinhood-mainnet");
  const USDG = tok(4663, "USDG");
  const ev = (e: Partial<ChainEvent> & Pick<ChainEvent, "k">): ChainEvent => ({ b: 500 + seq, i: seq++ % 7, ts: T, tx: `0x${seq.toString(16)}`, ...e });
  const events = [ev({ k: "deposit", a: USDG, v: "5000000", w: "0x00000000000000000000000000000000000000a1" }), ev({ k: "transfer" }), ev({ k: "trade", a: USDG, v: "1000000", f: "5000" })];
  const state = { v: 1 as const, pool: "0x", scannedTo: 0, memoScannedTo: 0, memos: 0, startTs: 0, events, fee: 1 as const, sw: 1 as const };
  const m = figures(rh, state, null, PRICES, [], { blocksRead: 0n, latest: null, readMs: 0, error: null }, { settings: null, days: [] });
  const dep = m.recent.find((r) => r.kind === "deposit")!;
  assert.equal(dep.asset, "USDG");
  assert.equal(dep.usd, 5);
  assert.equal(typeof dep.i, "number", "a row keeps its log index");
  for (const r of m.recent.filter((x) => x.kind === "transfer" || x.kind === "trade")) {
    assert.equal(r.asset, undefined, `${r.kind}: no asset`);
    assert.equal(r.usd, undefined, `${r.kind}: no amount`);
  }
  const html = renderToStaticMarkup(createElement(RecentActivity, { rows: m.recent, name: (n: { label: string }) => n.label, limit: 50 } as never));
  assert.equal((html.match(/>Hidden</g) ?? []).length, 4, "a payment and a swap: asset and USD hidden on each");
  assert.ok(html.includes(">USDG<") && html.includes("$5.00"), "a deposit shows its asset and dollars");
  // later pages render the same way
  const later = feedPage(all, parseCursor(feedCursor(sortFeed(all)[FEED_PAGE - 1]!))).rows;
  const html2 = renderToStaticMarkup(createElement(RecentActivity, { rows: later, name: (n: { label: string }) => n.label, limit: later.length } as never));
  const priv = later.filter((r) => r.kind === "transfer" || r.kind === "trade").length;
  assert.ok(priv > 0);
  assert.equal((html2.match(/>Hidden</g) ?? []).length, 2 * priv, "every private row on a later page hidden too");
  assert.equal((html2.match(/<tr /g) ?? []).length, later.length, "every row of the page shown, not 8");
});

console.log(`\nselftest-admin-fees-owed: ${checks} checks passed (post-quantum switch ${PQ_ON ? "on" : "off"})`);
