/**
 * Moves sent from this phone's private accounts on their own chains
 * (flows/ChainSendFlow), claim links made there, and claim links claimed into
 * them (flows/ChainClaimFlow), written down when they land: what the review showed,
 * where it went, its transaction and when this phone saw it land. No
 * network's history says who a move went to or what it cost, and most don't say
 * when it happened (a block's time would be asked of Gloam's node proxy, which
 * would tie this phone to its private payments). A Solana account's history
 * rows (./history) are placed by the slot clock (./solanaClock) instead; a
 * move written down here keeps its own row in their place.
 *
 * A link this phone made is written down before any money moves for it (the
 * record holds the link, the only copy of its key, as gloam.trade keeps the
 * links it sends sealed in the browser), and it is never dropped
 * while nobody has used it.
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

import { ofCoin } from '../../data/amounts';
import type { Coin, Move } from '../../data/mock';
import type { CrossingEnd, CrossingRecord } from '../crossing';
import { randomBytes } from '../vault/random';
import { CHAIN_ASSETS, CHAIN_NETWORK } from './assets';
import type { SentTo } from '../payees';
import { outChain } from './cashOutTo';
import { CHAIN_KEYS, type ChainKey } from './keys';
import { STELLAR_PRIVATE, shortAddress, unitsText } from './rules';

/** Moves kept per account, newest first, besides links nobody has used yet (those are always kept). */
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
  /**
   * out: a payment; cashout: to a public address; claim: a claim link claimed
   * into this account; link: a claim link this account made; add: a coin
   * bought into this account (money/farBuy), made private.
   */
  kind: 'out' | 'cashout' | 'claim' | 'link' | 'add';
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
  /**
   * The address it went to, as it was entered. A claim: the link's one-time
   * account it came from. A link: its one-time account (and `tx` too, until
   * the payment into it lands).
   */
  to: string;
  /** When this phone saw it land, ms. */
  at: number;
  explorer: string | null;
  /** Its dollar value when it landed; null when the token had no price then. */
  usd: number | null;
  /** Solana: sent, not confirmed yet. Its blockhash, so where it stands can be read again. */
  pending?: { blockhash: string };
  /**
   * A Starknet cash out that landed on another network: its chain id
   * (./cashOutTo). `amount` is then what was cashed out, `got` what arrives
   * there, and `fee` every fee, Circle's with Gloam's.
   */
  net?: number;
  /** Solana and Starknet: a cash out that is the first step of a buy on another network (money/farBuy): which buy, and where its money lands. */
  trip?: { id: string; land: string };
  /** An add: what the coin was bought with, in base units, and where that was. */
  paid?: { symbol: string; network: string; amount: string; decimals: number };
  /**
   * Solana: a cash out that lands on another network (./solanaOut): which one, and
   * the bridge's order for it. `to` is then the address there, `got` what the
   * bridge was paid, and the order says what arrives.
   */
  cross?: CrossingRecord & { land: string };
  /** Starknet: a first payment to them, which showed their private account. */
  first?: boolean;
  /** A link: the link itself (https://www.gloam.trade/c#sn=..., #sol=... or #xlm=...). Whoever holds it can claim the money. */
  link?: string;
  /** A link: claimed, or taken back. Until then it is never dropped. */
  used?: 'claimed' | 'taken';
  /** A claim: of a link this account made (taking it back). */
  back?: boolean;
  /** One payment to this many people (a payday, ../payrollChain). `to` is the first of them. */
  people?: number;
  /** Starknet: a link that was paid together with others, in one transaction. Each has a record of its own. */
  shared?: true;
};
/** The most one payment pays. */
const PEOPLE_MAX: Record<ChainKey, number> = { solana: 15, starknet: 28, stellar: 0 };

const DIGITS = /^\d+$/;
const KINDS: ReadonlySet<string> = new Set(['out', 'cashout', 'claim', 'link', 'add']);
const LINK: Record<ChainKey, RegExp> = {
  solana: /^https:\/\/[^\s#]+\/c#sol=[1-9A-HJ-NP-Za-km-z]{20,90}$/,
  starknet: /^https:\/\/[^\s#]+\/c#sn=[1-9A-HJ-NP-Za-km-z]{20,90}$/,
  stellar: /^https:\/\/[^\s#]+\/c#xlm=[1-9A-HJ-NP-Za-km-z]{16,200}$/,
};

function isPaid(p: Partial<NonNullable<ChainMoveRecord['paid']>> | null): boolean {
  return Boolean(p && typeof p.symbol === 'string' && /^[A-Za-z0-9.]{1,12}$/.test(p.symbol) && typeof p.network === 'string' && p.network && p.network.length <= 40 && typeof p.amount === 'string' && DIGITS.test(p.amount) && Number.isInteger(p.decimals) && p.decimals! >= 0 && p.decimals! <= 18);
}

/** An order as it is written down: every part of it is shown, asked about or linked to later. */
function isCross(c: Partial<NonNullable<ChainMoveRecord['cross']>> | null): boolean {
  if (!c || typeof c.land !== 'string' || !c.land || c.land.length > 40 || typeof c.symbol !== 'string' || !/^[A-Za-z0-9.]{1,12}$/.test(c.symbol)) return false;
  if (!/^0x[0-9a-fA-F]{64}$/.test(c.order ?? '') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c.address ?? '')) return false;
  if (typeof c.got !== 'string' || !DIGITS.test(c.got) || !Number.isInteger(c.decimals) || c.decimals! < 0 || c.decimals! > 18) return false;
  if (c.end !== undefined && !['done', 'refunded', 'failed'].includes(c.end)) return false;
  return c.tx === undefined || (typeof c.tx === 'string' && c.tx.length <= 128);
}

export function isMoveRecord(v: unknown): v is ChainMoveRecord {
  const r = v as Partial<ChainMoveRecord> | null;
  if (!r || r.v !== 1 || !CHAIN_KEYS.includes(r.chain as ChainKey)) return false;
  if (typeof r.tx !== 'string' || !r.tx || r.tx.length > 100) return false;
  if (typeof r.kind !== 'string' || !KINDS.has(r.kind)) return false;
  if (typeof r.asset !== 'string' || !CHAIN_ASSETS[r.chain as ChainKey].some((a) => a.id === r.asset)) return false;
  for (const n of [r.amount, r.got, r.fee]) if (typeof n !== 'string' || !DIGITS.test(n)) return false;
  // A private address on Stellar carries a post-quantum key, so it is long.
  if (typeof r.to !== 'string' || !r.to || (r.to.length > 100 && !(r.chain === 'stellar' && r.kind === 'out' && STELLAR_PRIVATE.test(r.to)))) return false;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) return false;
  if (r.explorer !== null && (typeof r.explorer !== 'string' || !r.explorer.startsWith('https://'))) return false;
  if (r.usd !== null && (typeof r.usd !== 'number' || !Number.isFinite(r.usd) || r.usd < 0)) return false;
  if (r.pending !== undefined && (typeof r.pending?.blockhash !== 'string' || !r.pending.blockhash)) return false;
  if (r.first !== undefined && typeof r.first !== 'boolean') return false;
  if (r.trip !== undefined && ((r.chain !== 'solana' && r.chain !== 'starknet') || (r.kind !== 'cashout' && r.kind !== 'add') || !/^0x[0-9a-fA-F]{64}$/.test(r.trip?.id ?? '') || typeof r.trip.land !== 'string' || !r.trip.land || r.trip.land.length > 40)) return false;
  if (r.kind === 'add' ? r.chain !== 'solana' || r.trip === undefined || !isPaid(r.paid ?? null) : r.paid !== undefined) return false;
  if (r.cross !== undefined && (r.chain !== 'solana' || r.kind !== 'cashout' || r.trip !== undefined || !isCross(r.cross))) return false;
  if (r.net !== undefined && (r.chain !== 'starknet' || r.kind !== 'cashout' || !outChain(r.net))) return false;
  if (r.kind === 'link' ? typeof r.link !== 'string' || !LINK[r.chain as ChainKey].test(r.link) : r.link !== undefined) return false;
  if (r.used !== undefined && (r.kind !== 'link' || (r.used !== 'claimed' && r.used !== 'taken'))) return false;
  if (r.back !== undefined && (r.kind !== 'claim' || typeof r.back !== 'boolean')) return false;
  if (r.people !== undefined && (r.kind !== 'out' || !Number.isInteger(r.people) || r.people < 2 || r.people > PEOPLE_MAX[r.chain as ChainKey])) return false;
  if (r.shared !== undefined && (r.shared !== true || r.kind !== 'link' || r.chain !== 'starknet')) return false;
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

/**
 * A record added: one per transaction (the newer copy wins), or one per link where
 * a transaction paid several, newest first, the oldest dropped past KEEP_MOVES. A link nobody has used is never dropped: it
 * may be the only copy of money still waiting in it.
 */
export function withMove(list: readonly ChainMoveRecord[], r: ChainMoveRecord): ChainMoveRecord[] {
  const all = [r, ...list.filter((x) => x.tx !== r.tx || (x.kind === 'link' && x.to !== r.to))].sort((a, b) => b.at - a.at);
  const out: ChainMoveRecord[] = [];
  let others = 0;
  for (const x of all) if ((x.kind === 'link' && !x.used) || others++ < KEEP_MOVES) out.push(x);
  return out;
}

/**
 * A link written down before it was paid, once the payment into it landed:
 * kept under that payment from then on (so it stands in for the history's row
 * of it), with what the payment cost. A list without that link is unchanged.
 */
export function linkPaid(list: readonly ChainMoveRecord[], address: string, paid: { tx: string; fee: string; explorer: string | null; at: number; pending?: { blockhash: string }; shared?: true }): ChainMoveRecord[] {
  const r = list.find((x) => x.kind === 'link' && x.to === address);
  if (!r) return [...list];
  return withMove(
    list.filter((x) => x !== r),
    { ...r, tx: paid.tx, fee: paid.fee, explorer: paid.explorer, at: paid.at, ...(paid.pending ? { pending: paid.pending } : {}), ...(paid.shared ? { shared: true } : {}) },
  );
}

/** What stands for a payment that landed when which transaction it was isn't known (Stellar). */
export const landedUnseen = (address: string) => `landed:${address}`;
export const isUnseen = (tx: string) => tx.startsWith('landed:');

/**
 * A link whose payment surely went nowhere: it holds nothing and never will,
 * so it leaves the list. One already under its payment stays.
 */
export function linkUnsent(list: readonly ChainMoveRecord[], address: string): ChainMoveRecord[] {
  return list.filter((x) => !(x.kind === 'link' && x.to === address && x.tx === address));
}

/** A link marked claimed or taken back (it may be dropped from then on, like any move). */
export function linkUsed(list: readonly ChainMoveRecord[], link: string, used: 'claimed' | 'taken'): ChainMoveRecord[] {
  return list.map((x) => (x.kind === 'link' && x.link === link && x.used !== 'taken' ? { ...x, used } : x));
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

/** How a cash out to another network ended, once the bridge said: written down once, so it is never asked again. */
export function crossedTo(list: readonly ChainMoveRecord[], tx: string, end: CrossingEnd, landed?: string): ChainMoveRecord[] {
  return list.map((x) => (x.tx === tx && x.cross && !x.cross.end ? { ...x, cross: { ...x.cross, end, ...(landed ? { tx: landed } : {}) } } : x));
}

/** Who a payment or cash out went to, for offering them again (../payees). Null for a link or a claim: those accounts are used once. */
export function recordPayee(r: ChainMoveRecord): SentTo | null {
  // A bridge's one-time address is nobody to pay again.
  if (r.trip) return null;
  // A payday is not one person to pay again.
  if (r.people) return null;
  if (r.kind === 'out') return { kind: `${r.chain}-private`, to: r.to, at: r.at };
  if (r.kind === 'cashout') return { kind: outChain(r.net) || r.cross ? 'evm' : r.chain, to: r.to, at: r.at };
  return null;
}

const short = shortAddress;

/** What the receipt says of who sees it, as the review said it before the slide. */
export function seenBy(r: Pick<ChainMoveRecord, 'chain' | 'kind' | 'first' | 'back' | 'net' | 'cross' | 'people'>): string {
  if (r.people && r.chain === 'solana') return 'Your private account and theirs show on chain. The amounts and the token do not.';
  if (r.people) return r.first ? 'The private account of everyone paid here for the first time showed on chain. The amounts did not, nor who paid.' : 'Starknet shows how many were paid. Who paid, who was paid and the amounts do not show.';
  if (r.kind === 'add') return 'Your Solana account and both amounts are public, so they can be matched. Which private balance paid is not, nor what you do with it after.';
  if (r.cross) return `Your private account, the amount and the address on ${r.cross.land} are public.`;
  const there = outChain(r.net);
  if (there) return `The amount and the address on ${there.name} are public. Which private account it came from is not.`;
  if (r.kind === 'cashout')
    return r.chain === 'solana'
      ? 'Your private account, the address and the amount are public.'
      : 'The amount and the address are public. Which private account it came from is not.';
  // Every private move in the Stellar vault looks the same: a payment, a link paid, a link claimed.
  if (r.chain === 'stellar' && !r.back) return 'Stellar shows that a payment was made. Who paid, who was paid and the amount do not show.';
  if (r.kind === 'link')
    return r.chain === 'solana'
      ? "Your private account and the link's one-time account show on chain. The amount and the token do not."
      : "Paying the link showed the link's one-time account on chain, never yours.";
  if (r.kind === 'claim') {
    if (r.back) return 'Taking it back moved it into your private account. The link is empty now.';
    return r.chain === 'solana'
      ? "The link's one-time account and yours show on chain. The amount and the token do not."
      : 'The claim showed your private account on chain, never the link or who sent it.';
  }
  if (r.chain === 'solana') return 'Both private accounts show on chain. The amount and the token do not.';
  if (r.first) return 'A first payment to them showed their private account on chain. The amount did not.';
  return 'Only you and they can see this payment.';
}

/** The row a kept move has in Activity. */
export const moveIdOf = (r: Pick<ChainMoveRecord, 'chain' | 'tx'> & Partial<Pick<ChainMoveRecord, 'shared' | 'to'>>): string => `acct-${r.chain}-${r.tx}${r.shared ? `-${r.to}` : ''}`;

/**
 * The row for Activity. `price`: the token's dollar price now, for a move that
 * had none when it landed. A dollar value nothing gives is not made up: the
 * row hides its amount instead. `id`: the account it is from (a link's receipt
 * takes it back into that account).
 */
export function recordMove(r: ChainMoveRecord, price?: number, id?: string): Move {
  const asset = CHAIN_ASSETS[r.chain].find((a) => a.id === r.asset)!;
  const tokens = (u: string) => `${unitsText(BigInt(u), asset.decimals, asset.stable)} ${asset.symbol}`;
  // What was at the address before a coin was bought into it went private with it, and isn't part of the buy.
  const whole = Number(BigInt(r.kind === 'add' ? r.got : r.amount)) / 10 ** asset.decimals;
  const usd = asset.stable ? whole : r.usd ?? (price !== undefined ? whole * price : null);
  const fee = BigInt(r.fee);
  const there = outChain(r.net);
  const cross = r.cross;
  const land = there?.name ?? cross?.land;
  const coin: Coin = asset.symbol === 'USDT' ? 'USDT' : 'USDC';
  const paid = r.paid ? { symbol: r.paid.symbol, amount: ofCoin(BigInt(r.paid.amount), r.paid.decimals, r.paid.symbol), network: r.paid.network, units: Number(BigInt(r.paid.amount)) / 10 ** r.paid.decimals } : null;
  return {
    id: moveIdOf(r),
    kind: r.kind === 'claim' ? 'in' : r.kind === 'link' ? 'out' : r.kind,
    who: r.kind === 'add' ? `Bought ${asset.symbol}` : r.kind === 'claim' ? (r.back ? 'Took back a link' : 'Claimed a link') : r.kind === 'link' ? 'Claim link' : r.trip ? `To your Gloam wallet on ${r.trip.land}` : r.kind === 'cashout' ? `To ${short(r.to)}${land ? ` on ${land}` : ''}` : r.people ? `Payroll, ${r.people} people` : short(r.to),
    at: r.at,
    usd: usd ?? 0,
    ...(usd === null ? { hiddenAmount: true } : {}),
    coin,
    symbol: asset.symbol,
    network: CHAIN_NETWORK[r.chain],
    ...(r.trip ? { trip: r.trip.id } : {}),
    ...(asset.stable ? {} : { units: whole }),
    ...(!asset.stable && r.kind === 'add' && BigInt(r.amount) > BigInt(r.got) ? { beside: Number(BigInt(r.amount) - BigInt(r.got)) / 10 ** asset.decimals } : {}),
    ...(paid ? { gave: paid } : {}),
    // A coin that left to be sold: what the sale's row says was given.
    ...(r.trip && r.kind === 'cashout' && !asset.stable ? { gave: { symbol: asset.symbol, amount: ofCoin(BigInt(r.amount), asset.decimals, asset.symbol), network: CHAIN_NETWORK[r.chain], units: whole } } : {}),
    ...(there ? { crossing: { chain: there.name, symbol: asset.symbol, got: r.got, decimals: asset.decimals } } : {}),
    ...(cross ? { crossing: { chain: cross.land, order: cross.order, address: cross.address, symbol: cross.symbol, got: cross.got, decimals: cross.decimals, ...(cross.end ? { end: cross.end } : {}), ...(cross.tx ? { tx: cross.tx } : {}) } } : {}),
    ...(r.pending ? { state: 'arriving' as const, eta: 'Confirming on Solana' } : {}),
    account: {
      fee: r.kind === 'add' ? (r.paid?.network === CHAIN_NETWORK.starknet ? '0.5%, plus both crossings' : '0.5%, plus the bridge’s') : fee === 0n ? 'Free' : r.chain !== 'starknet' ? `${tokens(r.fee)} (0.5%)` : tokens(r.fee),
      got: cross ? `${cross.end === 'done' ? '' : 'About '}${unitsText(BigInt(cross.got), cross.decimals, true)} ${cross.symbol} on ${cross.land}` : `${tokens(r.got)}${there ? ` on ${there.name}` : ''}`,
      explorer: r.explorer,
      sees: seenBy(r),
      ...(r.kind === 'link' && r.link && id ? { link: { url: r.link, account: id, paid: r.tx !== r.to, ...(r.used ? { used: r.used } : {}) } } : {}),
    },
  };
}
