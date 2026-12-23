/**
 * Where a Solana, Starknet or Stellar private account's 32-byte seed comes from
 * on the phone, the same derivations as gloam.trade (app/src/lib/solanaRings/gloamRoot,
 * app/src/lib/starknetPrivacy/account, app/src/lib/stellarPrivate/account,
 * @gloamtrade/sdk starknetInfo):
 *
 *  - a Gloam account's backup code: 16 random bytes made in the browser and shown
 *    once as 32 characters (Crockford base32 with a 4-byte check). Solana's code
 *    also rides in the recovery backup when that backup is keyed by a passkey.
 *  - a passkey's PRF output, which needs the passkey on gloam.trade (not yet on
 *    the phone).
 *
 * seed = HKDF-SHA256(root, salt per chain, `${kind}/account/${index}`). Never
 * change a salt or an info string: each one names every person's account.
 */
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';

export type RootKind = 'passkey' | 'code';
export type ChainKey = 'solana' | 'starknet' | 'stellar';
export const CHAIN_KEYS: readonly ChainKey[] = ['solana', 'starknet', 'stellar'];

const enc = new TextEncoder();
const SALT: Record<ChainKey, string> = {
  solana: 'gloam/solana-account/root/v1',
  starknet: 'gloam/starknet-account/root/v1',
  stellar: 'gloam/stellar-account/root/v1',
};

/** The 32-byte seed of private account `index` on `chain`, from a root. */
export function seedFromRoot(chain: ChainKey, root: Uint8Array, kind: RootKind, index = 0): Uint8Array {
  if (root.length < 16) throw new Error('That key is too short to open a private account.');
  if (!Number.isSafeInteger(index) || index < 0 || index > 1_000_000) throw new Error('Invalid account index.');
  return hkdf(sha256, root, enc.encode(SALT[chain]), enc.encode(`${kind}/account/${index}`), 32);
}

/** Bytes of secret in a backup code. */
export const CODE_SECRET_BYTES = 16;
const CODE_CHECK_BYTES = 4;
/** Crockford's base32: no I, L, O or U. */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Every chain's codes carry this check (the web makes Starknet's and Stellar's with Solana's backupCodeFor). */
const CHECK_PREFIX = enc.encode('gloam/solana-backup-code/v1:');

function codeCheck(secret: Uint8Array): Uint8Array {
  const input = new Uint8Array(CHECK_PREFIX.length + secret.length);
  input.set(CHECK_PREFIX);
  input.set(secret, CHECK_PREFIX.length);
  return sha256(input).slice(0, CODE_CHECK_BYTES);
}

/** The code for a secret, as gloam.trade shows it: eight groups of four. */
export function backupCodeFor(secret: Uint8Array): string {
  if (secret.length !== CODE_SECRET_BYTES) throw new Error('A backup code holds 16 bytes.');
  const bytes = new Uint8Array([...secret, ...codeCheck(secret)]);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g)!.join('-');
}

/**
 * The secret in a typed backup code, or null when it isn't one (a wrong length, a
 * character that isn't in a code, or a failed check: a typo). Spaces, dashes and
 * case don't matter; O reads as 0, I and L as 1.
 */
export function secretFromBackupCode(text: string): Uint8Array | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (clean.length !== 32) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of clean) {
    const v = B32.indexOf(c);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length !== CODE_SECRET_BYTES + CODE_CHECK_BYTES) return null;
  const secret = new Uint8Array(bytes.slice(0, CODE_SECRET_BYTES));
  const check = codeCheck(secret);
  return check.every((b, i) => b === bytes[CODE_SECRET_BYTES + i]) ? secret : null;
}

/** What a mistyped code says. */
export const BAD_CODE_TEXT = "That code doesn't check out. Check each group of four and try again.";

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SECRET_HEX = /^[0-9a-f]{32}$/;
export const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
export const toHex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');

/**
 * The Solana backup-code secrets a recovery backup carries (its `solana` list:
 * { owner: the Gloam account's Solana address, secret: hex }), malformed entries
 * left out, one per owner (the first, as the web keeps it).
 */
export function solanaCodesIn(payload: unknown): { owner: string; secret: string }[] {
  const list = (payload as { solana?: unknown } | null)?.solana;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: { owner: string; secret: string }[] = [];
  for (const e of list) {
    const owner = (e as { owner?: unknown })?.owner;
    const secret = (e as { secret?: unknown })?.secret;
    if (typeof owner !== 'string' || !SOLANA_ADDRESS.test(owner) || typeof secret !== 'string' || !SECRET_HEX.test(secret) || seen.has(owner)) continue;
    seen.add(owner);
    out.push({ owner, secret });
  }
  return out;
}

/** Starknet's or Stellar's as gloam.trade keeps them (lib/ownerCodes, under `starknet.codes` and `stellar.codes`): the Gloam wallet each is for, and its secret. Anything malformed is left out. */
export function ownerCodesIn(payload: unknown, chain: 'starknet' | 'stellar'): { owner: string; secret: string }[] {
  const list = (payload as Record<string, { codes?: unknown } | null | undefined> | null)?.[chain]?.codes;
  if (!Array.isArray(list)) return [];
  const out = new Map<string, string>();
  for (const e of list) {
    const owner = (e as { owner?: unknown })?.owner;
    const secret = (e as { secret?: unknown })?.secret;
    if (typeof owner === 'string' && /^0x[0-9a-f]{40}$/.test(owner) && typeof secret === 'string' && SECRET_HEX.test(secret) && !out.has(owner)) out.set(owner, secret);
  }
  return [...out].map(([owner, secret]) => ({ owner, secret }));
}
