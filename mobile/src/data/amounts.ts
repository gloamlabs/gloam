/**
 * How an amount of a coin is written, everywhere in the app: with commas, never as 6.26e+4.
 * These are for reading. An amount field keeps the plain figures (components/Keypad typedOf).
 *
 * Checked by scripts/selftest-amounts.mts.
 */
import { formatUnits } from 'viem';

import { kindOf } from './cash';

/** "20000.5" as "20,000.5". The figures after the point, and one still being typed ("20000."), stay as they are. */
export function commas(plain: string): string {
  const [whole = '', ...rest] = plain.split('.');
  return [whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','), ...rest].join('.');
}

/** A token amount to `places`, cut down, never rounded up, with no zeros left hanging. */
export function cut(v: bigint, decimals: number, places: number): string {
  const [whole = '0', frac = ''] = formatUnits(v, decimals).split('.');
  const kept = frac.slice(0, places).replace(/0+$/, '');
  return commas(kept ? `${whole}.${kept}` : whole);
}

/** Money has both its cents or none: 48.2 as 48.20. */
export const cents = (s: string): string => s.replace(/\.\d$/, (tenths) => `${tenths}0`);

/** Two places at most; dust shows as <0.01. */
export const two = (v: bigint, decimals: number): string => (v > 0n && v * 100n < 10n ** BigInt(decimals) ? '<0.01' : cut(v, decimals, 2));

/**
 * An amount of `symbol` held or traded: cash to the cent, any other coin to four figures
 * (0.01585 ETH, where two places would say 0.01). Cut down, never rounded up.
 */
export function ofCoin(v: bigint, decimals: number, symbol: string): string {
  if (kindOf(symbol) === 'cash') return cents(two(v, decimals));
  if (v <= 0n) return '0';
  return cut(v, decimals, Math.min(decimals, Math.max(0, 3 - Math.floor(Math.log10(Number(formatUnits(v, decimals)))))));
}

/** An amount about to be sent, as typed: every place an amount field takes, and never a zero for something. */
export function exact(v: bigint, decimals: number, symbol: string): string {
  const s = kindOf(symbol) === 'cash' ? cents(cut(v, decimals, 2)) : cut(v, decimals, 6);
  return s === '0' ? ofCoin(v, decimals, symbol) : s;
}

/** 0.5349, 12.05, 62,620: enough of a coin's amount to know it by. Cut down past a thousand, where the parts don't matter. */
export function coins(n: number): string {
  if (!(n > 0)) return '0';
  return n < 1000 ? n.toLocaleString('en-US', { maximumSignificantDigits: 4 }) : Math.floor(n).toLocaleString('en-US');
}

/** Dollars held or sent: $60, and $182.40 where there are cents. */
export function asCash(v: bigint, decimals: number): string {
  const s = two(v, decimals);
  return s.startsWith('<') ? '<$0.01' : `$${cents(s)}`;
}
