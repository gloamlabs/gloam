/**
 * Moves sent from this phone's Solana and Starknet private accounts
 * (flows/ChainSendFlow), and claim links claimed into them
 * (flows/ChainClaimFlow), written down when they land: what the review showed,
 * where it went, its transaction and when this phone saw it land. Neither
 * network's history says who a move went to or what it cost, and neither says
 * when it happened (a block's time would be asked of Gloam's node proxy, which
 * would tie this phone to its private payments). A Solana account's history
 * rows (./history) are placed by the slot clock (./solanaClock) instead; a
 * move written down here keeps its own row in their place.
 *
 * Kept on this phone only, never in a backup: sealed with AES-256-GCM under a
 * key from the account's own seed, the account's id bound in, as gloam.trade
 * seals its Starknet activity in the browser. Pure rules, checked by
 * scripts/selftest-chain-moves.mts.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { Buffer } from 'buffer';

import type { Coin, Move } from '../../data/mock';
import { randomBytes } from '../vault/random';
import { CHAIN_ASSETS, CHAIN_NETWORK } from './assets';
import type { ChainKey } from './keys';
import { unitsText } from './rules';

/** Moves kept per account, newest first. */
export const KEEP_MOVES = 200;

const SALT = new Uint8Array(Buffer.from('gloam/chain-moves/v1', 'utf8'));
const PREFIX = 'gloam.chain-moves.v1:';

/** Where an account's moves are kept: per signed-in account, then per private account. */
export function movesStorageKey(owner: string, id: string): string {
  return `${PREFIX}${owner.toLowerCase()}:${id}`;
}

/** Every kept list of a signed-in account (for deleting the account). */
export function isOwnersMovesKey(key: string, owner: string): boolean {
  return key.startsWith(`${PREFIX}${owner.toLowerCase()}:`);
}

export type ChainMoveRecord = {
  v: 1;
  chain: ChainKey;
  /** The transaction: a Solana signature, a Starknet hash. One record per transaction. */
  tx: string;
  /** out: a payment; cashout: to a public address; claim: a claim link claimed into this account. */
  kind: 'out' | 'cashout' | 'claim';
  /** The listed asset's id (CHAIN_ASSETS). */
  asset: string;
  /**
   * Base units, as the row shows it: a Solana cash out with Gloam's 0.5% in it
   * (what left the private balance); a Starknet move without the relay's fee,
   * which is taken on top.
   */
  amount: string;
  /** Base units they got. */
  got: string;
  /** Gloam's fee, base units ("0" when none). */
  fee: string;
  /** The address it went to, as it was entered. A claim: the link's one-time account it came from. */
  to: string;
  /** When this phone saw it land, ms. */
  at: number;
  explorer: string | null;
  /** Its dollar value when it landed; null when the token had no price then. */
  usd: number | null;
  /** Solana: sent, not confirmed yet. Its blockhash, so where it stands can be read again. */
  pending?: { blockhash: string };
  /** Starknet: a first payment to them, which showed their private account. */
  first?: boolean;
};

const DIGITS = /^\d+$/;
const KINDS: ReadonlySet<string> = new Set(['out', 'cashout', 'claim']);

export function isMoveRecord(v: unknown): v is ChainMoveRecord {
  const r = v as Partial<ChainMoveRecord> | null;
  if (!r || r.v !== 1 || (r.chain !== 'solana' && r.chain !== 'starknet')) return false;
  if (typeof r.tx !== 'string' || !r.tx || r.tx.length > 100) return false;
  if (typeof r.kind !== 'string' || !KINDS.has(r.kind)) return false;
  if (typeof r.asset !== 'string' || !CHAIN_ASSETS[r.chain].some((a) => a.id === r.asset)) return false;
  for (const n of [r.amount, r.got, r.fee]) if (typeof n !== 'string' || !DIGITS.test(n)) return false;
  if (typeof r.to !== 'string' || !r.to || r.to.length > 100) return false;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) return false;
  if (r.explorer !== null && (typeof r.explorer !== 'string' || !r.explorer.startsWith('https://'))) return false;
  if (r.usd !== null && (typeof r.usd !== 'number' || !Number.isFinite(r.usd) || r.usd < 0)) return false;
  if (r.pending !== undefined && (typeof r.pending?.blockhash !== 'string' || !r.pending.blockhash)) return false;
  if (r.first !== undefined && typeof r.first !== 'boolean') return false;
  return true;
}

/** The key an account's moves are sealed under: from its seed, its id bound in. */
export function movesKey(seed: Uint8Array, id: string): Uint8Array {
  return hkdf(sha256, seed, SALT, new Uint8Array(Buffer.from(id, 'utf8')), 32);
}

const aad = (id: string) => new Uint8Array(Buffer.from(`gloam/chain-moves/v1\n${id}`, 'utf8'));

export function sealMoves(key: Uint8Array, id: string, list: readonly ChainMoveRecord[]): string {
  const nonce = randomBytes(12);
  const body = gcm(key, nonce, aad(id)).encrypt(new Uint8Array(Buffer.from(JSON.stringify({ v: 1, list }), 'utf8')));
  return `v1.${Buffer.from(nonce).toString('base64')}.${Buffer.from(body).toString('base64')}`;
}

/** The kept list, or none for text this key can't open (another account's, or damaged). */
export function openMoves(key: Uint8Array, id: string, text: string | null): ChainMoveRecord[] {
  if (!text) return [];
  const [v, n, b] = text.split('.');
  if (v !== 'v1' || !n || !b) return [];
  try {
    const plain = gcm(key, new Uint8Array(Buffer.from(n, 'base64')), aad(id)).decrypt(new Uint8Array(Buffer.from(b, 'base64')));
    const p = JSON.parse(Buffer.from(plain).toString('utf8')) as { v?: unknown; list?: unknown };
    return p?.v === 1 && Array.isArray(p.list) ? p.list.filter(isMoveRecord) : [];
  } catch {
    return [];
  }
}

/** A record added: one per transaction (the newer copy wins), newest first, the oldest dropped past KEEP_MOVES. */
export function withMove(list: readonly ChainMoveRecord[], r: ChainMoveRecord): ChainMoveRecord[] {
  return [r, ...list.filter((x) => x.tx !== r.tx)].sort((a, b) => b.at - a.at).slice(0, KEEP_MOVES);
}

/**
 * A pending Solana move once Solana says where it stands: landed clears the
 * mark; failed or dropped (nothing moved, and it never can) takes the row away.
 */
export function settled(list: readonly ChainMoveRecord[], tx: string, state: 'landed' | 'failed' | 'dropped' | 'pending'): ChainMoveRecord[] {
  if (state === 'pending') return [...list];
  if (state === 'landed') return list.map((x) => (x.tx === tx && x.pending ? { ...x, pending: undefined } : x));
  return list.filter((x) => !(x.tx === tx && x.pending));
}

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** What the receipt says of who sees it, as the review said it before the slide. */
export function seenBy(r: Pick<ChainMoveRecord, 'chain' | 'kind' | 'first'>): string {
  if (r.kind === 'cashout') return 'The amount and the address are public. That it came from you is not.';
  if (r.kind === 'claim') {
    return r.chain === 'solana'
      ? "The link's one-time account and yours show on chain. The amount and the token do not."
      : 'The claim showed your private account on chain, never the link or who sent it.';
  }
  if (r.chain === 'solana') return 'Both private accounts show on chain. The amount and the token do not.';
  if (r.first) return 'A first payment to them showed their private account on chain. The amount did not.';
  return 'Only you and they can see this payment.';
}

/**
 * The row for Activity. `price`: the token's dollar price now, for a move that
 * had none when it landed. A dollar value nothing gives is not made up: the
 * row hides its amount instead.
 */
export function recordMove(r: ChainMoveRecord, price?: number): Move {
  const asset = CHAIN_ASSETS[r.chain].find((a) => a.id === r.asset)!;
  const tokens = (u: string) => `${unitsText(BigInt(u), asset.decimals, asset.stable)} ${asset.symbol}`;
  const whole = Number(BigInt(r.amount)) / 10 ** asset.decimals;
  const usd = asset.stable ? whole : r.usd ?? (price !== undefined ? whole * price : null);
  const fee = BigInt(r.fee);
  const coin: Coin = asset.symbol === 'USDT' ? 'USDT' : 'USDC';
  return {
    id: `acct-${r.chain}-${r.tx}`,
    kind: r.kind === 'claim' ? 'in' : r.kind,
    who: r.kind === 'claim' ? 'Claimed a link' : r.kind === 'cashout' ? `To ${short(r.to)}` : short(r.to),
    at: r.at,
    usd: usd ?? 0,
    ...(usd === null ? { hiddenAmount: true } : {}),
    coin,
    symbol: asset.symbol,
    network: CHAIN_NETWORK[r.chain],
    ...(r.pending ? { state: 'arriving' as const, eta: 'Confirming on Solana' } : {}),
    account: {
      fee: fee === 0n ? 'Free' : r.chain === 'solana' ? `${tokens(r.fee)} (0.5%)` : tokens(r.fee),
      got: tokens(r.got),
      explorer: r.explorer,
      sees: seenBy(r),
    },
  };
}
