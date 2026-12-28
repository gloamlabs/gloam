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
  /** Prices couldn't be read for a while: this one is from `at`. */
  stale?: true;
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

/** Older than this and still not read again, a list says so. */
const OLD_MS = 15 * 60_000;
/** Older than this it isn't shown at all. */
const GONE_MS = 24 * HOUR;
const kept = (): Market[] => {
  const age = last ? Date.now() - last.at : GONE_MS;
  if (!last || age >= GONE_MS) return [];
  const { list, at } = last;
  return age < OLD_MS ? list : list.map((m) => ({ ...m, at: m.at ?? at, stale: true as const }));
};

type Shelf = { get: () => Promise<string | null>; set: (text: string) => Promise<unknown> };
let shelf: Shelf | null = null;
/** Keeps the list on the phone, so a page opens on the last prices while new ones are read. Answers with them. */
export async function keepMarkets(on: Shelf): Promise<Market[]> {
  if (!shelf) {
    shelf = on;
    try {
      const was = JSON.parse((await on.get()) ?? 'null') as { at?: unknown; list?: unknown } | null;
      const list = Array.isArray(was?.list) ? (was.list as Market[]).filter((m) => m && typeof m.symbol === 'string' && typeof m.name === 'string' && typeof m.id === 'string' && good(m.usd) && Array.isArray(m.week)) : [];
      if (!last && list.length && good(was?.at) && was.at <= Date.now()) last = { at: was.at, list };
    } catch {
      // Nothing kept, or nothing that can be read: the prices are read as if for the first time.
    }
  }
  return kept();
}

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
  if (next.length) {
    last = { at: Date.now(), list: mark ? [...next, { ...MARKED, usd: mark, day: null, week: [], at: null }] : next };
    void shelf?.set(JSON.stringify(last)).catch(() => {});
  }
  return kept();
}

/** The list, read again when it is over a minute old. A read that fails keeps the last one, whose prices say when they were. */
export function markets(): Promise<Market[]> {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.list);
  reading ??= readList()
    .catch(kept)
    .finally(() => {
      reading = null;
    });
  return reading;
}

export type Span = 'day' | 'week' | 'month' | 'year';
/** One stretch of time: what it opened and closed at, and how far it went. `at` is when it closed. */
export type Candle = { at: number; open: number; high: number; low: number; close: number };
/** `change`: from its first price to the one now, as a fraction. `none`: nobody publishes it, or it can't be read right now. */
export type Chart = { state: 'reading' } | { state: 'none' } | { state: 'ready'; candles: Candle[]; change: number | null; /** When its first price was, for a coin younger than the span. */ since: number | null };

const joined = (some: readonly Candle[]): Candle => ({ at: some[some.length - 1]!.at, open: some[0]!.open, high: Math.max(...some.map((c) => c.high)), low: Math.min(...some.map((c) => c.low)), close: some[some.length - 1]!.close });

/** Groups that sit next to each other and share a name, each as one candle. */
function grouped(all: readonly Candle[], name: (c: Candle, i: number) => number): Candle[] {
  const out: Candle[][] = [];
  let last: number | null = null;
  all.forEach((c, i) => {
    const k = name(c, i);
    if (k === last) out[out.length - 1]!.push(c);
    else out.push([c]);
    last = k;
  });
  return out.map(joined);
}

/** The week that comes with the list is a price an hour, up to the last one: four hours to a candle, until the real ones are read. */
export function weekCandles(m: Pick<Market, 'week' | 'at'>): Candle[] {
  const end = m.at ?? 0;
  const n = m.week.length;
  const hours = m.week.map((close, i) => {
    const open = m.week[Math.max(0, i - 1)]!;
    return { at: end - (n - 1 - i) * HOUR, open, close, high: Math.max(open, close), low: Math.min(open, close) };
  });
  return grouped(hours, (_, i) => Math.floor((n - 1 - i) / 4));
}

export function readCandles(j: unknown): Candle[] {
  if (!Array.isArray(j)) return [];
  return j.flatMap((r) => {
    if (!Array.isArray(r) || r.length < 5 || !r.slice(0, 5).every(good)) return [];
    const [at, open, high, low, close] = r as [number, number, number, number, number];
    return [{ at, open, close, high: Math.max(open, high, low, close), low: Math.min(open, high, low, close) }];
  });
}

const DAYS = { day: 1, week: 7, month: 30, year: 365 } as const;
/** How long a chart is kept before it is asked for again. The price now is added to it as it moves. */
export const KEEP = { day: 5 * 60_000, week: 15 * 60_000, month: HOUR, year: HOUR } as const;
const charts = new Map<string, { at: number; candles: Candle[] }>();

/** Empty when it can't be read and never was. */
export async function candlesOf(id: string, span: Span): Promise<Candle[]> {
  const key = `${id}:${span}`;
  const kept = charts.get(key);
  if (kept && Date.now() - kept.at < KEEP[span]) return kept.candles;
  try {
    const r = await fetch(`${API}/coins/${id}/ohlc?vs_currency=usd&days=${DAYS[span]}`, { headers: { Accept: 'application/json' } });
    const candles = readCandles(r.ok ? await r.json() : null);
    if (candles.length) charts.set(key, { at: Date.now(), candles });
    return candles.length ? candles : (kept?.candles ?? []);
  } catch {
    return kept?.candles ?? [];
  }
}

const DAY = 24 * HOUR;
/** More than this many and they are too thin to read. */
const MOST = 50;

/** What a span shows: its candles up to the price now, a month as a candle a day. The day's and the week's change are the list's own, so every page says the same. */
export function chartFrom(m: Pick<Market, 'usd' | 'day' | 'week' | 'at'>, span: Span, candles: readonly Candle[]): Chart {
  if (!candles.length) return { state: 'none' };
  const last = candles[candles.length - 1]!;
  const now = m.at !== null && m.at > last.at ? [{ at: m.at, open: last.close, close: m.usd, high: Math.max(last.close, m.usd), low: Math.min(last.close, m.usd) }] : [];
  const all = [...candles, ...now];
  // A candle that closes at midnight belongs to the day it closes.
  const shown = span === 'month' ? grouped(all, (c) => Math.floor((c.at - 1) / DAY)) : span === 'year' && all.length > MOST ? grouped(all, (_, i) => Math.floor((all.length - 1 - i) / 2)) : all;
  if (shown.length < 2) return { state: 'none' };
  const first = span === 'week' && m.week.length ? m.week[0]! : shown[0]!.open;
  const end = all[all.length - 1]!.at;
  return { state: 'ready', candles: shown, change: span === 'day' && m.day !== null ? m.day : m.usd / first - 1, since: end - candles[0]!.at < DAYS[span] * DAY * 0.85 ? candles[0]!.at : null };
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

/** Each of `n` lines against the one before it: 1 rose, -1 fell. */
export function ways(week: readonly number[], n: number): number[] {
  const picked = spread(week, n);
  return picked.map((v, i) => (i === 0 ? ((picked[1] ?? v) >= v ? 1 : -1) : v >= picked[i - 1]! ? 1 : -1));
}

/** How far it is now from where a week began, as a fraction. */
export const wentBy = (week: readonly number[] | null, now: number): number | null => (week && week.length > 1 ? now / week[0]! - 1 : null);
