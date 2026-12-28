/** How a price, and how far it moved, is written. */
import { usd } from '@/data/mock';

/** A coin worth cents needs more than two places to say anything. */
export function dollars(v: number): string {
  if (v > 0 && v < 1) return `$${v.toPrecision(3)}`;
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
}

const SIZES = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
] as const;
/** $192.6B, $5.9M, $160.1K: a size, not an amount anybody pays. */
export function big(v: number): string {
  const s = SIZES.find(([at]) => v >= at);
  return s ? `$${(v / s[0]).toFixed(1)}${s[1]}` : dollars(v);
}

export type Way = 'up' | 'down' | 'soft';
/** Up is green and down is red. What rounds to nothing is neither. */
export const wayOf = (d: number | null): Way => (d === null || Math.abs(d) < 0.0005 ? 'soft' : d > 0 ? 'up' : 'down');
/** Always with its sign, so the colour is never the only thing that says it. */
export const moved = (d: number | null): string => (d === null ? '' : wayOf(d) === 'soft' ? '0.0%' : `${d < 0 ? '−' : '+'}${Math.abs(d * 100).toFixed(1)}%`);
/** An amount gained or lost, always with its sign: +$4.10, −$0.52. */
export function signed(v: number): string {
  const { whole, cents } = usd(Math.abs(v));
  return `${v <= -0.005 ? '−' : v >= 0.005 ? '+' : ''}$${whole}.${cents}`;
}

/** What `d` came to in dollars, for a price that is `now`: to as many places as the price itself. */
export function movedBy(now: number, d: number): string {
  const by = Math.abs(now - now / (1 + d));
  const { whole, cents } = usd(by);
  const places = dollars(now).split('.')[1]?.length ?? 2;
  // A move too small for the price's own places still says how small it was, never $0.000.
  const small = by.toFixed(by > 0 && by < 0.5 * 10 ** -places ? Math.min(12, 1 - Math.floor(Math.log10(by)) - 1) : places);
  return `${d < 0 ? '−' : '+'}$${now < 1 ? small : `${whole}.${cents}`}`;
}
