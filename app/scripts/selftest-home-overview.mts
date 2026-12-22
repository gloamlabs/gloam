/**
 * Self-test: Home as an overview (13 Dec 2026). One private balance across
 * every network of the group, whatever network the wallet is on; the detail in
 * the breakdown; never a stale or missing figure passed off as current, and
 * never a zero nobody confirmed (lib/homeOverview).
 *
 * Also reads the source for what the page must never do again: filter Home by
 * the wallet's network, price the network shown differently from the rest, or
 * switch the wallet's network from the breakdown.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-home-overview.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  agoText,
  complete,
  confirmedZero,
  coverageLine,
  coverageOf,
  filterRows,
  orderRows,
  primaryAction,
  rowState,
  stateText,
  type OverviewRow,
} from "../src/lib/homeOverview";
import type { NetworkLine } from "../src/lib/unifiedBalance";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const line = (usd: number): NetworkLine =>
  ({
    key: "base",
    name: "x",
    chainId: 1,
    family: "base",
    assets: [{ asset: "0x1", symbol: "USDC", decimals: 6, logoId: "usdc", amount: 1n, inOldVault: 0n, usd, pending: false, text: "" }],
    usd,
    unpriced: [],
    pending: false,
  }) as NetworkLine;
const row = (key: string, state: OverviewRow["state"], usd: number | null, checkedAt: number | null = null): OverviewRow => ({
  key,
  name: key,
  state,
  checkedAt,
  line: usd == null ? null : line(usd),
});
const none = new Set<string>();

test("rowState: a running check wins, then the wallet's own sync, then a failure, then the record", () => {
  assert.equal(rowState({ key: "a", shown: false, syncing: false, active: "a", failed: new Set(["a"]), check: "fresh" }), "checking");
  assert.equal(rowState({ key: "a", shown: true, syncing: true, active: null, failed: none, check: "fresh" }), "syncing");
  assert.equal(rowState({ key: "a", shown: false, syncing: true, active: null, failed: none, check: "stale" }), "stale", "another network's sync is not this one's");
  assert.equal(rowState({ key: "a", shown: false, syncing: false, active: null, failed: new Set(["a"]), check: "fresh" }), "unavailable");
  assert.equal(rowState({ key: "a", shown: false, syncing: false, active: null, failed: none, check: "unchecked" }), "unchecked");
  assert.equal(rowState({ key: "a", shown: false, syncing: false, active: null, failed: none, check: undefined }), null, "record not read: nothing said");
});

test("orderRows: funded first, largest first; then the ones that need a look; confirmed zeros last", () => {
  const out = orderRows([
    row("zero", "fresh", null),
    row("small", "fresh", 10),
    row("stale", "stale", null),
    row("big", "unchecked", 500),
    row("down", "unavailable", null),
    row("never", "unchecked", null),
  ]).map((r) => r.key);
  assert.deepEqual(out, ["big", "small", "down", "never", "stale", "zero"]);
});

test("coverageLine: says what the total leaves out, never claims it is complete when it isn't", () => {
  const all = [row("a", "fresh", 1), row("b", "fresh", null)];
  assert.equal(coverageLine(coverageOf(all), []), "");
  assert.ok(complete(coverageOf(all), []));
  assert.equal(coverageLine(coverageOf([...all, row("c", "unavailable", null)]), []), "1 network unavailable");
  assert.equal(coverageLine(coverageOf([...all, row("c", "unchecked", null), row("d", "unchecked", null)]), []), "2 networks not checked yet");
  assert.equal(
    coverageLine(coverageOf([row("c", "unavailable", null), row("d", "unchecked", null)]), []),
    "Partial: 1 network unavailable, 1 not checked"
  );
  // being read or refreshed is not news: the figure updates in place, the breakdown names the row
  assert.equal(coverageLine(coverageOf([...all, row("c", "stale", null)]), []), "");
  assert.equal(coverageLine(coverageOf([...all, row("c", "syncing", null), row("d", "checking", null)]), []), "");
  assert.equal(coverageLine(coverageOf([...all, row("c", null, null)]), []), "", "unknown: nothing said");
  assert.ok(!complete(coverageOf([...all, row("c", "stale", null)]), []), "quiet is not complete");
  assert.equal(coverageLine(coverageOf([...all, row("c", "stale", null)]), ["500.00 EURC"]), "Leaves out 500.00 EURC, no dollar price");
  assert.equal(coverageLine(coverageOf(all), ["500.00 EURC"]), "Leaves out 500.00 EURC, no dollar price");
  assert.equal(coverageLine(coverageOf(all), ["500.00 EURC", "1.00 X"]), "Leaves out 2 assets with no dollar price");
  assert.ok(!complete(coverageOf([...all, row("c", "unavailable", null)]), []));
  assert.ok(!complete(coverageOf(all), ["500.00 EURC"]));
});

test("primaryAction and confirmedZero: Pay leads once money is known; a zero is confirmed only when every network is current", () => {
  assert.equal(primaryAction([row("a", "unchecked", 5)]), "pay");
  assert.equal(primaryAction([row("a", "fresh", null), row("b", "fresh", null)]), "add");
  assert.ok(confirmedZero([row("a", "fresh", null), row("b", "fresh", null)]));
  assert.ok(!confirmedZero([row("a", "fresh", null), row("b", "unavailable", null)]), "a failed check is not a zero");
  assert.ok(!confirmedZero([row("a", "fresh", null), row("b", "unchecked", null)]), "a network never checked is not a zero");
  assert.ok(!confirmedZero([]));
});

test("stateText: a failed check keeps the last known amount and says so", () => {
  const now = 10_000_000;
  assert.equal(stateText(row("a", "unavailable", 5), now), "Couldn't check. Last known amount");
  assert.equal(stateText(row("a", "unavailable", null), now), "Couldn't check");
  assert.equal(stateText(row("a", "fresh", null), now), "Nothing here");
  assert.equal(stateText(row("a", "fresh", 5), now), "Up to date");
  assert.equal(stateText(row("a", "stale", 5, now - 3 * 3600_000), now), "Checked 3 h ago, updating");
  assert.equal(agoText(now - 30_000, now), "just now");
  assert.equal(agoText(now - 12 * 60_000, now), "12 min ago");
  assert.equal(agoText(now - 3 * 86_400_000, now), "3 days ago");
});

test("filterRows: one network or all; an unknown key shows all rather than nothing", () => {
  const rows = [row("a", "fresh", 1), row("b", "fresh", 2)];
  assert.deepEqual(filterRows(rows, "b").map((r) => r.key), ["b"]);
  assert.deepEqual(filterRows(rows, null).map((r) => r.key), ["a", "b"]);
  assert.deepEqual(filterRows(rows, "gone").map((r) => r.key), ["a", "b"]);
});

const home = src("../src/components/app/PortfolioView.tsx");
const breakdown = src("../src/components/app/HomeBreakdown.tsx");
const shell = src("../src/components/app/AppShell.tsx");

test("Home adds up every network whatever network the wallet is on", () => {
  assert.match(home, /useUnifiedBalance\(address, isConnected\)/, "not tied to the wallet's chain");
  const priceOf = home.slice(home.indexOf("const priceOf = useCallback("), home.indexOf("const totals = useMemo("));
  assert.match(priceOf, /feedUnitUsd\(net, asset, feeds\)/);
  assert.ok(!/network\.key|unitUsd\(/.test(priceOf), "the network shown is priced like every other");
  assert.ok(!/NetworkSplit|UncheckedNetworks|UnifiedBalanceLines/.test(home), "no chain-pill strip");
  assert.ok(!/100% private|% private/.test(home), "no private-share footer");
});

test("the breakdown never changes the wallet's network or what Pay spends", () => {
  assert.ok(!/setNetworkKey|switchChain|useNetwork\(/.test(breakdown), "the breakdown reads, it never switches");
  assert.ok(!/setNetworkKey|switchChain/.test(home), "Home itself never switches either");
});

test("Home's account control holds the network; other pages keep their switch", () => {
  assert.match(shell, /pathname === "\/app" && !offEvm && account\.isConnected/);
  assert.match(shell, /\{!accountHoldsNetwork && <NetworkSelector \/>\}/);
  assert.match(shell, /<WalletMenu withNetwork=\{accountHoldsNetwork\} \/>/);
});

console.log(`\n${passed} passed`);
