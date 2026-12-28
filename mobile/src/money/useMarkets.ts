/** The Invest pages' prices (./coinMarkets), kept fresh while one of them is open. */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { candlesOf, chartFrom, FRESH_MS, KEEP, lastMarkets, markets, weekCandles, type Candle, type Chart, type Market, type Span } from './coinMarkets';

/** A chart that couldn't be read is asked for again after this. */
const AGAIN_MS = 20_000;

/** Null while the first read is out; an empty list when prices can't be read. Read again every minute with the app in front, and on coming back to it. */
export function useMarkets(): Market[] | null {
  const [list, setList] = useState<Market[] | null>(lastMarkets);
  useEffect(() => {
    let live = true;
    const read = () => void markets().then((l) => live && setList(l));
    read();
    const t = setInterval(() => AppState.currentState === 'active' && read(), FRESH_MS + 1_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') read();
    });
    return () => {
      live = false;
      clearInterval(t);
      sub.remove();
    };
  }, []);
  return list;
}

/**
 * One coin's candles over a span, read while somebody looks at them and again as they age.
 * A week shows at once from the prices the list came with. What can't be read is tried again
 * every so often, since the page is still open.
 */
export function useChart(m: Market, span: Span): Chart {
  const [got, setGot] = useState<{ id: string; span: Span; candles: Candle[] } | null>(null);
  const known = m.week.length > 1;
  const id = m.id;
  useEffect(() => {
    if (!known) return;
    let live = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      void candlesOf(id, span).then((candles) => {
        if (!live) return;
        setGot({ id, span, candles });
        t = setTimeout(read, candles.length ? KEEP[span] + 1_000 : AGAIN_MS);
      });
    read();
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, span, known]);
  if (!known) return { state: 'none' };
  const mine = got?.id === id && got.span === span ? got.candles : null;
  if (span === 'week') return chartFrom(m, span, mine?.length ? mine : weekCandles(m));
  return mine ? chartFrom(m, span, mine) : { state: 'reading' };
}
