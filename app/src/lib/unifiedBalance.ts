/**
 * One private balance across every network (Duke, 13 Dec 2026).
 *
 * The app shows one network at a time, so money on another one stayed out of
 * the big number until you switched. Home's hero now adds up the signed-in
 * account's private notes on every network in the same group as the one shown
 * (mainnets with mainnets, testnets with testnets, never both), in dollars,
 * and names how it splits. Paying and cashing out still happen on one network:
 * the asset chips and the notes list stay that network's.
 *
 * Only this browser's notes, by the rules each network's own view uses
 * (lib/shield sumByAsset): spendable notes only, so a claimed payment the vault
 * hasn't shown, a move or a cash out on its way, and anything spent never
 * count. A network that moved to its post-quantum vault counts its old vault
 * too (lib/pqVaults vaultsOf): that money is still yours, waiting to move.
 *
 * Which networks: the ones people can pick (lib/networks shownNetworks), so a
 * hidden testnet (lib/showTestnets) and a network switched off by its flag
 * (BNB Chain, Elysium, Arc) never count. Prices come from the feeds the page
 * already reads; nothing about a balance leaves the browser.
 *
 * Pure functions: hooks/useUnifiedBalance reads the store, PortfolioView
 * prices and draws. Checked by scripts/selftest-unified-balance.mts.
 */
import { displayAmount } from "./amountShort";
import { COINGECKO_MARKED } from "./markedTokens";
import { networkName, shownNetworks, type GloamNetwork, type NetworkKey } from "./networks";
import { vaultsOf } from "./pqVaults";
import { isNativeAsset, loadWalletNotes, sumByAsset, type LocalNote } from "./shield";
import { hasUiMultiplier, isDollarStable, knownTokens, nativeTokenFor } from "./tokens";

/** A network as this module reads it. */
export type BalanceNetwork = Pick<
  GloamNetwork,
  "key" | "label" | "family" | "testnet" | "chainId" | "pool" | "deployBlock" | "legacyVault" | "status" | "primaryAsset" | "payMemo"
>;

/**
 * The networks whose private money adds up with `selected`'s: the ones people
 * can pick, of the same kind (mainnet or testnet), each live with a vault.
 * Null when `selected` is not one people can pick (a hidden testnet opened from
 * a claim link): its view stays its own.
 */
export function balanceGroup<N extends BalanceNetwork>(selected: Pick<N, "key" | "testnet">, shown: readonly N[]): N[] | null {
  if (!shown.some((n) => n.key === selected.key)) return null;
  return shown.filter((n) => n.testnet === selected.testnet && n.status === "live" && Boolean(n.pool));
}

/** balanceGroup over the networks this build shows. */
export function shownBalanceGroup(selected: Pick<GloamNetwork, "key" | "testnet">): GloamNetwork[] | null {
  return balanceGroup(selected, shownNetworks());
}

/** Where a network's notes are: its vault and, once it moved, its old one. */
export type NoteScope = { chainId: number; pool: string };

/** The scopes a network's balance is read from, its current vault first. */
export function scopesOf(net: Pick<BalanceNetwork, "chainId" | "pool" | "deployBlock" | "legacyVault">): NoteScope[] {
  return vaultsOf(net).map((v) => ({ chainId: net.chainId, pool: v.pool }));
}

/** One asset held privately on one network. */
export type AssetHolding = {
  /** As notes name it: the zero address for the gas coin. */
  asset: string;
  symbol: string;
  decimals: number;
  /** The TokenLogo id. */
  logoId: string;
  /** Raw units, both vaults together. */
  amount: bigint;
  /** The part of `amount` in the old vault, waiting to move. */
  inOldVault: bigint;
};

/** What the store holds of `asset` on `net`: its symbol, decimals and logo. */
function describe(net: Pick<BalanceNetwork, "chainId" | "primaryAsset">, asset: string): Pick<AssetHolding, "symbol" | "decimals" | "logoId"> {
  if (isNativeAsset(asset)) return { symbol: net.primaryAsset.symbol, decimals: 18, logoId: nativeTokenFor(net.chainId).id };
  const t = knownTokens(net.chainId).find((x) => x.address.toLowerCase() === asset.toLowerCase());
  if (t) return { symbol: t.symbol, decimals: t.decimals, logoId: t.id };
  const symbol = `${asset.slice(0, 6)}…${asset.slice(-4)}`;
  return { symbol, decimals: 18, logoId: symbol.toLowerCase() };
}

/**
 * The private balance on `net`, by asset: spendable notes in its vault and its
 * old one (sumByAsset, the rule every view uses). `notesOf` reads a scope's
 * notes for the signed-in wallet (loadWalletNotes, nothing while signed out).
 */
export function holdingsOn(net: BalanceNetwork, notesOf: (scope: NoteScope) => LocalNote[]): AssetHolding[] {
  const scopes = scopesOf(net);
  const total = new Map<string, bigint>();
  const old = new Map<string, bigint>();
  scopes.forEach((scope, i) => {
    sumByAsset(notesOf(scope)).forEach((amount, asset) => {
      if (amount <= 0n) return;
      total.set(asset, (total.get(asset) ?? 0n) + amount);
      if (i > 0) old.set(asset, (old.get(asset) ?? 0n) + amount);
    });
  });
  return [...total.entries()].map(([asset, amount]) => ({ asset, amount, inOldVault: old.get(asset) ?? 0n, ...describe(net, asset) }));
}

/** Whether this browser holds any note with a secret on `net` (either vault) that is not spent. */
export function hasNotesOn(net: BalanceNetwork, notesOf: (scope: NoteScope) => LocalNote[]): boolean {
  return scopesOf(net).some((scope) =>
    notesOf(scope).some((n) => n.status !== "recovered" && Boolean(n.secret) && n.secret !== "0x")
  );
}

/** Every network of `group` with its holdings, for `wallet`. Empty while signed out. */
export function holdingsAcross(
  wallet: string | null | undefined,
  group: readonly BalanceNetwork[],
  notesOf: (scope: NoteScope) => LocalNote[] = (scope) => loadWalletNotes(wallet, scope)
): Map<NetworkKey, AssetHolding[]> {
  const out = new Map<NetworkKey, AssetHolding[]>();
  if (!wallet) return out;
  for (const net of group) out.set(net.key, holdingsOn(net, notesOf));
  return out;
}

/** What one unit of an asset is worth in dollars: null where nothing prices it, pending while its price loads. */
export type UnitPrice = { usd: number | null; pending: boolean };

/** The prices the page already reads (lib/markets, the CoinGecko marks): never anything about a balance. */
export type PriceFeeds = {
  ethUsd: number | null;
  hypeUsd: number | null;
  bnbUsd: number | null;
  /** A euro in dollars (the markets feed's eurUsd), for a euro stablecoin such as EURC; null when unknown. */
  eurUsd: number | null;
  /** The markets feed's marks, by market id (the stock tokens). */
  markets: readonly { id: string; mark?: number }[];
  /** The markets feed's first read is still on its way. */
  marketsPending: boolean;
  /** CoinGecko and DEX Screener marks by lowercase token address ($GLOAM, BDX, the swap tokens). */
  marks: ReadonlyMap<string, number>;
  marksPending: boolean;
};

/** A rate from a feed, or null for one that is missing or not a positive number. */
const usableRate = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** The gas coin's price: $1 on Tempo and Arc (their gas coin is a dollar), HYPE on Elysium, BNB on BNB Chain, else ETH. */
export function nativeUsd(net: Pick<BalanceNetwork, "family">, f: Pick<PriceFeeds, "ethUsd" | "hypeUsd" | "bnbUsd">): number | null {
  if (net.family === "tempo" || net.family === "arc") return 1;
  if (net.family === "elysium") return f.hypeUsd;
  if (net.family === "bnb") return f.bnbUsd;
  return f.ethUsd;
}

/**
 * What one unit of `asset` on `net` is worth, from the feeds alone, by the
 * page's own rules (PortfolioView unitUsd): a dollar stablecoin $1, a euro
 * stablecoin (EURC) at the euro's dollar rate, WETH at ETH's price, a stock at
 * its mark, a marked token at its CoinGecko mark. EURC while no euro rate can
 * be read, and a token nothing prices, stay unpriced, never $0 or $1. A stock
 * whose price needs its live multiplier is unpriced here: only its own
 * network's view reads that.
 */
export function feedUnitUsd(net: Pick<BalanceNetwork, "chainId" | "family">, asset: string, f: PriceFeeds): UnitPrice {
  if (isNativeAsset(asset)) {
    const usd = nativeUsd(net, f);
    return { usd, pending: usd == null && f.marketsPending };
  }
  const t = knownTokens(net.chainId).find((x) => x.address.toLowerCase() === asset.toLowerCase());
  if (!t) return { usd: null, pending: false };
  if (isDollarStable(t)) return { usd: 1, pending: false };
  if (t.peg === "EUR") {
    const usd = usableRate(f.eurUsd);
    return { usd, pending: usd == null && f.marketsPending };
  }
  if (t.id === "weth") return { usd: f.ethUsd, pending: f.ethUsd == null && f.marketsPending };
  const m = f.markets.find((x) => x.id === t.id);
  if (m) {
    if (hasUiMultiplier(net.chainId, t)) return { usd: null, pending: false };
    return { usd: m.mark ?? null, pending: m.mark == null && f.marketsPending };
  }
  const a = t.address.toLowerCase();
  const mark = f.marks.get(a);
  if (mark != null) return { usd: mark, pending: false };
  return { usd: null, pending: f.marksPending && COINGECKO_MARKED.some((c) => c.address.toLowerCase() === a) };
}

/** Whether any of `holdings` is priced by the CoinGecko marks, so the page reads them. */
export function needsMarks(holdings: ReadonlyMap<NetworkKey, AssetHolding[]>): boolean {
  const marked = new Set(COINGECKO_MARKED.map((t) => t.address.toLowerCase()));
  for (const rows of holdings.values()) if (rows.some((r) => marked.has(r.asset.toLowerCase()))) return true;
  return false;
}

/** One network's line in the split under the big number. */
export type NetworkLine = {
  key: NetworkKey;
  /** "Robinhood Chain", "Base testnet". */
  name: string;
  chainId: number;
  /** The chain, for its mark. */
  family: BalanceNetwork["family"];
  assets: (AssetHolding & { usd: number | null; pending: boolean; text: string })[];
  /** The priced part, in dollars. */
  usd: number;
  /** "1,000.00 GLOAM" for each asset with no dollar price, largest amount first. */
  unpriced: string[];
  /** A price this line needs is still on its way. */
  pending: boolean;
};

/** Money still in one network's old vault: where, and how much of each token. */
export type OldVaultMoney = { key: NetworkKey; name: string; chainId: number; amounts: string[] };

/**
 * The network to send somebody to for money still in an old vault, or null.
 * Home's move card only shows on the network it moves, so this looks at the
 * others, the one holding most first (the order `lines` come in). Null while
 * the network shown has some of its own: that card is already there, and one
 * move at a time is enough.
 */
export function oldVaultElsewhere(lines: readonly NetworkLine[], shown: string): OldVaultMoney | null {
  const left = lines.filter((l) => l.assets.some((a) => a.inOldVault > 0n));
  const l = left[0];
  if (!l || left.some((x) => x.key === shown)) return null;
  return {
    key: l.key,
    name: l.name,
    chainId: l.chainId,
    amounts: l.assets.filter((a) => a.inOldVault > 0n).map((a) => `${displayAmount(a.inOldVault, a.decimals)} ${a.symbol}`),
  };
}

export type UnifiedTotals = {
  /** Networks holding something, the largest first (in dollars, then by amount where nothing is priced). */
  lines: NetworkLine[];
  totalUsd: number;
  /** Every amount left out of totalUsd for want of a price. */
  unpriced: string[];
  pending: boolean;
  /** How many assets across all networks: the headline's words when nothing is priced. */
  assetCount: number;
};

/**
 * The total across `group`, and each network's share, priced by `priceOf`.
 * Home (PortfolioView) prices every network the same way, feedUnitUsd with a
 * stock's live multiplier read from its own chain, so the total is the same
 * whichever network the wallet is on.
 */
export function unifiedTotals(
  group: readonly BalanceNetwork[],
  holdings: ReadonlyMap<NetworkKey, AssetHolding[]>,
  priceOf: (net: BalanceNetwork, asset: string) => UnitPrice
): UnifiedTotals {
  const lines: NetworkLine[] = [];
  for (const net of group) {
    const rows = (holdings.get(net.key) ?? []).filter((r) => r.amount > 0n);
    if (!rows.length) continue;
    const assets = rows.map((r) => {
      const p = priceOf(net, r.asset);
      const whole = Number(r.amount) / 10 ** r.decimals;
      return {
        ...r,
        usd: p.usd == null ? null : whole * p.usd,
        pending: p.usd == null && p.pending,
        text: `${displayAmount(r.amount, r.decimals)} ${r.symbol}`,
      };
    });
    const unpricedRows = assets
      .filter((a) => a.usd == null && !a.pending)
      .sort((a, b) => Number(b.amount) / 10 ** b.decimals - Number(a.amount) / 10 ** a.decimals);
    lines.push({
      key: net.key,
      name: networkName(net),
      chainId: net.chainId,
      family: net.family,
      assets,
      usd: assets.reduce((s, a) => s + (a.usd ?? 0), 0),
      unpriced: unpricedRows.map((a) => a.text),
      pending: assets.some((a) => a.pending),
    });
  }
  // dollars first, largest first; a network with nothing priced after them, by name
  lines.sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name));
  return {
    lines,
    totalUsd: lines.reduce((s, l) => s + l.usd, 0),
    unpriced: lines.flatMap((l) => l.unpriced),
    pending: lines.some((l) => l.pending),
    assetCount: lines.reduce((s, l) => s + l.assets.length, 0),
  };
}

/** Whether any private money sits on a network other than `shown`: the hero then reads across networks. */
export function moneyElsewhere(totals: Pick<UnifiedTotals, "lines">, shown: NetworkKey): boolean {
  return totals.lines.some((l) => l.key !== shown);
}

/**
 * How current a network's figure is on this device:
 *  - fresh: the network shown (its own sync runs now), one checked within
 *    `staleMs`, or one with no notes here whose payment board has been read
 *    (nothing to check: what was sent to your Gloam address has landed)
 *  - stale: checked here before, longer ago: refreshed quietly after the page paints
 *  - unchecked: never checked on this device. Its notes still count; the page
 *    names it and offers to check it, never on its own on page load
 */
export type CheckState = "fresh" | "stale" | "unchecked";

/** An hour: a check only asks the vault about this browser's notes, so it can run often. */
export const STALE_MS = 60 * 60_000;

export function checkStateOf(i: {
  shown: boolean;
  hasNotes: boolean;
  /** When a check (or the network's own sync) last finished here, ms; null for never. */
  checkedAt: number | null;
  /** This account's payment board there has been read here, or the network has none. */
  boardRead: boolean;
  now: number;
  staleMs?: number;
}): CheckState {
  if (i.shown) return "fresh";
  if (i.checkedAt != null && i.now - i.checkedAt < (i.staleMs ?? STALE_MS)) return "fresh";
  if (!i.hasNotes && i.boardRead) return "fresh";
  return i.checkedAt != null ? "stale" : "unchecked";
}

/** "Tempo", "Tempo and Base", "Tempo, Base and Ethereum". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
