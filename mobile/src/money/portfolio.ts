/**
 * How the coins in a private balance have done, for the Invest pages: what they were worth
 * over time, what prices did for them, how they are split, and what the ones bought here cost.
 *
 * Every figure comes from two things already on the phone: when each amount came in and went
 * out of the vaults (./balanceTrack), and past prices (./coinMarkets). What was paid is known
 * only for coins bought in this app, from its own record of the trade; coins that came in any
 * other way have no price paid, and that is said, never guessed.
 *
 * Checked by scripts/selftest-portfolio.mts.
 */
import { formatUnits } from 'viem';

import { change, type TrackPoint } from '@/data/balanceLine';
import { kindOf } from '@/data/cash';
import type { Move } from '@/data/mock';

import { networkOfNote } from './config';
import type { Candle, Market, Span } from './coinMarkets';
import type { TripPaid } from './farBuy';
import type { BackupNote } from './recovery';
import { tripCash } from './tripCash';

/** One buy (units above zero) or sale (below) of a coin made here, and the dollars it cost or brought in. */
export type Trade = { at: number; symbol: string; network: string; units: number; usd: number };

type Swapped = { fromAsset: string; fromWei: string; toAsset: string; toWei: string; refunded?: boolean; toWallet?: boolean; trip?: TripPaid };

/** What a buy paid for from another network cost there, the trip's fees and all. */
function paidThere(t: TripPaid | undefined): number | null {
  const cash = tripCash(t);
  return t && cash ? Number(formatUnits(BigInt(t.wei), cash.decimals)) : null;
}

/** The trades among the app's own swap records: dollars into a coin, or a coin into dollars. A swap that was refunded is not one. */
export function tradesOf(notes: readonly (BackupNote & { swapped?: Swapped })[]): Trade[] {
  const out: Trade[] = [];
  for (const n of notes) {
    if (!n?.swapped || n.swapped.refunded || !/^swap-\d+$/.test(n.id)) continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    const at = (a: string) => [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === a.toLowerCase());
    const from = at(n.swapped.fromAsset);
    const to = at(n.swapped.toAsset);
    if (!from || !to) continue;
    const dollar = (t: typeof from) => net.stables.some((s) => s.address.toLowerCase() === t.address.toLowerCase());
    try {
      const gave = Number(formatUnits(BigInt(n.swapped.fromWei), from.decimals));
      const got = Number(formatUnits(BigInt(n.swapped.toWei), to.decimals));
      if (!(gave > 0 && got > 0)) continue;
      if (dollar(from) && kindOf(to.symbol) === 'coins') out.push({ at: n.createdAt, symbol: to.symbol, network: net.name, units: got, usd: paidThere(n.swapped.trip) ?? gave });
      else if (dollar(to) && kindOf(from.symbol) === 'coins') out.push({ at: n.createdAt, symbol: from.symbol, network: net.name, units: -gave, usd: got });
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Coins sold from another network, or bought into one, by moving them across, as history has
 * them (./history foldTrips): a trade there, for the dollars that landed here or left here.
 */
export const tradedAcross = (moves: readonly Move[]): Trade[] =>
  moves.flatMap((m): Trade[] => {
    if (!m.across || !m.gave?.units || !m.gave.network) return [];
    if (kindOf(m.gave.symbol) === 'coins') return [{ at: m.at, symbol: m.gave.symbol, network: m.gave.network, units: -m.gave.units, usd: m.usd }];
    return m.units && m.symbol && m.network ? [{ at: m.at, symbol: m.symbol, network: m.network, units: m.units, usd: m.gave.units }] : [];
  });

/** The coins in accounts outside the vaults, as the same kind of record: what each payment there brought or took. */
export const coinTrack = (moves: readonly Move[]): TrackPoint[] =>
  moves.flatMap((m) => {
    if (!m.units || !m.symbol || !m.network || kindOf(m.symbol) !== 'coins' || m.state === 'arriving') return [];
    const way = Math.sign(change({ ...m, usd: 1, hiddenAmount: undefined }) ?? 0);
    if (!way) return [];
    const point = (units: number) => ({ at: m.at, usd: (way * m.usd * units) / m.units!, network: m.network!, symbol: m.symbol!, units: way * units });
    return m.beside ? [point(m.units), point(m.beside)] : [point(m.units)];
  });

export type Held = { symbol: string; usd: number; units: number | null };
type Price = { at: number; usd: number };
/** One amount of a coin in (above zero) or out of the private balance. */
type Step = { at: number; units: number };

const HOUR = 3_600_000;
const DAYS: Record<Span, number> = { day: 1, week: 7, month: 30, year: 365 };
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** The changes to one coin, oldest first. A payment that spends one amount and keeps the rest as another is one change: the difference. */
function stepsOf(track: readonly TrackPoint[], symbol: string): Step[] {
  const by = new Map<number, number>();
  for (const p of track) if (p.symbol === symbol && p.units !== undefined) by.set(p.at, (by.get(p.at) ?? 0) + p.units);
  return [...by].map(([at, units]) => ({ at, units })).sort((a, b) => a.at - b.at);
}

/** Whether the changes known here add up to what is held, so its past can be told. */
function told(steps: readonly Step[], units: number | null): boolean {
  if (units === null || !steps.length) return false;
  const sum = steps.reduce((t, s) => t + s.units, 0);
  return Math.abs(sum - units) <= Math.max(1e-6 * units, 1e-9);
}

/** The price at a moment: the last one read by then. A moment before the first has the first, unless it is far before it. */
function priceAt(prices: readonly Price[], at: number): number {
  let p = prices[0]!.usd;
  for (const x of prices) {
    if (x.at > at) break;
    p = x.usd;
  }
  return p;
}

/** A coin's prices over a span, oldest first and ending with the one now: the week's come with the list, the rest are its candles' closes. */
export function pricesOver(m: Pick<Market, 'usd' | 'week' | 'at'>, span: Span, candles: readonly Candle[] | null, now: number): Price[] {
  const end = { at: now, usd: m.usd };
  if (span === 'week' && m.week.length > 1) {
    const last = m.at ?? now;
    return [...m.week.map((usd, i) => ({ at: last - (m.week.length - 1 - i) * HOUR, usd })), end];
  }
  if (!candles?.length) return [];
  return [{ at: candles[0]!.at - 1, usd: candles[0]!.open }, ...candles.map((c) => ({ at: c.at, usd: c.close })), end];
}

export type Worth = {
  /** What everything was worth at `n` moments up to now, the last one being now. */
  line: number[];
  /** Each moment against the one before it, by prices alone: 1 rose, -1 fell, 0 neither. */
  ways: number[];
  /** What prices did to it over the span, in dollars: money added or taken out doesn't count. */
  gain: number;
  /** The same against what there was and what was added, as a fraction. Null when there was nothing. */
  change: number | null;
  /** Coins counted as held all along, since their past isn't known here. */
  asNow: string[];
  /** Coins counted at today's price, since nobody publishes their past ones. */
  flat: string[];
};

/** What the coins held now were worth through a span, and what prices did to them. */
export function worthOver(held: readonly Held[], track: readonly TrackPoint[], prices: ReadonlyMap<string, readonly Price[]>, span: Span, now: number, n: number): Worth {
  const start = now - DAYS[span] * 24 * HOUR;
  const at = Array.from({ length: n }, (_, i) => start + ((now - start) * i) / (n - 1));
  const line = at.map(() => 0);
  const by = at.map(() => 0);
  const out: Worth = { line, ways: [], gain: 0, change: null, asNow: [], flat: [] };
  let base = 0;
  const symbols = new Set([...held.map((h) => h.symbol), ...track.flatMap((p) => (p.symbol && kindOf(p.symbol) === 'coins' ? [p.symbol] : []))]);
  for (const symbol of symbols) {
    const h = held.find((x) => x.symbol === symbol);
    const steps = stepsOf(track, symbol);
    const known = told(steps, h ? h.units : 0);
    // Sold or sent away since: part of the past only when all of it is known.
    if (!h && !known) continue;
    const past = prices.get(symbol);
    if (!h && !past?.length) continue;
    const units = h ? h.units : 0;
    if (!past?.length || units === null) {
      out.flat.push(symbol);
      for (let i = 0; i < n; i++) line[i]! += h!.usd;
      base += h!.usd;
      continue;
    }
    if (!known) out.asNow.push(symbol);
    const had = (t: number) => (known ? Math.max(0, steps.reduce((s, x) => (x.at <= t ? s + x.units : s), 0)) : units);
    const end = h ? h.usd : 0;
    const worth = at.map((t, i) => (i === n - 1 ? end : had(t) * priceAt(past, t)));
    const began = worth[0]!;
    // Everything after the start, however fresh: a buy made seconds ago is money added, not a gain.
    const flows = known ? steps.filter((x) => x.at > start) : [];
    worth.forEach((v, i) => {
      line[i]! += v;
      if (i) by[i]! += v - worth[i - 1]! - flows.reduce((s, x) => (x.at > at[i - 1]! && (x.at <= at[i]! || i === n - 1) ? s + x.units * priceAt(past, x.at) : s), 0);
    });
    out.gain += end - began - flows.reduce((s, x) => s + x.units * priceAt(past, x.at), 0);
    base += began + flows.reduce((s, x) => s + Math.max(0, x.units) * priceAt(past, x.at), 0);
  }
  // Less than a hundredth of a percent of the whole is rounding, not a move.
  out.ways = by.map((v, i) => (Math.abs(v) <= 1e-4 * Math.max(line[i]!, line[i - 1] ?? 0) ? 0 : v > 0 ? 1 : -1));
  out.change = base > 0.005 ? out.gain / base : null;
  return out;
}

/** What is known of a coin bought here: how much of what is held was bought, what it cost, and how it stands. */
export type Cost = {
  /** Of what is held now, how much was bought here. */
  units: number;
  /** What that cost, in dollars. */
  paid: number;
  /** What it is worth now, and the difference. */
  now: number;
  gain: number;
  /** Held too, but not bought here: no price paid is known for it. */
  other: number;
};

/**
 * What the coins held now cost, by average price: a sale or a payment out takes its share of
 * everything held at that moment, bought here or not. Null when the coin's past isn't all known
 * (./balanceTrack), or none of what is held was bought here. `sold`: what sales here made or lost.
 */
export function costOf(symbol: string, held: Held | undefined, price: number, track: readonly TrackPoint[], trades: readonly Trade[]): { cost: Cost | null; sold: number | null } {
  const steps = stepsOf(track, symbol);
  const units = held ? held.units : 0;
  if (!told(steps, units)) return { cost: null, sold: null };
  const mine = trades.filter((t) => t.symbol === symbol);
  // The vault's record says when; the trade's own says what it cost. They are the same amount to the last digit.
  const used = new Set<Trade>();
  const raw = track.filter((p) => p.symbol === symbol && p.units !== undefined);
  const tradeAt = new Map<number, Trade[]>();
  for (const p of raw) {
    const t = mine.find((x) => !used.has(x) && near(x.units, p.units!));
    if (!t) continue;
    used.add(t);
    tradeAt.set(p.at, [...(tradeAt.get(p.at) ?? []), t]);
  }
  let bought = 0;
  let paid = 0;
  let other = 0;
  let sold: number | null = null;
  for (const s of steps) {
    let left = s.units;
    for (const t of tradeAt.get(s.at) ?? []) {
      left -= t.units;
      if (t.units > 0) {
        bought += t.units;
        paid += t.usd;
        continue;
      }
      const have = bought + other;
      const part = have > 0 ? Math.min(1, -t.units / have) : 0;
      if (bought > 0) sold = (sold ?? 0) + (t.usd * bought) / have - paid * part;
      bought -= bought * part;
      paid -= paid * part;
      other -= other * part;
    }
    if (left > 1e-12) other += left;
    else if (left < -1e-12 && bought + other > 0) {
      const part = Math.min(1, -left / (bought + other));
      bought -= bought * part;
      paid -= paid * part;
      other -= other * part;
    }
  }
  if (!held || bought <= 1e-9 * Math.max(1, held.units ?? 0) || paid <= 0) return { cost: null, sold };
  const worth = bought * price;
  return { cost: { units: bought, paid, now: worth, gain: worth - paid, other: other > 1e-6 * (bought + other) ? other : 0 }, sold };
}

/** Each coin's part of the whole, largest first, in whole percents that add up to 100. A part too small for one says 0. */
export function sharesOf(held: readonly { symbol: string; usd: number }[]): { symbol: string; percent: number }[] {
  const total = held.reduce((t, h) => t + h.usd, 0);
  if (!(total > 0)) return [];
  const exact = held.map((h) => ({ symbol: h.symbol, share: (h.usd / total) * 100 }));
  const out = exact.map((x) => ({ symbol: x.symbol, percent: Math.floor(x.share), rest: x.share - Math.floor(x.share) }));
  let missing = 100 - out.reduce((t, x) => t + x.percent, 0);
  for (const x of [...out].sort((a, b) => b.rest - a.rest)) {
    if (missing-- <= 0) break;
    x.percent += 1;
  }
  return out.map(({ symbol, percent }) => ({ symbol, percent })).sort((a, b) => b.percent - a.percent);
}
