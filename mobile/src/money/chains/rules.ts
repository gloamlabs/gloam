/**
 * The rules a payment or cash out from a private account on its own chain
 * follows, shared by the app (what the review shows) and the chains engine
 * (scripts/chains/entry.mjs, what is sent), so the two can't disagree. Plain
 * TypeScript, no React Native and no SDK. Checked by
 * scripts/selftest-chain-send.mts.
 */

import { shortTag } from '../tag';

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

/** Whether two addresses are the same account: a Starknet one can be written with or without its leading zeros. */
export const sameAccount = (chain: string, a: string, b: string) => (chain === 'starknet' ? sameFelt(a, b) : a === b);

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

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Whether `v` is a whole Stellar account address: G, its 32-byte key, and the check at its end (CRC-16 XModem), so a mistyped one is caught before anything is asked. */
export function isStellarAddress(v: string): boolean {
  if (!/^G[A-Z2-7]{55}$/.test(v)) return false;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of v) {
    value = ((value << 5) | B32.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) bytes.push((value >>> (bits -= 8)) & 0xff);
  }
  let crc = 0;
  for (const b of bytes.slice(0, 33)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return bytes.length === 35 && bytes[33] === (crc & 0xff) && bytes[34] === crc >>> 8;
}

/** Why `v` can't be a Stellar address to cash out to, or null when it can. Whether the account can take USDC is the network's to say (stellar.destination). */
export function stellarAddressProblem(v: string): string | null {
  const t = v.trim();
  if (!t) return 'Enter an address';
  if (/^0x/i.test(t)) return "That's an EVM address, not a Stellar one";
  if (/^gst?1\./.test(t)) return "That's a private address. Use Send to pay it";
  if (/^M[A-Z2-7]{68}$/.test(t)) return "Addresses that start with M don't work here. Use one that starts with G";
  return isStellarAddress(t) ? null : 'Not a Stellar address';
}

/** A Gloam private address on Stellar: a P-256 point and an ML-KEM key, then a check that names its vault (gloam.trade's stellarPrivate/keys). Long, so it is copied or scanned, never typed. */
export const STELLAR_PRIVATE = /^gs1\.[\w-]{1666}\.[0-9a-f]{12}$/;

/** Why `v` can't be a private address to pay on Stellar, or null when it can. The engine checks its check and its keys too. */
export function stellarPrivateProblem(v: string, own?: string): string | null {
  const t = v.trim();
  if (!t) return 'Enter an address';
  if (/^G[A-Z2-7]{55}$/.test(t)) return "That's a public Stellar address. Ask for their private one, or use Cash out";
  if (t.startsWith('gst1.')) return "That's a testnet address";
  if (!STELLAR_PRIVATE.test(t)) return t.startsWith('gs1.') ? "That isn't the whole address. Ask them to copy it again" : 'Not a private address on Stellar';
  if (own && t === own) return "That's your own private address";
  return null;
}

/** An address cut to its ends. A Gloam address by what tells it apart (../tag). A private one on Stellar keeps the gs1. they all start with, then the ends that tell it apart. */
export const shortAddress = (a: string) => (/^gloamr[0-9]+\./.test(a) ? shortTag(a) : /^gst?1\./.test(a) ? `${a.slice(0, a.indexOf('.') + 7)}…${a.slice(-6)}` : a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** What the Stellar vault keeps of a cash out of `amount`, rounded down as it does (gloam.trade's cashOutFee). */
export function stellarCashOutSplit(amount: bigint, feeBps: number): { out: bigint; fee: bigint } {
  const fee = (amount * BigInt(feeBps)) / 10_000n;
  return { out: amount - fee, fee };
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
