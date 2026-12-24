/**
 * Claim links on Solana, Starknet and Stellar, as gloam.trade makes them: a one-time
 * private account whose key comes from 16 random bytes the link carries, so
 * whoever opens the link holds that account and moves what it holds into
 * their own.
 *
 *   Starknet  gloam.trade/c#sn=<base58>   (lib/starknetPrivacy/claimLink there)
 *   Solana    gloam.trade/c#sol=<base58>  (lib/solanaRings/claimLink there)
 *   Stellar   gloam.trade/c#xlm=<base58>  (lib/stellarPrivate/claimLink there)
 *
 * Either may be locked with a phrase (lib/claimLock there): scrypt (N 2^17,
 * r 8, p 1) over the phrase, salted with the chain's lock context and the
 * link's own salt, gives an AES-256-GCM key and nonce; the tag is 96 bits and
 * the link's head is bound to the seal. Opening it with its phrase gives the
 * unlocked link with the same secret.
 *
 * Stellar's bodies are its own: gloam.trade's code reads and opens them in the
 * chains engine (scripts/chains/stellar.ts), and only what one shows on its
 * face is read here. The other two: [0] version, [1] network, [2] token, [3..11] amount
 * (u64 little-endian, base units, for showing), then the secret (16 bytes) in
 * an unlocked link or the salt (16) and the sealed secret (28) in a locked one,
 * then an FNV-1a 32 check over everything before it.
 *   Starknet: versions 1 and 3 unlocked (the SDK reads and claims those), 2 and
 *   4 locked (3 and 4: the account's seed names its network). Networks 0
 *   mainnet, 1 sepolia, 2 devnet; token 0 is the first listed (USDC).
 *   Solana: version 1 unlocked, 2 locked. Networks 0 mainnet, 1 devnet; tokens
 *   0 SOL, 1 USDC, 2 USDT, 3 ZEC. The account's seed is HKDF-SHA256 over the
 *   secret, salt "gloam/solana-claim/v1", info "claim/<network>".
 *
 * Pure (no network, no storage): the chains engine uses it, and
 * scripts/selftest-claim-links.mts checks it against links gloam.trade made.
 */

import type { ChainKey } from './keys';

export const WRONG_PHRASE = 'Wrong phrase. Check it with the person who sent the link.';
export const MISTYPED_LINK = 'That link is cut short or mistyped. Ask the person who sent it for it again.';
export const NEWER_LINK = 'That link is from a newer Gloam. Open it on gloam.trade.';

/** The lock's cost. Changing it is a new link version: links already sent were locked with this. */
export const LOCK_SCRYPT = { N: 2 ** 17, r: 8, p: 1, dkLen: 44 } as const;
const SECRET_BYTES = 16;
const UNLOCKED_BYTES = 31;
const LOCKED_BYTES = 59;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// ------------------------------------------------------------------ shared

/** Base58 (Bitcoin's alphabet) to bytes, or null for anything that isn't. */
export function base58Bytes(s: string): Uint8Array | null {
  if (!s || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return null;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out: number[] = [];
  while (n > 0n) {
    out.push(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== '1') break;
    out.push(0);
  }
  return Uint8Array.from(out.reverse());
}

/** Bytes to base58 (Bitcoin's alphabet). */
export function base58Text(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const x of b) {
    if (x !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** FNV-1a 32, little-endian: a link's check. Not a secret and not a signature. */
export function fnv1a(bytes: Uint8Array): Uint8Array {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
}

const whole = (b: Uint8Array) => b.length > 4 && fnv1a(b.subarray(0, b.length - 4)).every((x, i) => x === b[b.length - 4 + i]);
const u64 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);

/** The phrase as it is locked and unlocked: NFKC, straight quotes, one space for any run, trimmed, lower case. */
export function lockPhrase(phrase: string): string {
  return String(phrase ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type Scrypt = (password: Uint8Array, salt: Uint8Array, opts: { N: number; r: number; p: number; dkLen: number }) => Promise<Uint8Array>;

/**
 * The secret a locked body seals, opened with `phrase` under `context` (the
 * chain's lock), or null when the phrase is wrong or the link was changed.
 * Throws only for an empty phrase. The phrase and the key are used here only.
 */
async function openSealed(bytes: Uint8Array, context: string, phrase: string, scrypt: Scrypt, subtle: SubtleCrypto): Promise<Uint8Array | null> {
  const tidy = lockPhrase(phrase);
  if (!tidy) throw new Error('Enter the phrase.');
  const enc = new TextEncoder();
  const head = bytes.slice(0, 27);
  const ctx = enc.encode(`${context}\n`);
  const salt = new Uint8Array(ctx.length + 16);
  salt.set(ctx);
  salt.set(head.subarray(11, 27), ctx.length);
  const out = await scrypt(enc.encode(tidy), salt, LOCK_SCRYPT);
  try {
    const key = await subtle.importKey('raw', out.slice(0, 32), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: out.slice(32, 44), additionalData: head, tagLength: 96 }, key, bytes.slice(27, 55)));
    return plain.length === SECRET_BYTES ? plain : null;
  } catch {
    return null;
  } finally {
    out.fill(0);
  }
}

// ------------------------------------------------------------------ Starknet

export const STARKNET_LINK = /#sn=([1-9A-HJ-NP-Za-km-z]+)/;
const STARKNET_LOCK = 'gloam/starknet-claim-lock/v2';
const STARKNET_NETWORKS = ['mainnet', 'sepolia', 'devnet'] as const;
export type StarknetLinkNetwork = (typeof STARKNET_NETWORKS)[number];

/** The base58 body of a Starknet claim link in `text`, or null. */
export function starknetLinkBody(text: string): string | null {
  const m = String(text ?? '').match(STARKNET_LINK);
  return m ? m[1]! : null;
}

export type LockedStarknetLink = { bytes: Uint8Array; network: StarknetLinkNetwork; token: number; amount: bigint; seed?: 2 };

/** A locked Starknet body: what it shows before its phrase opens it, or null when it isn't one. */
export function readLockedStarknetBody(body: string): LockedStarknetLink | null {
  const b = base58Bytes(body.trim());
  if (!b || b.length !== LOCKED_BYTES || (b[0] !== 2 && b[0] !== 4) || !whole(b)) return null;
  const network = STARKNET_NETWORKS[b[1]!];
  if (!network) return null;
  return { bytes: b, network, token: b[2]!, amount: u64(b, 3), ...(b[0] === 4 ? { seed: 2 as const } : {}) };
}

export type OpenedStarknetLink = { network: StarknetLinkNetwork; token: number; amount: bigint; secret: Uint8Array; seed?: 2 };

/** A locked Starknet link opened with `phrase`: its claim (for the SDK's starknetClaimBody), or null for a wrong phrase. */
export async function openLockedStarknetLink(body: string, phrase: string, scrypt: Scrypt, subtle: SubtleCrypto): Promise<OpenedStarknetLink | null> {
  const locked = readLockedStarknetBody(body);
  if (!locked) throw new Error(MISTYPED_LINK);
  const secret = await openSealed(locked.bytes, STARKNET_LOCK, phrase, scrypt, subtle);
  if (!secret) return null;
  return { network: locked.network, token: locked.token, amount: locked.amount, secret, ...(locked.seed ? { seed: locked.seed } : {}) };
}

// ------------------------------------------------------------------ Solana

/** "sol=" with no letter or digit before it (so never "solreq="), then the body. */
export const SOLANA_LINK = /(?:^|[^A-Za-z0-9])sol=([1-9A-HJ-NP-Za-km-z]{20,80})/;
const SOLANA_LOCK = 'gloam/solana-claim-lock/v2';
const SOLANA_NETWORKS = ['mainnet', 'devnet'] as const;
export type SolanaLinkNetwork = (typeof SOLANA_NETWORKS)[number];
/** Token codes in a link. Never renumbered: links already sent carry them. */
const SOLANA_TOKENS = ['sol', 'usdc', 'usdt', 'zec'] as const;

/** The base58 body of a Solana claim link in `text`, or null. */
export function solanaLinkBody(text: string): string | null {
  const m = String(text ?? '').match(SOLANA_LINK);
  return m ? m[1]! : null;
}

export type SolanaLinkHead = { network: SolanaLinkNetwork; asset: string; amount: bigint };
export type SolanaLinkRead =
  | ({ kind: 'open'; secret: Uint8Array } & SolanaLinkHead)
  | ({ kind: 'locked'; bytes: Uint8Array } & SolanaLinkHead)
  | { kind: 'damaged' | 'newer' };

function solanaHead(b: Uint8Array): SolanaLinkHead | 'damaged' | 'newer' {
  const network = SOLANA_NETWORKS[b[1]!];
  const asset = SOLANA_TOKENS[b[2]!];
  if (!network || !asset) return 'newer';
  const amount = u64(b, 3);
  return amount === 0n ? 'damaged' : { network, asset, amount };
}

/** A Solana link body: unlocked (with its secret), locked (what it shows), cut or mistyped, or from a newer Gloam. */
export function readSolanaBody(body: string): SolanaLinkRead {
  const b = base58Bytes(body.trim());
  if (!b) return { kind: 'damaged' };
  if (b.length === LOCKED_BYTES && b[0] === 2) {
    if (!whole(b)) return { kind: 'damaged' };
    const h = solanaHead(b);
    return typeof h === 'string' ? { kind: h } : { kind: 'locked', bytes: b, ...h };
  }
  if (b.length !== UNLOCKED_BYTES) return { kind: whole(b) && b[0]! > 2 ? 'newer' : 'damaged' };
  if (!whole(b)) return { kind: 'damaged' };
  if (b[0] !== 1) return { kind: b[0]! > 2 ? 'newer' : 'damaged' };
  const h = solanaHead(b);
  return typeof h === 'string' ? { kind: h } : { kind: 'open', secret: b.slice(11, 27), ...h };
}

/** An unlocked Solana body (version 1) for a claim. */
export function solanaBody(c: SolanaLinkHead & { secret: Uint8Array }): string {
  const token = SOLANA_TOKENS.indexOf(c.asset as (typeof SOLANA_TOKENS)[number]);
  if (token < 0 || c.secret.length !== SECRET_BYTES || c.amount <= 0n) throw new Error(MISTYPED_LINK);
  const b = new Uint8Array(UNLOCKED_BYTES);
  b[0] = 1;
  b[1] = SOLANA_NETWORKS.indexOf(c.network);
  b[2] = token;
  new DataView(b.buffer).setBigUint64(3, c.amount, true);
  b.set(c.secret, 11);
  b.set(fnv1a(b.subarray(0, 27)), 27);
  return base58Text(b);
}

/** A locked Solana link opened with `phrase`: the unlocked body, or null for a wrong phrase. */
export async function openLockedSolanaLink(body: string, phrase: string, scrypt: Scrypt, subtle: SubtleCrypto): Promise<string | null> {
  const r = readSolanaBody(body);
  if (r.kind !== 'locked') throw new Error(r.kind === 'newer' ? NEWER_LINK : MISTYPED_LINK);
  const secret = await openSealed(r.bytes, SOLANA_LOCK, phrase, scrypt, subtle);
  if (!secret) return null;
  try {
    return solanaBody({ network: r.network, asset: r.asset, amount: r.amount, secret });
  } finally {
    secret.fill(0);
  }
}

/** The 32-byte Ed25519 seed of a Solana link's one-time account. */
export async function solanaClaimSeed(secret: Uint8Array, network: SolanaLinkNetwork, subtle: SubtleCrypto): Promise<Uint8Array> {
  if (secret.length !== SECRET_BYTES) throw new Error('A claim secret is 16 bytes.');
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', secret.slice(), 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('gloam/solana-claim/v1'), info: enc.encode(`claim/${network}`) }, key, 256);
  return new Uint8Array(bits);
}

// ------------------------------------------------------------------ Stellar

const STELLAR_LINK = /#xlm=([1-9A-HJ-NP-Za-km-z]{16,200})/;
/** Version 1 unlocked, 2 locked; the head of both is [0] version, [1] network, [2] token (0, USDC), [3..7] vault, [7..15] amount. */
const STELLAR_BYTES: Readonly<Record<number, number>> = { 1: 35, 2: 63 };

/** The base58 body of a Stellar claim link in `text`, or null. */
export function stellarLinkBody(text: string): string | null {
  const m = String(text ?? '').match(STELLAR_LINK);
  return m ? m[1]! : null;
}

function stellarHead(body: string): { asset: string; amount: bigint; locked: boolean } | null {
  const b = base58Bytes(body);
  // Its check covers the link's own name too, so another network's body never reads as one.
  if (!b || b.length !== STELLAR_BYTES[b[0]!] || b[1] !== 0 || b[2] !== 0) return null;
  const named = new Uint8Array(3 + b.length - 4);
  named.set(new TextEncoder().encode('xlm'));
  named.set(b.subarray(0, b.length - 4), 3);
  if (!fnv1a(named).every((x, i) => x === b[b.length - 4 + i])) return null;
  const amount = u64(b, 7);
  return amount === 0n ? null : { asset: 'usdc', amount, locked: b[0] === 2 };
}

// ------------------------------------------------------------------ any of them

/** Which chain's claim link `text` holds (a link, or a message with one in it), and its body. */
export function claimLinkIn(text: string): { chain: ChainKey; body: string } | null {
  const xlm = stellarLinkBody(text);
  if (xlm) return { chain: 'stellar', body: xlm };
  const sn = starknetLinkBody(text);
  if (sn) return { chain: 'starknet', body: sn };
  const sol = solanaLinkBody(text);
  return sol ? { chain: 'solana', body: sol } : null;
}

/** Starknet tokens as a link numbers them. */
const STARKNET_TOKENS = ['usdc'] as const;

/**
 * What a Solana, Starknet or Stellar link says on its face, read here at once: its token
 * and what it was made for, before its account is looked at. Null for anything
 * cut, changed, newer, or not on mainnet; reading the link says why.
 */
export function claimLinkHead(text: string): { asset: string; amount: bigint; locked: boolean } | null {
  const found = claimLinkIn(text);
  if (!found) return null;
  if (found.chain === 'stellar') return stellarHead(found.body);
  if (found.chain === 'solana') {
    const r = readSolanaBody(found.body);
    return (r.kind === 'open' || r.kind === 'locked') && r.network === 'mainnet' ? { asset: r.asset, amount: r.amount, locked: r.kind === 'locked' } : null;
  }
  const b = base58Bytes(found.body);
  if (!b || !whole(b) || STARKNET_NETWORKS[b[1]!] !== 'mainnet') return null;
  const locked = b.length === LOCKED_BYTES && (b[0] === 2 || b[0] === 4);
  const open = b.length === UNLOCKED_BYTES && (b[0] === 1 || b[0] === 3);
  const asset = STARKNET_TOKENS[b[2]!];
  return (locked || open) && asset ? { asset, amount: u64(b, 3), locked } : null;
}
