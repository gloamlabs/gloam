/**
 * The coins that can sit in a private balance besides cash, with their price now and over the
 * last seven days, for the Invest page. One read of CoinGecko for the same list whoever asks, so
 * it says nothing about what a wallet holds. Kept a few minutes; no price is ever made up.
 */
import { useEffect, useState } from 'react';

const COINS = [
  { symbol: 'ETH', name: 'Ethereum', id: 'ethereum' },
  { symbol: 'BNB', name: 'BNB', id: 'binancecoin' },
  { symbol: 'SOL', name: 'Solana', id: 'solana' },
  { symbol: 'HYPE', name: 'Hyperliquid', id: 'hyperliquid' },
  { symbol: 'ZEC', name: 'Zcash', id: 'zcash' },
] as const;

export type Market = { symbol: string; name: string; usd: number; /** Over the last day, as a fraction. */ day: number | null; /** Seven days of prices, oldest first. */ week: number[] };

const URL = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${COINS.map((c) => c.id).join(',')}&sparkline=true&price_change_percentage=24h`;
const FRESH_MS = 5 * 60_000;

const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function readMarkets(j: unknown): Market[] {
  if (!Array.isArray(j)) return [];
  return COINS.flatMap((c) => {
    const x = (j as { id?: unknown; current_price?: unknown; price_change_percentage_24h?: unknown; sparkline_in_7d?: { price?: unknown } }[]).find((r) => r?.id === c.id);
    if (!x || !good(x.current_price)) return [];
    const d = x.price_change_percentage_24h;
    const week = Array.isArray(x.sparkline_in_7d?.price) ? x.sparkline_in_7d.price.filter(good) : [];
    return [{ symbol: c.symbol, name: c.name, usd: x.current_price, day: typeof d === 'number' && Number.isFinite(d) ? d / 100 : null, week }];
  });
}

let last: { at: number; list: Market[] } | null = null;

/** Null while the first read is out; an empty list when prices can't be read. */
export function useMarkets(): Market[] | null {
  const [list, setList] = useState<Market[] | null>(last?.list ?? null);
  useEffect(() => {
    if (last && Date.now() - last.at < FRESH_MS) return;
    let live = true;
    fetch(URL, { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const next = readMarkets(j);
        if (next.length) last = { at: Date.now(), list: next };
        if (live) setList(last?.list ?? []);
      })
      .catch(() => live && setList(last?.list ?? []));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** Prices as the app's 36 lines: the lowest of them still stands, so a quiet week doesn't look like a crash. */
export function weekLines(week: readonly number[], n: number, tall: number): number[] {
  if (week.length < 2) return Array.from({ length: n }, () => 2);
  const picked = Array.from({ length: n }, (_, i) => week[Math.round((i / (n - 1)) * (week.length - 1))]!);
  const lo = Math.min(...picked);
  const hi = Math.max(...picked);
  return picked.map((v) => tall * (hi > lo ? 0.28 + 0.72 * ((v - lo) / (hi - lo)) : 0.6));
}

/** Every held coin's week, added up at what is held now. Null when one of them has no prices. */
export function heldWeek(held: readonly { symbol: string; usd: number }[], markets: readonly Market[]): number[] | null {
  const parts = held.map((h) => {
    const m = markets.find((x) => x.symbol === h.symbol);
    return m && m.week.length > 1 ? m.week.map((v) => (h.usd / m.usd) * v) : null;
  });
  if (!parts.length || parts.some((x) => !x)) return null;
  const n = Math.min(...parts.map((x) => x!.length));
  return Array.from({ length: n }, (_, i) => parts.reduce((t, x) => t + x![x!.length - n + i]!, 0));
}
