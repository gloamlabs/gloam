/** Cash-out fee, the same as gloam.trade (CASH_OUT_FEE_BPS = 50). Private payments between people are free. */
export const CASH_OUT_FEE_BPS = 50;
export const CASH_OUT_FEE_PERCENT = '0.5%';

export function cashOutFee(usd: number): number {
  return Math.round(usd * CASH_OUT_FEE_BPS) / 10_000;
}

/*
 * Yields: the vault's fee is taken on the way in and again on the way out, so lending has
 * to run a while before it is worth doing. These say how long, and what is left after both.
 */

/** What `usd` lent at `yearly` comes back as after `years`, both fees taken. */
export function backAfter(usd: number, yearly: number, years: number, feeBps = CASH_OUT_FEE_BPS): number {
  const keep = 1 - feeBps / 10_000;
  return usd * keep * Math.pow(1 + yearly, years) * keep;
}

/** Days until what it earned has paid for both fees. Null when it never does. */
export function daysToCover(yearly: number, feeBps = CASH_OUT_FEE_BPS): number | null {
  if (!(yearly > 0) || feeBps >= 10_000) return null;
  return Math.ceil((-2 * Math.log(1 - feeBps / 10_000) * 365) / Math.log(1 + yearly));
}
