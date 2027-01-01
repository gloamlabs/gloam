/**
 * Self-test: Home's private balance across networks (lib/unifiedBalance,
 * lib/balanceChecks, lib/balanceCheckRun). Covers:
 *
 *  - which networks add up: the shown mainnets only; a testnet never joins a mainnet
 *    total (and testnets add up with testnets, only while they are shown); a network
 *    switched off by its flag (BNB Chain unless NEXT_PUBLIC_BNB_ENABLED, Elysium when
 *    NEXT_PUBLIC_ELYSIUM_ENABLED is 0) never counts, notes or not
 *  - each network's holdings: its post-quantum vault and its old vault together, by
 *    the rule every view uses (spent, unfunded and moving notes never count; another
 *    wallet's notes never; signed out nothing)
 *  - the total: dollars from the page's feeds, the network shown priced by the page's
 *    own prices, EURC converted at the euro's dollar rate from the markets feed (never
 *    $1), and left out and listed by amount when no rate can be read, a price still
 *    loading holding the figure back, the split largest first
 *  - money still in an old vault on a network the page isn't on is named, with what is
 *    there; never while the network shown has some of its own to move
 *  - how current each network is: never checked (listed), checked long ago (refreshed
 *    quietly), nothing to check (no notes, its payment board read)
 *  - the record of checks: per account, sealed on disk (no network names in the clear),
 *    read back by a new page, never losing another network's time
 *  - the check itself: spent notes marked from one batched read per vault, a failed read
 *    marks nothing and records nothing, the payment board read only when asked for and
 *    never read here before, one network at a time with a pause and two retries, and the
 *    quiet refresh not repeated within ten minutes
 *
 * No network: the chain is a stub that records every read.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-unified-balance.mts
 * CI runs it again with NEXT_PUBLIC_ELYSIUM_ENABLED=0, and with BNB Chain on.
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import { localStorage } from "./browser-shim.mjs";
import type { Address, Hex } from "viem";

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";

const { allNetworks, getNetwork, shownNetworks, isNetworkKey } = await import("../src/lib/networks");
const { setAllNotes, getAllNotes, unlockNoteVault } = await import("../src/lib/noteVault");
const { knownTokens } = await import("../src/lib/tokens");
const { usableEurUsd } = await import("../src/lib/live-quotes");
const { coverageLine } = await import("../src/lib/homeOverview");
const ub = await import("../src/lib/unifiedBalance");
const checks = await import("../src/lib/balanceChecks");
const run = await import("../src/lib/balanceCheckRun");
const { receiveCursorKey } = await import("../src/lib/receiveCursor");
type LocalNote = import("../src/lib/shield").LocalNote;
type GloamNetwork = import("../src/lib/networks").GloamNetwork;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const ME = "0x1111111111111111111111111111111111111111" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const NATIVE = "0x0000000000000000000000000000000000000000" as Address;

const rh = getNetwork("robinhood-mainnet");
const base = getNetwork("base-mainnet");
const tempo = getNetwork("tempo-mainnet");
const eth = getNetwork("ethereum-mainnet");
const rhTest = getNetwork("robinhood");
assert.equal(rh.proofSystem, "pq", "Robinhood Chain points at its post-quantum vault in this test");
assert.ok(rh.legacyVault, "and keeps its old vault");

const tok = (chainId: number, symbol: string) => {
  const t = knownTokens(chainId).find((x) => x.symbol === symbol);
  assert.ok(t, `${symbol} on ${chainId}`);
  return t;
};
const USDG = tok(4663, "USDG");
const GLOAM = tok(4663, "GLOAM");
const B_USDC = tok(8453, "USDC");
const B_EURC = tok(8453, "EURC");
const T_USDC = tok(4217, "USDC.e");
const RHT_USDG = tok(46630, "USDG");

let seq = 0;
const hex = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
function note(p: { chainId: number; pool: string; asset: string; amount: string; from?: Address } & Partial<LocalNote>): LocalNote {
  seq++;
  const { chainId, pool, asset, amount, from, ...rest } = p;
  return {
    id: `n-${seq}`,
    chainId,
    pool: pool as Address,
    asset: asset as Address,
    amountWei: amount,
    commitment: hex(1000 + seq),
    secret: hex(5000 + seq),
    nullifier: hex(9000 + seq),
    leafIndex: seq,
    txHash: hex(20000 + seq),
    from: from ?? ME,
    createdAt: Date.now() - seq,
    status: "open",
    source: "local",
    ...rest,
  };
}
const units = (n: number, decimals: number) => (BigInt(Math.round(n * 1e6)) * 10n ** BigInt(decimals) / 1_000_000n).toString();

// A browser with notes on several networks, in both vaults, of two wallets.
const BNB_POOL = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
const ELY = (() => {
  try {
    return getNetwork("elysium-mainnet");
  } catch {
    return null;
  }
})();
const seeded: LocalNote[] = [
  // Robinhood Chain: 100 USDG in the new vault, 50 in the old one, 1,000 GLOAM
  note({ chainId: 4663, pool: rh.pool!, asset: USDG.address, amount: units(100, USDG.decimals) }),
  note({ chainId: 4663, pool: rh.legacyVault!.pool, asset: USDG.address, amount: units(50, USDG.decimals) }),
  note({ chainId: 4663, pool: rh.pool!, asset: GLOAM.address, amount: units(1000, GLOAM.decimals) }),
  // spent, unfunded, a move on its way, another wallet's: none of these count
  note({ chainId: 4663, pool: rh.pool!, asset: USDG.address, amount: units(7, USDG.decimals), status: "recovered" }),
  note({ chainId: 4663, pool: rh.pool!, asset: USDG.address, amount: units(8, USDG.decimals), unfunded: true }),
  note({ chainId: 4663, pool: rh.pool!, asset: USDG.address, amount: units(9, USDG.decimals), sweepPending: true }),
  note({ chainId: 4663, pool: rh.pool!, asset: USDG.address, amount: units(3000, USDG.decimals), from: OTHER }),
  // Base: 200 USDC, 10 EURC (a euro: priced at the euro's rate, never $1) and 0.5 ETH
  note({ chainId: 8453, pool: base.pool!, asset: B_USDC.address, amount: units(200, B_USDC.decimals) }),
  note({ chainId: 8453, pool: base.pool!, asset: B_EURC.address, amount: units(10, B_EURC.decimals) }),
  note({ chainId: 8453, pool: base.legacyVault!.pool, asset: NATIVE, amount: units(0.5, 18) }),
  // Tempo: 25 USDC.e
  note({ chainId: 4217, pool: tempo.pool!, asset: T_USDC.address, amount: units(25, T_USDC.decimals) }),
  // Robinhood Chain testnet: 999 test USDG, never in a mainnet total
  note({ chainId: 46630, pool: rhTest.pool!, asset: RHT_USDG.address, amount: units(999, RHT_USDG.decimals) }),
  // BNB Chain: 400 USDT (counts only while BNB Chain is on)
  note({ chainId: 56, pool: BNB_POOL, asset: "0x55d398326f99059fF775485246999027B3197955", amount: units(400, 18) }),
  // Elysium: 2 HYPE (counts only while Elysium is on)
  ...(ELY?.pool ? [note({ chainId: ELY.chainId, pool: ELY.pool, asset: NATIVE, amount: units(2, 18) })] : []),
];
await unlockNoteVault();
await setAllNotes(seeded);

const bnbOn = isNetworkKey("bnb-mainnet");
const elysiumOn = isNetworkKey("elysium-mainnet");

const feeds = {
  ethUsd: 3000,
  hypeUsd: 40,
  bnbUsd: 600,
  eurUsd: 1.08,
  markets: [],
  marketsPending: false,
  marks: new Map([[GLOAM.address.toLowerCase(), 0.02]]),
  marksPending: false,
};

await test("only the shown mainnets add up; a testnet or a flagged-off network never does", () => {
  const group = ub.shownBalanceGroup(rh)!;
  assert.ok(group, "a mainnet has a group");
  const keys = group.map((n) => n.key);
  assert.ok(keys.includes("robinhood-mainnet") && keys.includes("base-mainnet") && keys.includes("tempo-mainnet"));
  assert.ok(group.every((n) => !n.testnet), "no testnet in a mainnet total");
  assert.equal(keys.includes("bnb-mainnet"), bnbOn, "BNB Chain only while it is on");
  assert.equal(keys.includes("elysium-mainnet"), elysiumOn, "Elysium only while it is on");
  for (const k of keys) assert.ok(shownNetworks().some((n) => n.key === k), `${k} is a network people can pick`);
  // testnets add up with testnets, and only while they are shown
  const everyNet = allNetworks();
  const testGroup = ub.balanceGroup(rhTest, everyNet)!;
  assert.ok(testGroup.length > 0 && testGroup.every((n) => n.testnet), "testnets with testnets");
  const shownHasTestnets = shownNetworks().some((n) => n.testnet);
  assert.equal(ub.shownBalanceGroup(rhTest) === null, !shownHasTestnets, "a hidden testnet keeps its own view");
});

await test("each network: its new vault and its old vault together, spendable notes of this wallet only", () => {
  const rows = ub.holdingsOn(rh, (scope) => getAllNotes().filter((n) => n.from === ME && n.chainId === scope.chainId && n.pool.toLowerCase() === scope.pool.toLowerCase()));
  const usdg = rows.find((r) => r.asset.toLowerCase() === USDG.address.toLowerCase())!;
  assert.equal(usdg.amount, BigInt(units(150, USDG.decimals)), "100 new + 50 old; spent, unfunded and moving notes left out");
  assert.equal(usdg.inOldVault, BigInt(units(50, USDG.decimals)));
  assert.equal(usdg.symbol, "USDG");
  // through the store, as the page reads it (lib/shield loadWalletNotes)
  const all = ub.holdingsAcross(ME, ub.shownBalanceGroup(rh)!);
  assert.equal(all.get("robinhood-mainnet")!.find((r) => r.symbol === "USDG")!.amount, BigInt(units(150, USDG.decimals)));
  assert.equal(all.get("base-mainnet")!.find((r) => r.symbol === "ETH")!.inOldVault, BigInt(units(0.5, 18)), "Base's ETH waits in the old vault and counts");
  assert.ok(![...all.values()].flat().some((r) => r.amount === BigInt(units(3000, USDG.decimals))), "another wallet's notes never");
  assert.equal(ub.holdingsAcross(null, ub.shownBalanceGroup(rh)!).size, 0, "signed out: nothing");
  if (!bnbOn) assert.ok(!all.has("bnb-mainnet"), "BNB Chain's notes stay out while it is off");
});

await test("money in another network's old vault is named, one network at a time", () => {
  const group = ub.shownBalanceGroup(rh)!;
  const { lines } = ub.unifiedTotals(group, ub.holdingsAcross(ME, group), (net, asset) => ub.feedUnitUsd(net, asset, feeds));
  assert.equal(ub.oldVaultElsewhere(lines, "robinhood-mainnet"), null, "the network shown has its own move to do first");
  const first = lines.find((l) => l.assets.some((a) => a.inOldVault > 0n))!;
  const from = ub.oldVaultElsewhere(lines, "tempo-mainnet")!;
  assert.equal(from.key, first.key, "the one holding most first");
  const onBase = ub.oldVaultElsewhere(lines.filter((l) => l.key !== "robinhood-mainnet"), "robinhood-mainnet")!;
  assert.equal(onBase.key, "base-mainnet");
  assert.equal(onBase.chainId, 8453);
  assert.deepEqual(onBase.amounts, ["0.50 ETH"], "only what is in the old vault, not the network's whole balance");
  const moved = lines.map((l) => ({ ...l, assets: l.assets.map((a) => ({ ...a, inOldVault: 0n })) }));
  assert.equal(ub.oldVaultElsewhere(moved, "tempo-mainnet"), null, "nothing left: nothing said");
});

await test("the total: priced from the feeds, the shown network by the page's prices, EURC at the euro's rate", () => {
  const group = ub.shownBalanceGroup(rh)!;
  const holdings = ub.holdingsAcross(ME, group);
  let shownAsked = 0;
  const priceOf = (net: { key: string; chainId: number; family: GloamNetwork["family"] }, asset: string) => {
    if (net.key === "robinhood-mainnet") {
      shownAsked++;
      // the page's own price for $GLOAM on the network it shows: 0.03, not the feed's 0.02
      if (asset.toLowerCase() === GLOAM.address.toLowerCase()) return { usd: 0.03, pending: false };
    }
    return ub.feedUnitUsd(net, asset, feeds);
  };
  const t = ub.unifiedTotals(group, holdings, priceOf);
  assert.ok(shownAsked > 0, "the shown network is priced by the page");
  const expected = 150 + 1000 * 0.03 + 200 + 10 * 1.08 + 0.5 * 3000 + 25 + (elysiumOn ? 2 * 40 : 0) + (bnbOn ? 400 : 0);
  assert.ok(Math.abs(t.totalUsd - expected) < 1e-6, `total ${t.totalUsd} = ${expected}`);
  assert.deepEqual(t.unpriced, [], "every asset priced: EURC is in the dollars");
  assert.equal(t.pending, false);
  const eurc = t.lines.find((l) => l.key === "base-mainnet")!.assets.find((a) => a.symbol === "EURC")!;
  assert.equal(eurc.text, "10.00 EURC", "the breakdown shows it in its own units");
  assert.ok(Math.abs(eurc.usd! - 10.8) < 1e-9, `and its estimate in dollars: ${eurc.usd}`);
  assert.equal(eurc.pending, false);
  // largest first: Base ($1,700) before Robinhood Chain ($180) before Tempo ($25)
  const order = t.lines.map((l) => l.key);
  assert.ok(order.indexOf("base-mainnet") < order.indexOf("robinhood-mainnet"));
  assert.ok(order.indexOf("robinhood-mainnet") < order.indexOf("tempo-mainnet"));
  assert.ok(!order.includes("robinhood"), "the testnet's 999 USDG is nowhere");
  assert.ok(!order.includes("ethereum-mainnet"), "a network holding nothing has no line");
  assert.deepEqual(t.lines.find((l) => l.key === "base-mainnet")!.unpriced, []);
  assert.equal(ub.moneyElsewhere(t, "robinhood-mainnet"), true);
  assert.equal(ub.moneyElsewhere({ lines: t.lines.filter((l) => l.key === "robinhood-mainnet") }, "robinhood-mainnet"), false);
});

await test("a price still loading holds the figure back; one nothing gives stays unpriced, never $0", () => {
  const group = ub.shownBalanceGroup(base)!;
  const holdings = ub.holdingsAcross(ME, group);
  const loading = ub.unifiedTotals(group, holdings, (net, asset) =>
    ub.feedUnitUsd(net, asset, { ...feeds, ethUsd: null, marketsPending: true, marks: new Map(), marksPending: true })
  );
  assert.equal(loading.pending, true, "ETH and $GLOAM wait for their prices");
  const down = ub.unifiedTotals(group, holdings, (net, asset) =>
    ub.feedUnitUsd(net, asset, { ...feeds, ethUsd: null, marks: new Map() })
  );
  assert.equal(down.pending, false);
  assert.ok(down.unpriced.includes("0.50 ETH") && down.unpriced.includes("1,000.00 GLOAM"), down.unpriced.join(" | "));
  assert.equal(ub.feedUnitUsd(tempo, NATIVE, feeds).usd, 1, "Tempo's gas coin is a dollar");
  assert.equal(ub.feedUnitUsd(eth, NATIVE, feeds).usd, 3000);
  assert.equal(ub.needsMarks(holdings), true, "$GLOAM held: the page reads the marks");
});

await test("EURC with no euro rate: left out of the dollars and named; while the rate loads, the figure waits", () => {
  const group = ub.shownBalanceGroup(base)!;
  const holdings = ub.holdingsAcross(ME, group);
  const priced = ub.unifiedTotals(group, holdings, (net, asset) => ub.feedUnitUsd(net, asset, feeds));
  // the feed answered without a euro rate: EURC stays out, by amount, as before
  const none = ub.unifiedTotals(group, holdings, (net, asset) => ub.feedUnitUsd(net, asset, { ...feeds, eurUsd: null }));
  assert.deepEqual(none.unpriced, ["10.00 EURC"], "EURC is a euro: by amount, out of the dollars");
  assert.equal(none.pending, false, "nothing to wait for");
  assert.ok(Math.abs(priced.totalUsd - none.totalUsd - 10.8) < 1e-6, "the only difference is EURC's 10.80");
  const baseNone = none.lines.find((l) => l.key === "base-mainnet")!;
  assert.equal(baseNone.unpriced[0], "10.00 EURC");
  assert.equal(baseNone.assets.find((a) => a.symbol === "EURC")!.usd, null, "no dollar figure for it, never $0");
  // the hero's line still says what the total leaves out, and says nothing of it once EURC is priced
  const allCurrent = { networks: 2, current: 2, unavailable: 0, unchecked: 0, updating: 0, unknown: false };
  assert.equal(coverageLine(allCurrent, none.unpriced), "Leaves out 10.00 EURC, no dollar price");
  assert.equal(coverageLine(allCurrent, priced.unpriced), "");
  // the markets feed's first read is still on its way: the figure waits rather than leave EURC out
  const loading = ub.unifiedTotals(group, holdings, (net, asset) =>
    ub.feedUnitUsd(net, asset, { ...feeds, eurUsd: null, marketsPending: true })
  );
  assert.equal(loading.pending, true);
  assert.equal(loading.unpriced.includes("10.00 EURC"), false, "not called unpriced while its rate loads");
  // a rate that is no number is no rate
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(ub.feedUnitUsd(base, B_EURC.address, { ...feeds, eurUsd: bad }).usd, null, `eurUsd ${bad}`);
  }
  // never $1, never another price: the euro's rate, on every network that lists EURC
  assert.equal(ub.feedUnitUsd(base, B_EURC.address, feeds).usd, 1.08);
  assert.equal(ub.feedUnitUsd(base, B_USDC.address, { ...feeds, eurUsd: null }).usd, 1, "a dollar stablecoin is still $1");
  const ethEurc = knownTokens(1).find((x) => x.symbol === "EURC");
  assert.ok(ethEurc, "EURC on Ethereum");
  assert.equal(ub.feedUnitUsd(eth, ethEurc.address, feeds).usd, 1.08, "Ethereum's EURC at the same rate");
});

await test("the feed's euro rate: a plausible one only", () => {
  assert.equal(usableEurUsd(1.08), 1.08);
  assert.equal(usableEurUsd(0.5), 0.5);
  assert.equal(usableEurUsd(2), 2);
  for (const bad of [null, undefined, 0, 0.0001, 0.49, 2.01, 1080, Number.NaN, -1.08]) {
    assert.equal(usableEurUsd(bad), null, `${bad} is no euro rate`);
  }
});

await test("how current each network is", () => {
  const now = 10_000_000_000;
  const s = (o: Partial<Parameters<typeof ub.checkStateOf>[0]>) =>
    ub.checkStateOf({ shown: false, hasNotes: true, checkedAt: null, boardRead: false, now, ...o });
  assert.equal(s({ shown: true }), "fresh", "the network shown syncs itself");
  assert.equal(s({ checkedAt: now - 60_000 }), "fresh");
  assert.equal(s({ checkedAt: now - ub.STALE_MS - 1 }), "stale", "checked long ago: refreshed quietly");
  assert.equal(s({}), "unchecked", "never checked here: named, never scanned on page load");
  assert.equal(s({ hasNotes: false, boardRead: true }), "fresh", "nothing to check, payments looked for");
  assert.equal(s({ hasNotes: false, boardRead: false }), "unchecked", "its payment board never read here");
});

await test("never-checked networks are listed; one with nothing here and its board read is not", async () => {
  checks.resetBalanceChecksForTest();
  await checks.markBalanceChecked("robinhood-mainnet");
  localStorage.setItem(receiveCursorKey(eth.chainId, eth.pool!)!, "123");
  const group = ub.shownBalanceGroup(rh)!;
  const record = await checks.loadBalanceChecks();
  const notesOf = (scope: { chainId: number; pool: string }) =>
    getAllNotes().filter((n) => n.from === ME && n.chainId === scope.chainId && n.pool.toLowerCase() === scope.pool.toLowerCase());
  const state = (net: GloamNetwork) =>
    ub.checkStateOf({
      shown: net.key === "robinhood-mainnet",
      hasNotes: ub.hasNotesOn(net, notesOf),
      checkedAt: record[net.key] ?? null,
      boardRead: checks.boardReadHere(net),
      now: Date.now(),
    });
  const unchecked = group.filter((n) => state(n) === "unchecked").map((n) => n.key);
  assert.ok(unchecked.includes("base-mainnet") && unchecked.includes("tempo-mainnet"), unchecked.join(","));
  assert.ok(!unchecked.includes("ethereum-mainnet"), "no notes there and its board read: nothing to check");
  assert.ok(!unchecked.includes("robinhood-mainnet"));
  assert.equal(ub.listNames(["Base", "Tempo", "Elysium"]), "Base, Tempo and Elysium");
});

await test("the record of checks: sealed on disk, per account, read back by a new page", async () => {
  checks.resetBalanceChecksForTest();
  await checks.markBalanceChecked("base-mainnet", 1_700_000_000_000);
  await checks.markBalanceChecked("tempo-mainnet", 1_700_000_100_000);
  const raw = localStorage.getItem(checks.BALANCE_CHECKS_BASE)!;
  assert.ok(raw.startsWith("gloamenc1:"), "sealed under the notes' key");
  assert.ok(!/base|tempo|robinhood/i.test(raw), "no network name in the clear");
  checks.resetBalanceChecksForTest();
  assert.equal(checks.balanceChecksNow(), null, "a new page knows nothing before it reads");
  const back = await checks.loadBalanceChecks();
  assert.equal(back["base-mainnet"], 1_700_000_000_000);
  assert.equal(back["tempo-mainnet"], 1_700_000_100_000);
  assert.ok(back["robinhood-mainnet"], "the earlier check is kept");
  // a check recorded before the page read the disk keeps both
  checks.resetBalanceChecksForTest();
  await checks.markBalanceChecked("ethereum-mainnet", 1_800_000_000_000);
  const merged = await checks.loadBalanceChecks();
  assert.equal(merged["base-mainnet"], 1_700_000_000_000);
  assert.equal(merged["ethereum-mainnet"], 1_800_000_000_000);
});

// ---------------------------------------------------------------- the check

type Read = { to: string; nullifier: string };
function fakeDeps(opts: { spent?: Set<string>; failTo?: Set<string>; failTimes?: number; boardAfterReceive?: boolean } = {}) {
  const reads: Read[] = [];
  const marked: string[] = [];
  const recorded: string[] = [];
  const received: string[] = [];
  const slept: number[] = [];
  const boards = new Set<string>();
  let fails = opts.failTimes ?? 0;
  const deps: import("../src/lib/balanceCheckRun").CheckDeps = {
    clientFor: () => ({
      readContract: (async (args: { address: string; args: readonly unknown[] }) => {
        const nullifier = String(args.args[0]).toLowerCase();
        reads.push({ to: args.address.toLowerCase(), nullifier });
        if (opts.failTo?.has(args.address.toLowerCase()) && fails-- > 0) throw new Error("rpc down");
        return opts.spent?.has(nullifier) ?? false;
      }) as never,
    }),
    notesOf: (address, scope) =>
      getAllNotes().filter(
        (n) => n.from?.toLowerCase() === address.toLowerCase() && n.chainId === scope.chainId && n.pool.toLowerCase() === scope.pool.toLowerCase()
      ),
    markSpent: (id) => marked.push(id),
    receive: async (net) => {
      received.push(net.key);
      if (opts.boardAfterReceive !== false) boards.add(net.key);
    },
    boardRead: (net) => boards.has(net.key),
    markChecked: (key) => recorded.push(key),
    sleep: async (ms) => {
      slept.push(ms);
    },
    canRun: () => true,
  };
  return { deps, reads, marked, recorded, received, slept, boards };
}

await test("a check asks each vault about this wallet's notes at once, and marks the spent ones", async () => {
  const spentNote = getAllNotes().find((n) => n.chainId === 4663 && n.pool.toLowerCase() === rh.legacyVault!.pool.toLowerCase())!;
  const f = fakeDeps({ spent: new Set([spentNote.nullifier!.toLowerCase()]) });
  const ok = await run.checkNetwork(rh, ME, { receive: false }, f.deps);
  assert.equal(ok, true);
  assert.deepEqual(f.marked, [spentNote.id], "the old vault's spent note is marked");
  const vaults = new Set(f.reads.map((r) => r.to));
  assert.deepEqual([...vaults].sort(), [rh.pool!.toLowerCase(), rh.legacyVault!.pool.toLowerCase()].sort(), "only this network's two vaults are read");
  const others = getAllNotes().filter((n) => n.from === OTHER).map((n) => n.nullifier!.toLowerCase());
  assert.ok(!f.reads.some((r) => others.includes(r.nullifier)), "another wallet's notes are never asked about");
  assert.deepEqual(f.recorded, ["robinhood-mainnet"]);
  assert.deepEqual(f.received, [], "the payment board only when asked for");
});

await test("a failed read marks nothing and records nothing; the board is read once when asked and never read here", async () => {
  const f = fakeDeps({ failTo: new Set([base.pool!.toLowerCase()]), failTimes: 99 });
  assert.equal(await run.checkNetwork(base, ME, { receive: false }, f.deps), false);
  assert.deepEqual(f.recorded, []);
  const g = fakeDeps();
  assert.equal(await run.checkNetwork(tempo, ME, { receive: true }, g.deps), true);
  assert.deepEqual(g.received, ["tempo-mainnet"], "Check all networks reads a board never read here");
  assert.equal(await run.checkNetwork(tempo, ME, { receive: true }, g.deps), true);
  assert.deepEqual(g.received, ["tempo-mainnet"], "not again once read (the page's own sync keeps it current)");
  const h = fakeDeps({ boardAfterReceive: false });
  assert.equal(await run.checkNetwork(eth, ME, { receive: true }, h.deps), false, "a board read that didn't finish is not a check");
  assert.deepEqual(h.recorded, []);
});

await test("one network at a time, a pause between them, two retries, and the quiet refresh not repeated soon", async () => {
  run.resetBalanceRunForTest();
  const f = fakeDeps({ failTo: new Set([base.pool!.toLowerCase()]), failTimes: 1 });
  // which networks have a read out, at each moment: never two at once
  const out = new Map<string, number>();
  let most = 0;
  const client = f.deps.clientFor(rh);
  f.deps.clientFor = (net) => ({
    readContract: (async (args: never) => {
      out.set(net.key, (out.get(net.key) ?? 0) + 1);
      most = Math.max(most, [...out.values()].filter((v) => v > 0).length);
      await new Promise((r) => setTimeout(r, 1));
      try {
        return await client.readContract(args);
      } finally {
        out.set(net.key, out.get(net.key)! - 1);
      }
    }) as never,
  });
  await run.requestBalanceChecks([rh, base, tempo], ME, { receive: false }, f.deps);
  assert.deepEqual(f.recorded, ["robinhood-mainnet", "base-mainnet", "tempo-mainnet"], "Base passes on its retry");
  assert.ok(f.slept.includes(run.CHECK_RETRY_MS[0]!), "a failed check waits before it is tried again");
  assert.equal(f.slept.filter((ms) => ms === run.CHECK_GAP_MS).length, 2, "a pause between networks");
  assert.equal(most, 1, "one network's reads at a time");
  // a network that keeps failing is given up on after two retries
  run.resetBalanceRunForTest();
  const g = fakeDeps({ failTo: new Set([base.pool!.toLowerCase()]), failTimes: 99 });
  await run.requestBalanceChecks([base], ME, { receive: false }, g.deps);
  assert.deepEqual(g.recorded, []);
  assert.deepEqual(g.slept, [...run.CHECK_RETRY_MS]);
  assert.ok(run.balanceRunNow().failed.has("base-mainnet"));
  // the quiet refresh after the page paints: not again within ten minutes
  run.resetBalanceRunForTest();
  const h = fakeDeps();
  await run.requestBalanceChecks([tempo], ME, { receive: false, auto: true, now: 1_000 }, h.deps);
  await run.requestBalanceChecks([tempo], ME, { receive: false, auto: true, now: 1_000 + run.AUTO_AGAIN_MS - 1 }, h.deps);
  assert.deepEqual(h.recorded, ["tempo-mainnet"]);
  await run.requestBalanceChecks([tempo], ME, { receive: false, auto: true, now: 1_000 + run.AUTO_AGAIN_MS }, h.deps);
  assert.deepEqual(h.recorded, ["tempo-mainnet", "tempo-mainnet"]);
  // nothing runs where it may not (signed out, locked, the demo)
  run.resetBalanceRunForTest();
  const i = fakeDeps();
  i.deps.canRun = () => false;
  await run.requestBalanceChecks([rh], ME, { receive: true }, i.deps);
  assert.equal(i.reads.length + i.received.length, 0);
});

console.log(`\n${passed} unified balance checks passed (BNB Chain ${bnbOn ? "on" : "off"}, Elysium ${elysiumOn ? "on" : "off"})`);
