/**
 * The rules a payment or cash out from a Solana or Starknet private account
 * follows, shared by the app (what the review shows) and the chains engine
 * (scripts/chains/entry.mjs, what is sent), so the two can't disagree. Plain
 * TypeScript, no React Native and no SDK. Checked by
 * scripts/selftest-chain-send.mts.
 */

/**
 * Gloam's Solana treasury, where the cash-out fee goes: gloam.trade's
 * GLOAM_SOLANA_TREASURY (app/src/lib/solanaRings/cashOutFee.ts), a public
 * address written here so anyone can check it.
 */
export const SOLANA_TREASURY = 'HzBmGsdh5WkKDg2ZAgn6yW9pyXR3qbUHNLL2Jb1F1gA8';

/** Gloam's cash-out fee, the same 0.5% as every vault (gloam.trade's CASH_OUT_FEE_BPS). */
export const CASH_OUT_FEE_BPS = 50;

/**
 * How a Solana cash out of `amount` (base units) is split, as gloam.trade
 * splits it (cashOutSplit): `out` to the address, `fee` to the treasury,
 * rounded down. No fee when it rounds to nothing or the cash out goes to the
 * treasury itself.
 */
export function solanaCashOutSplit(amount: bigint, to: string): { out: bigint; fee: bigint } {
  if (amount <= 0n || to === SOLANA_TREASURY) return { out: amount, fee: 0n };
  const fee = (amount * BigInt(CASH_OUT_FEE_BPS)) / 10_000n;
  return fee > 0n && fee < amount ? { out: amount - fee, fee } : { out: amount, fee: 0n };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Why `v` can't be a Solana address, or null when it can. */
export function solanaAddressProblem(v: string, own?: string): string | null {
  const t = v.trim();
  if (!t) return 'Enter an address';
  if (/^0x/i.test(t)) return "That's an EVM address, not a Solana one";
  if (!BASE58.test(t)) return 'Not a Solana address';
  if (own && t === own) return "That's this private account itself";
  return null;
}

/** The Starknet privacy pool and the tokens Gloam lists there (mainnet): contracts, never someone's account. */
export const STARKNET_CONTRACTS: readonly string[] = [
  '0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a', // pool (STARKNET_MAINNET_POOL)
  '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb', // USDC
];

const sameFelt = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

/**
 * Why `v` can't be a Starknet account to pay or cash out to, or null when it
 * can, as gloam.trade checks it (StarknetVault, actions.ts and the relay): an
 * address that fits in 20 bytes is an EVM address, and the money would be lost
 * there; the pool and a listed token are contracts no one can move money from.
 */
export function starknetAddressProblem(v: string, own?: string): string | null {
  const t = v.trim();
  if (!t) return 'Enter an address';
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(t)) return 'Not a Starknet address';
  const n = BigInt(t);
  if (n > 0n && n < 1n << 160n) return "That's an EVM address, not a Starknet one";
  if (n === 0n || n >= 1n << 251n) return 'Not a Starknet address';
  if (STARKNET_CONTRACTS.some((c) => sameFelt(c, t))) return "That's a contract, not an account";
  if (own && sameFelt(own, t)) return "That's your own account";
  return null;
}

/** `text` ("12.5") as base units with `decimals` places, or null when it isn't an amount (or has too many places). */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return null;
  const [whole = '', frac = ''] = t.split('.');
  if (frac.length > decimals) return null;
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac || '').padEnd(decimals, '0') || '0');
}

/** Base units as a short decimal: two places for dollars, up to six for the rest, no trailing zeros past two. */
export function unitsText(units: bigint, decimals: number, stable: boolean): string {
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const keep = stable ? Math.min(2, decimals) : Math.min(6, decimals);
  const frac = ((units % scale) * 10n ** BigInt(keep)) / scale;
  let f = frac.toString().padStart(keep, '0');
  if (!stable) f = f.replace(/0+$/, '').padEnd(2, '0');
  return `${whole.toLocaleString('en-US')}.${f}`;
}

/** Base units in full, for an amount field ("12.5", "0.000001"): every place it has, no trailing zeros. */
export function unitsInput(units: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = (units / scale).toString();
  const frac = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}
