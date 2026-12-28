/**
 * The coins that can sit in a private balance besides cash: what one costs now, how it moved
 * and what there is to know of it, for the Invest pages (./useMarkets keeps them fresh).
 * One read of CoinGecko for the same list whoever asks, so it says nothing about what a wallet
 * holds; a longer chart is asked for one coin, when somebody looks at it. No price is ever made
 * up: what can't be read is left out.
 *
 * Checked by scripts/selftest-coin-markets.mts.
 */
import { usdPrices } from './prices';

/** `held`: only shown to whoever holds it. */
const COINS: readonly { symbol: string; name: string; id: string; held?: true }[] = [
  { symbol: 'ETH', name: 'Ethereum', id: 'ethereum' },
  { symbol: 'BNB', name: 'BNB', id: 'binancecoin' },
  { symbol: 'SOL', name: 'Solana', id: 'solana' },
  { symbol: 'HYPE', name: 'Hyperliquid', id: 'hyperliquid' },
  { symbol: 'ZEC', name: 'Zcash', id: 'zcash' },
  { symbol: 'GLOAM', name: 'Gloam', id: 'gloam' },
  { symbol: 'KNTQ', name: 'Kinetiq', id: 'kinetiq', held: true },
];
/** Has a price (gloam.trade's own mark, ./prices) and no past prices anybody publishes. */
const MARKED = { symbol: 'CLOAK', name: 'Cloak', id: 'mark:0x5ded55d1b995088658fd9cd7c4df7d7005a8d877', held: true } as const;

export type Market = {
  symbol: string;
  name: string;
  id: string;
  usd: number;
  /** Over the last day, as a fraction. */
  day: number | null;
  /** Seven days of prices, oldest first. */
  week: number[];
  /** When this price was, in ms. */
  at: number | null;
  /** Not for the list of prices: only whoever holds it sees it. */
  held?: true;
  high?: number;
  low?: number;
  /** All of it that exists, at this price. */
  worth?: number;
  /** Changed hands in the last day. */
  traded?: number;
  top?: { usd: number; at: number };
};

const API = 'https://api.coingecko.com/api/v3';
const LIST = `${API}/coins/markets?vs_currency=usd&ids=${COINS.map((c) => c.id).join(',')}&sparkline=true&price_change_percentage=24h`;
export const FRESH_MS = 60_000;
const HOUR = 3_600_000;

const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const when = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

export function readMarkets(j: unknown): Market[] {
  if (!Array.isArray(j)) return [];
  return COINS.flatMap((c) => {
    const x = (j as Record<string, unknown>[]).find((r) => r?.id === c.id);
    if (!x || !good(x.current_price)) return [];
    const d = x.price_change_percentage_24h;
    const line = (x.sparkline_in_7d as { price?: unknown } | null | undefined)?.price;
    const top = when(x.ath_date);
    return [
      {
        symbol: c.symbol,
        name: c.name,
        id: c.id,
        usd: x.current_price,
        day: typeof d === 'number' && Number.isFinite(d) ? d / 100 : null,
        week: Array.isArray(line) ? line.filter(good) : [],
        at: when(x.last_updated),
        ...(c.held ? { held: true as const } : {}),
        ...(good(x.high_24h) ? { high: x.high_24h } : {}),
        ...(good(x.low_24h) ? { low: x.low_24h } : {}),
        ...(good(x.market_cap) ? { worth: x.market_cap } : {}),
        ...(good(x.total_volume) ? { traded: x.total_volume } : {}),
        ...(good(x.ath) && top !== null ? { top: { usd: x.ath, at: top } } : {}),
      },
    ];
  });
}

let last: { at: number; list: Market[] } | null = null;
let reading: Promise<Market[]> | null = null;
/** The last list read, however old. */
export const lastMarkets = (): Market[] | null => last?.list ?? null;

async function readList(): Promise<Market[]> {
  const [j, marks] = await Promise.all([
    fetch(LIST, { headers: { Accept: 'application/json' } }).then(
      (r) => (r.ok ? (r.json() as Promise<unknown>) : null),
      () => null,
    ),
    usdPrices([MARKED.id]).catch((): Record<string, number> => ({})),
  ]);
  const next = readMarkets(j);
  const mark = marks[MARKED.id];
  if (next.length) last = { at: Date.now(), list: mark ? [...next, { ...MARKED, usd: mark, day: null, week: [], at: null }] : next };
  return last?.list ?? [];
}

/** The list, read again when it is over a minute old. A read that fails keeps the last one, whose prices say when they were. */
export function markets(): Promise<Market[]> {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.list);
  reading ??= readList()
    .catch(() => last?.list ?? [])
    .finally(() => {
      reading = null;
    });
  return reading;
}

export type Span = 'day' | 'week' | 'month' | 'year';
export type Point = { at: number; usd: number };
/** `change`: from its first price to the one now, as a fraction. `none`: nobody publishes it, or it can't be read right now. */
export type Chart = { state: 'reading' } | { state: 'none' } | { state: 'ready'; points: Point[]; change: number | null };

/** The week comes with the list, a price an hour up to the last one. */
export function weekPoints(m: Pick<Market, 'week' | 'at'>): Point[] {
  const end = m.at ?? 0;
  return m.week.map((usd, i) => ({ usd, at: end - (m.week.length - 1 - i) * HOUR }));
}

export function readChart(j: unknown): Point[] {
  const rows = (j as { prices?: unknown } | null)?.prices;
  return Array.isArray(rows) ? rows.flatMap((r) => (Array.isArray(r) && good(r[0]) && good(r[1]) ? [{ at: r[0], usd: r[1] }] : [])) : [];
}

/** A year is a price a day, and its last month is the month's chart: one read serves both. */
const DAYS = { day: 1, month: 365, year: 365 } as const;
const KEEP = { day: 5 * 60_000, month: HOUR, year: HOUR } as const;
const charts = new Map<string, { at: number; points: Point[] }>();

/** Empty when it can't be read and never was. */
export async function chartOf(id: string, span: Exclude<Span, 'week'>): Promise<Point[]> {
  const key = `${id}:${DAYS[span]}`;
  const kept = charts.get(key);
  if (kept && Date.now() - kept.at < KEEP[span]) return kept.points;
  try {
    const r = await fetch(`${API}/coins/${id}/market_chart?vs_currency=usd&days=${DAYS[span]}`, { headers: { Accept: 'application/json' } });
    const points = readChart(r.ok ? await r.json() : null);
    if (points.length) charts.set(key, { at: Date.now(), points });
    return points.length ? points : (kept?.points ?? []);
  } catch {
    return kept?.points ?? [];
  }
}

/** What a span shows: its own change where the list has it, or from its first price to the one now. */
export function chartFrom(m: Pick<Market, 'usd' | 'day'>, span: Span, points: Point[]): Chart {
  const shown = span === 'month' ? points.slice(-31) : points;
  if (shown.length < 2) return { state: 'none' };
  return { state: 'ready', points: shown, change: span === 'day' && m.day !== null ? m.day : m.usd / shown[0]!.usd - 1 };
}

/** `n` of them, evenly through the span, the first and the last always there. Each a real price, never one in between. */
export const spread = <P>(points: readonly P[], n: number): P[] => (points.length ? Array.from({ length: n }, (_, i) => points[Math.round((i / (n - 1)) * (points.length - 1))]!) : []);

/** Prices as the app's 36 lines: the lowest of them still stands, so a quiet week doesn't look like a crash. */
export function weekLines(week: readonly number[], n: number, tall: number): number[] {
  if (week.length < 2) return Array.from({ length: n }, () => 2);
  const picked = spread(week, n);
  const lo = Math.min(...picked);
  const hi = Math.max(...picked);
  return picked.map((v) => tall * (hi > lo ? 0.28 + 0.72 * ((v - lo) / (hi - lo)) : 0.6));
}

/** Every held coin's week, added up at what is held now. Null when one of them has no prices. */
export function heldWeek(held: readonly { symbol: string; usd: number }[], list: readonly Market[]): number[] | null {
  const parts = held.map((h) => {
    const m = list.find((x) => x.symbol === h.symbol);
    return m && m.week.length > 1 ? m.week.map((v) => (h.usd / m.usd) * v) : null;
  });
  if (!parts.length || parts.some((x) => !x)) return null;
  const n = Math.min(...parts.map((x) => x!.length));
  return Array.from({ length: n }, (_, i) => parts.reduce((t, x) => t + x![x!.length - n + i]!, 0));
}
/** How far a week went, first to last, as a fraction. */
export const wentBy = (week: readonly number[] | null): number | null => (week && week.length > 1 ? week[week.length - 1]! / week[0]! - 1 : null);
