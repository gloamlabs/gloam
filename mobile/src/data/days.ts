import type { Move } from '@/data/mock';
import { LINES } from '@/data/balanceLine';

/** One day of activity: when it started, how many payments, and how much moved, in dollars, whichever way. */
export type Day = { start: number; count: number; usd: number };

export const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** The last 36 days, today last. Counted by the calendar, so a day the clocks change is still one day. */
export function lastDays(moves: readonly Pick<Move, 'at' | 'usd' | 'hiddenAmount'>[], now = Date.now()): Day[] {
  const today = new Date(startOfDay(now));
  const days: Day[] = Array.from({ length: LINES }, (_, i) => ({ start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (LINES - 1 - i)).getTime(), count: 0, usd: 0 }));
  const at = new Map(days.map((d, i) => [d.start, i]));
  for (const m of moves) {
    const i = at.get(startOfDay(m.at));
    if (i === undefined) continue;
    days[i]!.count++;
    if (!m.hiddenAmount) days[i]!.usd += Math.abs(m.usd);
  }
  return days;
}

/** Each day's line: a tick for a quiet one, and never less than a clear step above it for a day with a payment, however small. */
export function dayHeights(days: readonly Day[], tall: number, tick = 4): number[] {
  const most = Math.max(0, ...days.map((d) => d.usd));
  return days.map((d) => (!d.count ? tick : Math.max(14, most > 0 ? tall * Math.sqrt(d.usd / most) : 14)));
}

/** The day with a payment nearest to line `i`: lines are closer together than a finger is wide. Null when there is none. */
export function nearestDay(days: readonly Day[], i: number): number | null {
  let best: number | null = null;
  days.forEach((d, k) => {
    if (d.count && (best === null || Math.abs(k - i) < Math.abs(best - i))) best = k;
  });
  return best;
}
