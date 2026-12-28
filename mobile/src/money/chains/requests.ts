/**
 * Payment requests on Solana and Starknet, as gloam.trade makes and reads them
 * (lib/solanaRings/claimLink and lib/starknetPrivacy/requestLink there): a link
 * that asks to be paid into a private account, with an amount or none.
 *
 *   https://www.gloam.trade/app/vault?tab=move&mode=pay#solreq=<base58>
 *   https://www.gloam.trade/app/vault?tab=move&mode=pay#snreq=<base58>
 *
 * Body: [0] version 1, [1] network (0 mainnet), [2] coin (Solana 0 SOL, 1 USDC,
 * 2 USDT, 3 ZEC; Starknet 0 USDC), [3] flags (bit 0: an amount follows), [u64
 * amount, little-endian, base units], [32 bytes: the private account, a Starknet
 * one big-endian], a note and a name (one length byte each, then UTF-8), and an
 * FNV-1a 32 check over everything before it (Starknet's starts with "snreq", so
 * neither chain's body reads as the other's).
 *
 * A request only fills in Send for the payer, who checks it and slides. Nothing
 * about it goes on chain. The note is only shown to the payer, and the name in it
 * is what the link says, so it isn't shown at all.
 *
 * Pure (no network, no storage), checked by scripts/selftest-chain-requests.mts
 * against links gloam.trade made.
 */
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from './assets';
import { base58Bytes, base58Text, fnv1a } from './claimLinks';

export type RequestChain = 'solana' | 'starknet';
export type ChainRequest = {
  chain: RequestChain;
  /** The private account to pay. */
  to: string;
  asset: ChainAsset;
  /** Base units; null lets the payer choose. */
  amount: bigint | null;
  /** What they wrote, or ''. */
  note: string;
};

const KEY: Record<RequestChain, string> = { solana: 'solreq', starknet: 'snreq' };
/** Coins by their code in a link. Never renumber one: links already sent carry them. */
const COINS: Record<RequestChain, readonly string[]> = { solana: ['sol', 'usdc', 'usdt', 'zec'], starknet: ['usdc'] };
const VERSION = 1;
const MAINNET = 0;
const NOTE_MAX = 80;
const U64_MAX = (1n << 64n) - 1n;
const STARKNET_MAX = 1n << 251n;
const LINK = /gloam\.trade\/app\/vault\?[^\s#]*?(?:#|%23)(sol|sn)req=([1-9A-HJ-NP-Za-km-z]*)/i;

export const DAMAGED_REQUEST = 'This request link is cut off or damaged. Ask them to send it again.';
export const NEWER_REQUEST = 'This request is from a newer Gloam. Pay it on gloam.trade.';

/** Whether `text` holds a request to be paid on Solana or Starknet, whole or not. */
export const isChainRequest = (text: string) => LINK.test(text);

const check = (chain: RequestChain, head: Uint8Array): Uint8Array => {
  if (chain === 'solana') return fnv1a(head);
  const tag = new TextEncoder().encode(KEY.starknet);
  const all = new Uint8Array(tag.length + head.length);
  all.set(tag);
  all.set(head, tag.length);
  return fnv1a(all);
};

/** A Starknet address as 32 bytes, or null when it isn't one. */
function starknetBytes(address: string): Uint8Array | null {
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(address)) return null;
  let n = BigInt(address);
  if (n <= 0n || n >= STARKNET_MAX) return null;
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}

/** The link that asks to be paid `amount` (null: they choose) of a coin into this private account. */
export function chainRequestLink(r: { chain: RequestChain; to: string; asset: string; amount: bigint | null }): string {
  const account = r.chain === 'solana' ? base58Bytes(r.to.trim()) : starknetBytes(r.to.trim());
  const coin = COINS[r.chain].indexOf(r.asset);
  if (!account || account.length !== 32 || coin < 0) throw new Error("Couldn't make the request. Share your address instead.");
  if (r.amount !== null && (r.amount <= 0n || r.amount > U64_MAX)) throw new Error('Enter an amount above zero.');
  const amount = new Uint8Array(r.amount === null ? 0 : 8);
  if (r.amount !== null) new DataView(amount.buffer).setBigUint64(0, r.amount, true);
  // No note and no name: two empty lengths.
  const head = Uint8Array.from([VERSION, MAINNET, coin, r.amount === null ? 0 : 1, ...amount, ...account, 0, 0]);
  return `https://www.gloam.trade/app/vault?tab=move&mode=pay#${KEY[r.chain]}=${base58Text(Uint8Array.from([...head, ...check(r.chain, head)]))}`;
}

/** Text a stranger wrote, safe to show: no control or invisible characters, spaces squeezed, capped. */
const clean = (s: string) =>
  Array.from(
    s
      .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0605\u061c\u06dd\u070f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, NOTE_MAX)
    .join('')
    .trim();

/** UTF-8 to text, or null when it isn't. */
function utf8(b: Uint8Array): string | null {
  try {
    return decodeURIComponent(Array.from(b, (x) => `%${x.toString(16).padStart(2, '0')}`).join(''));
  } catch {
    return null;
  }
}

export type ChainRequestRead = { ok: true; request: ChainRequest } | { ok: false; why: string };

/** The Solana or Starknet request in `text`, why it can't be read, or null when there is none. */
export function readChainRequest(text: string): ChainRequestRead | null {
  const found = LINK.exec(text);
  if (!found) return null;
  const chain: RequestChain = found[1].toLowerCase() === 'sol' ? 'solana' : 'starknet';
  const no = (why: string): ChainRequestRead => ({ ok: false, why });
  const bytes = found[2].length <= 700 ? base58Bytes(found[2]) : null;
  if (!bytes || bytes.length < 4 + 32 + 2 + 4) return no(DAMAGED_REQUEST);
  const head = bytes.subarray(0, bytes.length - 4);
  if (!check(chain, head).every((x, i) => x === bytes[head.length + i])) return no(DAMAGED_REQUEST);
  if (head[0] !== VERSION) return no(head[0] > VERSION ? NEWER_REQUEST : DAMAGED_REQUEST);
  if (head[1] !== MAINNET) return no(`This request is for a test network, not ${CHAIN_NETWORK[chain]}.`);
  const asset = CHAIN_ASSETS[chain].find((a) => a.id === COINS[chain][head[2]]);
  if (!asset || head[3] & ~1) return no(NEWER_REQUEST);
  let at = 4;
  let amount: bigint | null = null;
  if (head[3] & 1) {
    if (head.length < at + 8) return no(DAMAGED_REQUEST);
    amount = new DataView(head.buffer, head.byteOffset + at, 8).getBigUint64(0, true);
    at += 8;
    if (amount === 0n) return no(DAMAGED_REQUEST);
  }
  if (head.length < at + 32) return no(DAMAGED_REQUEST);
  const account = head.slice(at, at + 32);
  at += 32;
  let to: string;
  if (chain === 'solana') to = base58Text(account);
  else {
    const n = account.reduce((sum, b) => (sum << 8n) | BigInt(b), 0n);
    if (n === 0n || n >= STARKNET_MAX) return no(DAMAGED_REQUEST);
    to = `0x${n.toString(16)}`;
  }
  const texts: string[] = [];
  for (let i = 0; i < 2; i++) {
    const length = head[at];
    if (length === undefined || head.length < at + 1 + length) return no(DAMAGED_REQUEST);
    const said = utf8(head.subarray(at + 1, at + 1 + length));
    if (said === null) return no(DAMAGED_REQUEST);
    texts.push(said);
    at += 1 + length;
  }
  if (at !== head.length) return no(DAMAGED_REQUEST);
  return { ok: true, request: { chain, to, asset, amount, note: clean(texts[0]) } };
}
