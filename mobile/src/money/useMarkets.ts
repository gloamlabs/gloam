/** The Invest pages' prices (./coinMarkets), kept fresh while one of them is open. */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { chartFrom, chartOf, FRESH_MS, lastMarkets, markets, weekPoints, type Chart, type Market, type Point, type Span } from './coinMarkets';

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

/** One coin's prices over a span. The week needs no read of its own; the others are read when somebody picks them. */
export function useChart(m: Market, span: Span): Chart {
  const [got, setGot] = useState<{ id: string; span: Span; points: Point[] } | null>(null);
  const known = m.week.length > 1;
  const id = m.id;
  useEffect(() => {
    if (span === 'week' || !known) return;
    let live = true;
    void chartOf(id, span).then((points) => live && setGot({ id, span, points }));
    return () => {
      live = false;
    };
  }, [id, span, known]);
  if (!known) return { state: 'none' };
  if (span === 'week') return chartFrom(m, span, weekPoints(m));
  if (got?.id !== id || got.span !== span) return { state: 'reading' };
  return chartFrom(m, span, got.points);
}
