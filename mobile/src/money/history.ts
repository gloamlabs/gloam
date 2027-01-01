/**
 * The history the backup can honestly tell: money that came in.
 *
 * A note's id says how it got there (app/src/lib/cashOutPlan.ts moneyInKind):
 * a deposit (`<ms>-0x…` from Add or a bring-in, `vt-` for a reshield after a
 * public swap) or a payment received here (`imp-`). Change, splits, secured
 * moves and swap outputs are the person's own money moving inside the vault,
 * so they are not listed. A spent deposit is still listed: it happened.
 *
 * Who paid is never in a note, so a received payment says "Private payment"
 * unless the payer wrote a note. Payments sent and cash outs are not in the
 * backup at all (the web doesn't record them there), so none are invented.
 */
import { groupPaymentMoves } from './paymentHistory';

import { ofCoin } from '@/data/amounts';
import { kindOf } from '@/data/cash';
import type { Coin, Move } from '@/data/mock';

import { networkOfNote } from './config';
import type { CrossingRecord } from './crossing';
import { usdOf } from './balance';
import type { TripPaid } from './farBuy';
import type { BackupNote } from './recovery';
import { tripCash } from './tripCash';

export type InKind = 'deposit' | 'received';

export function moneyInKind(n: Pick<BackupNote, 'id'> & { source?: string }): InKind | null {
  if (n.source === 'chain') return null;
  const id = n.id ?? '';
  if (/^\d{12,}-0x[0-9a-f]+$/i.test(id)) return 'deposit';
  if (id.startsWith('vt-')) return 'deposit';
  if (id.startsWith('imp-')) return 'received';
  return null;
}

/** The logo family a token's symbol belongs to, or undefined when the app has no logo for it. */
const FAMILY: Record<string, Coin> = { USDC: 'USDC', 'USDC.e': 'USDC', USDT: 'USDT', USDT0: 'USDT', USDG: 'USDG' };
export const coinFamily = (symbol: string): Coin | undefined => FAMILY[symbol];

/** Money in, newest first, in the app's Move shape. A note in a token with no price yet is left out. */
export function movesFromNotes(notes: (BackupNote & { source?: string; trip?: string })[], prices: Record<string, number>): Move[] {
  const seen = new Set<string>();
  const out: Move[] = [];
  for (const n of notes) {
    if (!n?.id || seen.has(n.id)) continue;
    const kind = moneyInKind(n);
    if (!kind) continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    if (wei <= 0n) continue;
    const value = usdOf(net, n.asset, wei, prices);
    if (!value) continue;
    seen.add(n.id);
    out.push({
      id: n.id,
      kind: kind === 'deposit' ? 'add' : 'in',
      who: kind === 'deposit' ? `From ${net.name}` : 'Private payment',
      at: Number.isFinite(n.createdAt) ? n.createdAt : 0,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      ...(n.note ? { note: n.note } : {}),
      ...(n.trip ? { trip: n.trip } : {}),
    });
  }
  return groupPaymentMoves(out, notes);
}

/** Under a deposit the vault still doesn't show after a while. Its receipt offers to look again and to let go of it. */
export const NOT_IN = 'Not in the vault yet';
/** When one waiting stops being called on its way, and when it leaves the list. It is still looked for, and shows again if it lands. */
const SURE_MS = 10 * 60_000;
const SHOWN_MS = 24 * 60 * 60_000;

/** Money in, with what each one waiting for its vault says. One that was refused, reverted or let go of isn't listed. */
export function moneyInMoves(notes: (BackupNote & { source?: string; sweepPending?: boolean; sendFailed?: boolean; trip?: string })[], prices: Record<string, number>, now = Date.now()): Move[] {
  const waiting = new Map(notes.filter((n) => n.sweepPending).map((n) => [n.id, n]));
  return movesFromNotes(notes, prices).flatMap((m) => {
    const n = waiting.get(m.id);
    if (!n) return [m];
    const age = now - n.createdAt;
    if (n.sendFailed || age > SHOWN_MS) return [];
    return [{ ...m, state: 'arriving' as const, eta: age > SURE_MS ? NOT_IN : 'Making it private' }];
  });
}

/** Cash into a coin is a buy, a coin into cash is a sale, and anything else a swap of one for the other. */
const tradeName = (gave: string, got: string) => (kindOf(gave) === 'cash' && kindOf(got) === 'coins' ? `Bought ${got}` : kindOf(gave) === 'coins' && kindOf(got) === 'cash' ? `Sold ${gave}` : `${gave} to ${got}`);

/** What left another network for a buy, as its receipt says it. */
function farPaid(t: TripPaid | undefined): Move['gave'] | null {
  const cash = tripCash(t);
  return t && cash ? { symbol: cash.symbol, amount: ofCoin(BigInt(t.wei), cash.decimals, cash.symbol), network: cash.network } : null;
}

/** Swaps made from this phone (its own sealed swap- records), newest first: what came in, and what it gave. */
export function swapMoves(
  notes: (BackupNote & { swapped?: { fromAsset: string; fromWei: string; toAsset: string; toWei: string; refunded?: boolean; toWallet?: boolean; trip?: TripPaid } })[],
  prices: Record<string, number>,
): Move[] {
  const out: Move[] = [];
  for (const n of notes) {
    if (!n?.swapped || !/^swap-\d+$/.test(n.id)) continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    const tokens = [...net.stables, ...net.priced];
    const from = tokens.find((t) => t.address.toLowerCase() === n.swapped!.fromAsset.toLowerCase());
    const refunded = Boolean(n.swapped.refunded);
    const inAsset = refunded ? n.swapped.fromAsset : n.swapped.toAsset;
    let fromWei: bigint;
    let inWei: bigint;
    try {
      fromWei = BigInt(n.swapped.fromWei);
      inWei = BigInt(n.swapped.toWei);
    } catch {
      continue;
    }
    const value = usdOf(net, inAsset, inWei, prices);
    if (!from || !value) continue;
    out.push({
      id: n.id,
      kind: 'swap',
      who: n.swapped.toWallet ? 'Swap refunded to your wallet' : refunded ? 'Swap refunded' : tradeName(from.symbol, value.symbol),
      at: n.createdAt,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      gave: farPaid(n.swapped.trip) ?? { symbol: from.symbol, amount: ofCoin(fromWei, from.decimals, from.symbol) },
      ...(n.swapped.trip ? { trip: n.swapped.trip.id } : {}),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** A held refund the vault can't take back yet. */
export const NO_ROOM = 'Waiting for room in the vault';

/** Swap refunds this phone is still bringing back, as arriving moves (web heldSwapRefunds). */
export function heldRefundMoves(notes: (BackupNote & { sweepPending?: boolean; refundHeld?: 'returning' | 'blocked' })[], prices: Record<string, number>): Move[] {
  const out: Move[] = [];
  for (const n of notes) {
    if (!/^(swr|nmr)-\d+$/.test(n.id ?? '') || !n.sweepPending || !n.refundHeld || n.status === 'recovered') continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    const value = usdOf(net, n.asset, wei, prices);
    if (!value || wei <= 0n) continue;
    out.push({
      id: n.id,
      kind: 'swap',
      who: n.id.startsWith('nmr-') ? 'Name claim refund' : 'Swap refund',
      at: n.createdAt,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      state: 'arriving',
      eta: n.refundHeld === 'blocked' ? NO_ROOM : 'Held for you',
    });
  }
  return out;
}

/** Names claimed from this phone (its own name- records): what the claim paid. */
export function nameMoves(notes: (BackupNote & { claimedName?: string })[], prices: Record<string, number>): Move[] {
  const out: Move[] = [];
  for (const n of notes) {
    if (!n?.claimedName || !/^name-\d+$/.test(n.id)) continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    // GLOAM may have no price yet: the claim still shows, at no dollar value
    const value = usdOf(net, n.asset, wei, prices);
    out.push({
      id: n.id,
      kind: 'out',
      who: `@${n.claimedName}`,
      claimed: n.claimedName,
      at: n.createdAt,
      usd: value?.usd ?? 0,
      coin: 'USDG',
      symbol: value?.symbol ?? 'GLOAM',
      network: net.name,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

const shortAddress = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** A payment sent a moment ago is only on its way; past this it says it isn't confirmed, and past the next it leaves history unless it lands. */
const SENDING_MS = 2 * 60_000;
const UNCONFIRMED_MS = 60 * 60_000;

/**
 * Payments sent and cash outs made from this phone (its own sealed records),
 * newest first. A record is kept from before its payment goes, so one the vault
 * hasn't shown yet says so, and one that never went isn't listed for long.
 */
export function sentMoves(
  notes: (BackupNote & { sent?: { kind: 'out' | 'cashout'; to: string; entered?: true; land?: string; cross?: CrossingRecord; trip?: string; cost?: true }; sweepPending?: boolean; sendFailed?: boolean })[],
  prices: Record<string, number>,
  now = Date.now(),
): Move[] {
  const out: Move[] = [];
  for (const n of notes) {
    const age = now - n?.createdAt;
    if (n?.sweepPending && (n.sendFailed || age > UNCONFIRMED_MS)) continue;
    if (!n?.sent || !/^(?:(pay|out)-\d+|pay-[0-9a-f]{32}-[0-4])$/.test(n.id)) continue;
    const net = networkOfNote({ chainId: n.chainId, pool: n.pool ?? '' });
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    const value = usdOf(net, n.asset, wei, prices);
    if (!value || wei <= 0n) continue;
    const cash = n.sent.kind === 'cashout';
    out.push({
      id: n.id,
      kind: cash ? 'cashout' : 'out',
      who: n.sent.cost ? 'To Gloam, for a payday' : cash ? `To ${n.sent.trip ? (n.sent.land === 'Solana' ? 'your account' : 'your Gloam wallet') : shortAddress(n.sent.to)}${n.sent.land ? ` on ${n.sent.land}` : ''}` : n.sent.to.startsWith('@') ? n.sent.to : shortAddress(n.sent.to),
      at: n.createdAt,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      to: n.sent.to,
      ...(cash && n.sent.entered ? { again: true as const } : {}),
      ...(n.sent.trip ? { trip: n.sent.trip } : {}),
      ...(cash && n.sent.land ? { crossing: { chain: n.sent.land, ...n.sent.cross } } : {}),
      ...(n.sweepPending ? { state: 'arriving' as const, eta: age > SENDING_MS ? 'Not confirmed yet' : 'Sending' } : {}),
    });
  }
  return groupPaymentMoves(out, notes);
}

/**
 * The steps of a buy on another network, folded into it: while it is on its way (`open`) its
 * own row stands for all of them, and once bought the buy's row does. One that ended any other
 * way keeps the rows of what did happen.
 *
 * A sale from another network has no trade of its own to show: the coin leaving there and the
 * dollars made private here are its two ends, and once both are in they are one row. A coin
 * bought into one is the same the other way round: its add says what it was bought with.
 */
export function foldTrips(moves: readonly Move[], open: ReadonlySet<string>): Move[] {
  const across = (m: Move) => m.kind === 'add' && m.gave !== undefined && m.state !== 'arriving';
  const bought = new Set(moves.flatMap((m) => (m.trip && ((m.kind === 'swap' && m.state !== 'arriving' && !m.who.startsWith('Swap refunded')) || across(m)) ? [m.trip] : [])));
  const left = new Map(moves.flatMap((m) => (m.trip && m.kind === 'cashout' && m.gave ? [[m.trip, m.gave] as const] : [])));
  const sold = new Set(moves.flatMap((m) => (m.trip && m.kind === 'add' && m.state !== 'arriving' && left.has(m.trip) ? [m.trip] : [])));
  return moves
    .filter((m) => !m.trip || (!open.has(m.trip) && (m.kind === 'swap' || across(m) || !bought.has(m.trip)) && !(m.kind === 'cashout' && sold.has(m.trip))))
    .map((m) => (m.trip && across(m) ? { ...m, kind: 'swap' as const, across: true as const } : m.trip && m.kind === 'add' && sold.has(m.trip) ? { ...m, kind: 'swap' as const, who: `Sold ${left.get(m.trip)!.symbol}`, gave: left.get(m.trip)!, across: true as const } : m));
}
