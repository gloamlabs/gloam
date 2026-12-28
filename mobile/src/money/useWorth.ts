/** What the coins held have been worth, for the Invest pages (./portfolio), with past prices read while somebody looks. */
import { useEffect, useMemo, useState } from 'react';

import { LINES, type TrackPoint } from '@/data/balanceLine';
import { kindOf } from '@/data/cash';

import { candlesOf, FRESH_MS, type Candle, type Market, type Span } from './coinMarkets';
import { pricesOver, worthOver, type Held, type Worth } from './portfolio';

/** Prices that couldn't be read are asked for again after this: the source takes a few reads at a time. */
const AGAIN_MS = 11_000;
/** This many misses in a row before the page says they can't be read. */
const MISSES = 2;

export type WorthNow = { state: 'reading' } | { state: 'none' } | { state: 'ready'; worth: Worth };

/** `none`: the prices can't be read right now. A week needs no more than the list the page already has; the rest are one read a coin, one after the other. */
export function useWorth(held: readonly Held[], track: readonly TrackPoint[] | null, list: readonly Market[] | null, span: Span): WorthNow {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), FRESH_MS);
    return () => clearInterval(t);
  }, []);

  const symbols = [...new Set([...held.map((h) => h.symbol), ...(track ?? []).flatMap((p) => (p.symbol && kindOf(p.symbol) === 'coins' ? [p.symbol] : []))])].sort();
  // Only the ones with past prices to ask for.
  const asked = span === 'week' ? '' : symbols.flatMap((s) => (list ?? []).filter((m) => m.symbol === s && m.week.length > 1).map((m) => `${s}=${m.id}`)).join('&');
  const key = `${span}:${asked}`;
  const [got, setGot] = useState<{ key: string; candles: Map<string, Candle[]>; whole: boolean; misses: number } | null>(null);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    let misses = 0;
    const read = async () => {
      const candles = new Map<string, Candle[]>();
      let whole = true;
      for (const pair of asked.split('&')) {
        const [symbol, id] = pair.split('=') as [string, string];
        const c = await candlesOf(id, span);
        if (!live) return;
        if (c.length) candles.set(symbol, c);
        // The ones already read are kept (./coinMarkets), so the next try asks only for the rest.
        else {
          whole = false;
          break;
        }
      }
      misses = whole ? 0 : misses + 1;
      setGot({ key, candles, whole, misses });
      if (!whole) t = setTimeout(() => void read(), AGAIN_MS);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [asked, key, span]);

  return useMemo((): WorthNow => {
    if (!list) return { state: 'reading' };
    const mine = got?.key === key ? got : null;
    if (!list.length) return { state: 'none' };
    if (asked && !mine?.whole) return { state: mine && mine.misses >= MISSES ? 'none' : 'reading' };
    const prices = new Map(list.map((m) => [m.symbol, pricesOver(m, span, mine?.candles.get(m.symbol) ?? null, now)]));
    return { state: 'ready', worth: worthOver(held, track ?? [], prices, span, now, LINES) };
  }, [list, got, key, asked, span, held, track, now]);
}
