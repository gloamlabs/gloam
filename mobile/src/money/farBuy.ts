/**
 * Buying a coin with cash that is on another network than the coin.
 *
 * A coin trades on one or two networks only (GLOAM on Robinhood Chain), and a private
 * balance on one network can't pay on another. So the cash makes the trip first, all in
 * one buy: it leaves the private balance to a one-time address at the bridge (an ordinary
 * cash out), lands as that network's dollars in the person's own Gloam wallet, goes into
 * the private balance there, and buys the coin with the same private swap as any other.
 *
 * What others can see is the trip: an amount leaving a vault, and the Gloam wallet taking
 * it and adding it on the other network. Not that a coin was bought with it. From Solana,
 * where the private account itself shows, that ties the account to the Gloam wallet.
 *
 * Every step is written down before the next one starts, so a closed app carries on from
 * where it was. Whatever fails, the money is in one of three places that belong to the
 * person, and the end says which: the private balance it left, their Gloam wallet, or the
 * private balance on the coin's network. What a bridge gives back to a Solana account lands
 * at its own address, in the open, and is made private again from there.
 *
 * From Starknet it is Circle that carries it, to the person's own Gloam wallet on Base. A
 * coin that trades on Base is bought there. For one that trades elsewhere the money stops on
 * Base first: private there, then on over the bridge like any other cash on Base.
 *
 * SOL held privately on Solana is sold the same way, without the buy at the end: the bridge
 * takes the SOL and lands dollars in the Gloam wallet on Base, and they are made private there.
 *
 * SOL is bought by the trip itself too: the bridge takes the cash and lands SOL at the person's
 * own private account on Solana, in the open, and it is made private from there. That account
 * shows on Solana, and what lands in it. Which private balance paid does not.
 *
 * Pure, with every read and move handed in.
 * Checked by scripts/selftest-far-buy.mts.
 */
import { formatUnits } from 'viem';

import { ofCoin } from '@/data/amounts';
import type { Move } from '@/data/mock';

import { BRIDGE_LANDS, BRIDGE_SOURCES, SOL_LANDS, SOL_SOURCE, type BridgeCoin, type BridgeLand, type BridgeSource } from './bridgeIn';
import { SPONSOR_CHAINS } from './deposit';

/* ------------------------------------------------------------------ which cash, which networks */

/** The bridge's own name for a coin in a vault, or null when it can't take it from there. */
export function bridgeable(chainId: number, symbol: string): { from: BridgeSource; coin: BridgeCoin } | null {
  const from = BRIDGE_SOURCES.find((s) => s.id === chainId);
  const coin = from?.coins.find((c) => c.symbol === symbol && c.stable);
  return from && coin ? { from, coin } : null;
}

/**
 * The network a coin is bought on when the cash is elsewhere: one the bridge lands on, and
 * where Gloam pays the fee to add the money, so nobody needs that network's own coin first.
 */
export function homeFor(on: readonly string[]): BridgeLand | null {
  return BRIDGE_LANDS.find((l) => on.includes(l.name) && SPONSOR_CHAINS.has(l.chainId)) ?? null;
}

/** Where cash from Starknet lands: Circle delivers there, and Gloam pays the fee to add it. */
export const STARKNET_LANDS: BridgeLand = BRIDGE_LANDS.find((l) => l.chainId === 8453)!;

/** Where a coin sold from Solana lands as dollars. */
export const SALE_LANDS: BridgeLand = STARKNET_LANDS;
/** The bridge's own name for a coin held privately on a network with no trading of its own, or null when it can't be sold from there. */
export const sellsAcross = (network: string, symbol: string): { from: BridgeSource; coin: BridgeCoin } | null => (network === SOL_SOURCE.from.name && symbol === SOL_SOURCE.coin.symbol ? SOL_SOURCE : null);

/** Where a coin that trades on none of our networks is bought by moving cash there, as itself. Null: it isn't. */
export const buysAcross = (symbol: string): BridgeLand | null => (symbol === SOL_LANDS.symbol ? SOL_LANDS : null);

/** About what lands, while an amount is typed: the bridge is asked for its real price only on Next (each one opens an address). A little under what it has quoted. */
export function aboutLands(pays: bigint, from: number, to: number): bigint {
  const same = to >= from ? pays * 10n ** BigInt(to - from) : pays / 10n ** BigInt(from - to);
  const unit = 10n ** BigInt(to);
  const cost = (same * 45n) / 10_000n + (unit * 6n) / 100n;
  return same > cost ? same - cost : 0n;
}

/* ------------------------------------------------------------------ the price it may still buy at */

/** The trip takes a minute or two, and prices move. It buys by itself while the coin costs at most this much more than the review said. */
export const PRICE_ROOM_PERCENT = 3;

/** Whether `out` for `paid` is still the price that was agreed, give or take. */
export function priceHolds(agreed: { paid: string; out: string }, paid: bigint, out: bigint): boolean {
  return out * BigInt(agreed.paid) * 100n >= BigInt(agreed.out) * paid * BigInt(100 - PRICE_ROOM_PERCENT);
}

/** What left another network for a buy, kept with the swap that finished it. */
export type TripPaid = { id: string; chainId: number; asset: string; wei: string };

/* ------------------------------------------------------------------ one, as it is written down */

/** `returning`: the bridge gave it back to the Solana account it left, and it is being made private again. */
export type FarStage = 'leaving' | 'crossing' | 'returning' | 'landed' | 'adding' | 'added' | 'buying';
/**
 * How one ended without the coin. `never`: nothing left. `back`: in the Gloam wallet where it
 * came from. `wallet`: in the Gloam wallet on the coin's network, not private. `cash`: private
 * on the coin's network, not spent. `unsure`: nobody can say yet. On Solana, `home`: private
 * again where it left from. `address`: at that account's own address, not private yet (the coin
 * itself, when it was bought there).
 */
export type FarEnd = 'never' | 'back' | 'home' | 'address' | 'wallet' | 'cash' | 'unsure';

/** A private account on Starknet a buy is paid from, and its cash out: what is burned there, what is to land, and the block on the network it lands on when it set off. */
export type FromStarknet = { id: string; address: string; burn: string; arrives: string; block: string; /** Once Gloam's relay sent it. */ tx?: string };

/** Where the money is made private on the way, before it goes on over the bridge. */
export type FarStop = {
  chainId: number;
  network: string;
  symbol: string;
  asset: string;
  decimals: number;
  /** It has set off again from there: the bridge's number for that, its one-time address, and how much left the vault. */
  on?: { id: string; address: string; amount: string };
};

export type FarBuy = {
  /** The bridge's number for it, and the one-time address the vault pays. From Starknet: a number of its own, and the Gloam wallet it lands in. */
  id: string;
  address: string;
  /** The Gloam wallet it is for. */
  wallet: string;
  at: number;
  /** When the stage it is in began. */
  since: number;
  stage: FarStage;
  /** A coin on its way to being dollars: `to.coin` is what left, and it is over once what landed is private. */
  sale?: true;
  /** `solana`: the private account there it leaves from, by the app's name for it, and its public address. */
  from: { chainId: number; network: string; symbol: string; asset: string; decimals: number; amount: string; solana?: { id: string; address: string }; starknet?: FromStarknet };
  stop?: FarStop;
  to: { chainId: number; network: string; cash: string; asset: string; decimals: number; coin: string; name: string; coinDecimals: number };
  /** The private account on Solana the coin itself lands in, and what waited at its address before. It is bought once that is private. */
  into?: { id: string; address: string; had: string };
  agreed: { paid: string; out: string };
  /** What landed, in the cash's base units. */
  landed?: string;
  /** The deposit it was added with. */
  note?: { id: string; commitment: string };
  /** Its money was seen at the Solana address. */
  back?: true;
  /** Making that private was handed over and may have gone: only then does finding nothing there mean it is private. */
  handed?: true;
  /** The person asked to look again after nothing was there. */
  looked?: true;
  end?: { state: FarEnd; why: string };
};

export type FarDone = { state: 'bought'; got: bigint } | { state: 'sold'; got: bigint } | { state: FarEnd; why: string };

const DIGITS = /^\d{1,40}$/;
const HEX = /^0x[0-9a-fA-F]+$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const STAGES: readonly FarStage[] = ['leaving', 'crossing', 'returning', 'landed', 'adding', 'added', 'buying'];

const isFromStarknet = (s: FromStarknet): boolean =>
  typeof s === 'object' && s !== null && typeof s.id === 'string' && HEX.test(s.address) && [s.burn, s.arrives, s.block].every((n) => DIGITS.test(n)) && (s.tx === undefined || HEX.test(s.tx));
const isInto = (s: NonNullable<FarBuy['into']>, r: FarBuy): boolean => typeof s === 'object' && s !== null && typeof s.id === 'string' && BASE58.test(s.address) && DIGITS.test(s.had) && r.to.asset === SOL_LANDS.token;
const isStop = (s: FarStop): boolean =>
  typeof s === 'object' && s !== null && Number.isSafeInteger(s.chainId) && typeof s.network === 'string' && typeof s.symbol === 'string' && HEX.test(s.asset) && Number.isSafeInteger(s.decimals) && (s.on === undefined || (HEX.test(s.on.id) && HEX.test(s.on.address) && DIGITS.test(s.on.amount)));

function isFarBuy(v: unknown): v is FarBuy {
  const r = v as FarBuy | null;
  return Boolean(
    r && typeof r === 'object' && HEX.test(r.id) && (r.from?.solana ? BASE58.test(r.address) && BASE58.test(r.from.solana.address) && typeof r.from.solana.id === 'string' : HEX.test(r.address)) && HEX.test(r.wallet) && Number.isFinite(r.at) && Number.isFinite(r.since) && STAGES.includes(r.stage) &&
      r.from && DIGITS.test(r.from.amount) && r.to && typeof r.to.coin === 'string' && r.agreed && DIGITS.test(r.agreed.paid) && DIGITS.test(r.agreed.out) &&
      (r.landed === undefined || DIGITS.test(r.landed)) &&
      (r.sale === undefined || (r.sale === true && r.from.solana !== undefined && r.stop === undefined && r.into === undefined)) &&
      (r.into === undefined ? r.to.asset !== SOL_LANDS.token : isInto(r.into, r)) &&
      (r.from.starknet === undefined || isFromStarknet(r.from.starknet)) && (r.stop === undefined || isStop(r.stop)),
  );
}

export const farBuyKey = (wallet: string) => `gloam.far-buy.v1:${wallet.toLowerCase()}`;
export function parseFarBuys(text: string | null, wallet: string): FarBuy[] {
  try {
    const list = JSON.parse(text ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter(isFarBuy).filter((r) => r.wallet.toLowerCase() === wallet.toLowerCase()) : [];
  } catch {
    return [];
  }
}
export const withFarBuy = (list: readonly FarBuy[], r: FarBuy): FarBuy[] => [r, ...list.filter((x) => x.id !== r.id)].sort((a, b) => b.at - a.at);

/** Still on its way to the stop, or there and not gone on yet. */
export const toStop = (r: Pick<FarBuy, 'stop'>): boolean => r.stop !== undefined && !r.stop.on;
/** Where the money lands next, and as what. */
export const landsNext = (r: Pick<FarBuy, 'stop' | 'to'>): { chainId: number; network: string; cash: string; asset: string; decimals: number } =>
  toStop(r) ? { chainId: r.stop!.chainId, network: r.stop!.network, cash: r.stop!.symbol, asset: r.stop!.asset, decimals: r.stop!.decimals } : r.to;
/** Where it last set off from, and as what. */
export const setOffFrom = (r: Pick<FarBuy, 'stop' | 'from'>): { chainId: number; network: string; symbol: string; asset: string } => (r.stop?.on ? r.stop : r.from);
/** Circle is carrying it from Starknet, not the bridge. */
export const byCircle = (r: Pick<FarBuy, 'stop' | 'from'>): boolean => r.from.starknet !== undefined && !r.stop?.on;

/** What it lands as is what it was for: nothing is bought after it is private. */
const landsAsIs = (r: Pick<FarBuy, 'sale' | 'into'>): boolean => Boolean(r.sale || r.into);
/** The Solana account whose own address its money is at, in the open, and as which coin: one it is coming back to, or the one it was bought into. */
export const openAt = (r: FarBuy): { id: string; address: string; asset: string } | null =>
  r.into && r.stage !== 'returning' ? { id: r.into.id, address: r.into.address, asset: r.to.asset } : r.from.solana ? { ...r.from.solana, asset: r.from.asset } : null;

/** What could come to a Solana account's own address because of it, while it isn't over: the coin it buys, or its refund. */
const mayLand = (r: FarBuy): string[] => [...(r.into ? [`${r.into.id}:${r.to.asset}`] : []), ...(r.from.solana ? [`${r.from.solana.id}:${r.from.asset}`] : [])];
/** From Starknet, and what Circle carries hasn't been seen landing. */
const withCircle = (r: FarBuy): boolean => byCircle(r) && (r.stage === 'leaving' || r.stage === 'crossing');
/**
 * One on its way that could bring the same coin to the same address, or null. What lands there has no
 * name on it, so a coin is bought into it one trip at a time, and Circle carries one at a time to a wallet.
 */
export const crowded = (list: readonly FarBuy[], r: FarBuy): FarBuy | null =>
  list.find((x) => x.id !== r.id && !x.end && (((x.into || r.into) && mayLand(x).some((at) => mayLand(r).includes(at))) || (withCircle(x) && withCircle(r) && landsNext(x).chainId === landsNext(r).chainId))) ?? null;

/** How far it is, for its page. */
export function farSteps(r: Pick<FarBuy, 'from' | 'to' | 'stage' | 'stop' | 'sale' | 'into'>): string[] {
  if (r.stage === 'returning') return [`Leaving ${r.from.network}`, `Coming back to ${r.from.network}`, 'Private again'];
  return [`Leaving ${r.from.network}`, ...(r.stop ? [`Crossing to ${r.stop.network}`] : []), `Crossing to ${r.to.network}`, 'Making it private', ...(landsAsIs(r) ? [] : [`Buying ${r.to.coin}`])];
}
export function farAt(r: Pick<FarBuy, 'stage' | 'stop' | 'sale' | 'into'>): number {
  if (r.stage === 'returning') return 1;
  if (toStop(r)) return r.stage === 'leaving' ? 0 : 1;
  const past = r.stop ? 1 : 0;
  // Setting off again from the stop is part of the second crossing.
  return past + (r.stage === 'leaving' ? past : r.stage === 'crossing' ? 1 : r.stage === 'landed' || r.stage === 'adding' || landsAsIs(r) ? 2 : 3);
}

export const FAR_ENDS: Record<FarEnd, string> = { never: 'Nothing was taken', back: 'It came back', home: 'It came back', address: 'It came back', wallet: 'Not bought yet', cash: 'Not bought', unsure: 'Not confirmed yet' };
export const farEndTitle = (r: Pick<FarBuy, 'sale' | 'into'>, state: FarEnd): string => (r.sale && state === 'wallet' ? 'Sold, not private yet' : r.into && state === 'address' ? 'Bought, not private yet' : FAR_ENDS[state]);

/** Its row in Activity until it is over. Bought, the swap's own row tells it; sold, the two ends of the trip do (./history foldTrips). */
export const FAR_ROW = 'far-';
export function farMove(r: FarBuy): Move {
  return {
    id: `${FAR_ROW}${r.id}`,
    kind: 'swap',
    who: `${r.sale ? 'Selling' : 'Buying'} ${r.to.coin}`,
    at: r.at,
    usd: r.sale ? Number(formatUnits(BigInt(r.landed ?? r.agreed.out), r.to.decimals)) : Number(formatUnits(BigInt(r.from.amount), r.from.decimals)),
    coin: 'USDC',
    symbol: r.sale ? r.to.cash : r.to.coin,
    network: r.to.network,
    gave: { symbol: r.from.symbol, amount: ofCoin(BigInt(r.from.amount), r.from.decimals, r.from.symbol) },
    state: 'arriving',
    eta: r.end ? farEndTitle(r, r.end.state) : farSteps(r)[farAt(r)],
  };
}

/**
 * Whether making `amount` of a coin at a Solana account's own address private by hand settled this
 * one: its money was seen there, or what was there is what a refund would be (all of it, less at
 * most a tenth). Anything else was other money, and the refund is still to come. A coin bought
 * into the account was always seen there first.
 */
export function backByHand(r: FarBuy, account: string, asset: string, amount: bigint): boolean {
  const there = r.end?.state === 'address' ? openAt(r) : null;
  if (there?.id !== account || there.asset !== asset) return false;
  if (r.into) return r.back === true;
  const sent = BigInt(r.from.amount);
  return r.back === true || (amount <= sent && amount * 10n >= sent * 9n);
}

/* ------------------------------------------------------------------ one step at a time */

export type FarDeps = {
  /** Where the bridge says it is, and the transaction it landed with. Null: no answer. */
  order: (r: FarBuy) => Promise<{ stage: 'waiting' | 'moving' | 'done' | 'failed' | 'refunded'; outTx: string | null } | null>;
  /** What is on the bridge's one-time address now. Null: no answer. */
  atAddress: (r: FarBuy) => Promise<bigint | null>;
  /** What sits at that Solana account's own address (openAt), in the open. Null: no answer. */
  atHome: (r: FarBuy) => Promise<bigint | null>;
  /** Makes that private. Safe to ask for twice. `none`: nothing was there to hand over. */
  putBack: (r: FarBuy) => Promise<void | 'none'>;
  /** What the landing transaction paid the Gloam wallet. Null while it can't be read. */
  paid: (r: FarBuy, tx: string) => Promise<bigint | null>;
  /** The cash in the Gloam wallet on the coin's network. Null: no answer. */
  inWallet: (r: FarBuy) => Promise<bigint | null>;
  /** Adds it privately. `began` is called with the deposit before anything is sent. */
  add: (r: FarBuy, amount: bigint, began: (note: { id: string; commitment: string }) => Promise<void>) => Promise<void>;
  /** Whether the vault has that deposit. Null: no answer. */
  has: (r: FarBuy) => Promise<boolean | null>;
  /** Sends what was made private at the stop on to the coin's network. `began` is called with the bridge's order before anything is sent. */
  goOn: (r: FarBuy, amount: bigint, began: (on: NonNullable<FarStop['on']>) => Promise<void>) => Promise<void>;
  /** The price now for all of what landed, or why there can't be one. */
  price: (r: FarBuy, amount: bigint) => Promise<{ out: bigint; quote: unknown } | { stop: string }>;
  buy: (r: FarBuy, amount: bigint, quote: unknown) => Promise<{ got: bigint; refunded: boolean }>;
  /** What became of a buy the app closed on: never sent, bought, given back, or not known yet. */
  bought: (r: FarBuy) => Promise<{ state: 'open' } | { state: 'bought'; got: bigint } | { state: 'refunded' } | { state: 'unknown' }>;
  keep: (r: FarBuy) => Promise<void>;
  now: () => number;
  /** A failure that is no proof nothing went out. */
  maybe: (e: unknown) => boolean;
  /** The buy is over and didn't happen, its money back in the balance or held for it. */
  over: (e: unknown) => boolean;
};

/** How much of what is at the address the trip brought, when some was waiting there before: whichever reading is nearer to what was agreed. */
export function landedOf(there: bigint, had: bigint, agreed: bigint): bigint {
  const off = (x: bigint) => (x > agreed ? x - agreed : agreed - x);
  return there > had && off(there - had) < off(there) ? there - had : there;
}

/** `r`: what is written down about it now, when a step that ends or waits changed that. */
export type FarStep = { go: FarBuy } | { end: FarDone; r?: FarBuy } | { wait: number; why?: string; r?: FarBuy };

const MIN = 60_000;
/** A cash out nobody can find after this never went. Ethereum can hold one back for longer. */
const lostAfter = (r: FarBuy) => (setOffFrom(r).chainId === 1 ? 40 : 12) * MIN;
/** From Starknet, what was signed is good for ten minutes and its delivery takes a few: with no word of it by then, nobody can say it left. */
const NO_WORD = 45 * MIN;
/** One that did leave and still hasn't landed stops being watched after this. */
const NOT_LANDED = 180 * MIN;
/** Still crossing after this: said, and it goes on. */
const SLOW_AFTER = 5 * MIN;
/** A deposit or a buy that shows nothing this long after it began is looked at again. */
const LOST_ADD = 6 * MIN;
const LOST_BUY = 12 * MIN;
/** How often a step is tried again by itself before the person is asked. */
export const TRIES = 4;
const words = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

/**
 * The next step of one. `tries` is how often this stage has failed since the app opened: a
 * step that keeps failing ends with the money where it is, rather than working the phone.
 */
export async function nextFarStep(r: FarBuy, d: FarDeps, tries = 0): Promise<FarStep> {
  const at = d.now();
  const move = async (change: Partial<FarBuy>): Promise<FarStep> => {
    const moved = { ...r, ...change, since: d.now() };
    await d.keep(moved);
    return { go: moved };
  };
  const end = (state: FarEnd, why: string) => ({ end: { state, why } });
  const slow = (wait: number, why = 'This is taking longer than usual. It carries on by itself.'): FarStep => ({ wait, ...(at - r.since > SLOW_AFTER ? { why } : {}) });
  const again = Math.min(60_000, 8_000 * 2 ** tries);
  const left = setOffFrom(r);
  const next = landsNext(r);
  /**
   * What was seen at the Solana address, made private. `handed` is written down before it goes and
   * taken back when surely nothing went, since a network a moment behind can call an address empty too.
   */
  const privately = async (seen: FarBuy, done: FarDone, open: (why: string) => { end: FarDone }): Promise<FarStep> => {
    const going: FarBuy = { ...seen, back: true, handed: true };
    await d.keep(going);
    const still = async (): Promise<FarBuy> => {
      if (seen.handed) return going;
      const here: FarBuy = { ...going, handed: undefined };
      await d.keep(here);
      return here;
    };
    try {
      if ((await d.putBack(going)) !== 'none' || seen.handed) return { end: done, r: going };
      const why = 'Solana doesn’t show it at your address just now.';
      const late = at - seen.since > SLOW_AFTER;
      const here = await still();
      return late && tries + 1 >= TRIES ? { ...open(why), r: here } : { wait: 4_000, ...(late ? { why } : {}), r: here };
    } catch (e) {
      const why = words(e, "It couldn't be made private just now.");
      if (d.maybe(e)) return { wait: 15_000, why, r: going };
      const here = await still();
      return tries + 1 >= TRIES ? { ...open(why), r: here } : { wait: again, why, r: here };
    }
  };

  if (r.stage === 'leaving' || r.stage === 'crossing') {
    const o = await d.order(r);
    if (!o) return slow(4_000);
    if (o.stage === 'refunded' && r.from.solana) return move({ stage: 'returning' });
    if (o.stage === 'refunded') return end('back', `The bridge couldn't take it, so your ${left.symbol} is in your Gloam wallet on ${left.network}. Add it to your private balance from there.`);
    if (o.stage === 'failed') return { wait: 12_000, why: `The bridge couldn't finish it, and is sending your ${left.symbol} back to ${r.from.solana ? left.network : `your Gloam wallet on ${left.network}`}.` };
    // Bought on Solana, what landed is read at the account itself.
    if (o.stage === 'done' && r.into && !toStop(r)) return move({ stage: 'landed', landed: undefined });
    if (o.stage === 'done' && o.outTx) {
      const landed = await d.paid(r, o.outTx);
      return landed ? move({ stage: 'landed', landed: landed.toString() }) : slow(3_000);
    }
    if (byCircle(r) && o.stage === 'moving' && at - r.at > NOT_LANDED) return end('unsure', `It left ${left.network} and hasn't landed yet. It comes to your Gloam wallet on ${next.network}, and you can add it to your private balance from there.`);
    // Once it is late, it is asked about less often: each look reads the network it lands on.
    const often = byCircle(r) && at - r.since > SLOW_AFTER ? 20_000 : null;
    if (o.stage !== 'waiting') return r.stage === 'leaving' ? move({ stage: 'crossing' }) : slow(often ?? 3_000);
    // The bridge hasn't seen it. Only the address itself can say that nothing was ever paid to it.
    if (byCircle(r)) {
      if (at - r.since > NO_WORD) return end('unsure', `Nobody can say yet whether it left. If it did, your ${next.cash} lands in your Gloam wallet on ${next.network}. If it didn't, it's still in your private balance on ${left.network}.`);
    } else if (r.stage === 'leaving' && at - r.since > lostAfter(r)) {
      const there = await d.atAddress(r);
      if (there === 0n) return r.stop ? end('cash', `It didn't go on to ${r.to.network}. Your ${left.symbol} is in your private balance on ${left.network}.`) : end('never', `Nothing left your private balance on ${left.network}.`);
    }
    return slow(often ?? (r.stage === 'leaving' ? 5_000 : 3_000));
  }

  if (r.stage === 'returning') {
    const there = await d.atHome(r);
    if (there === null) return slow(4_000);
    const home = end('home', `The bridge couldn't take it, so your ${r.from.symbol} is in your private balance on ${r.from.network} again.`);
    if (there > 0n) return privately(r, home.end, (why) => end('address', `Your ${r.from.symbol} is back on ${r.from.network}, at your own address, and not private yet. ${why}`));
    if (r.handed) return home;
    if (at - r.since < SLOW_AFTER) return { wait: 4_000 };
    if (r.back || r.looked) return end('unsure', `The bridge sent your ${r.from.symbol} back to ${r.from.network}, but it isn't at your own address now. If you made it private yourself, it's in your private balance.`);
    return end('address', `The bridge says it sent your ${r.from.symbol} back to ${r.from.network}, but it isn't there yet. Look again in a while.`);
  }

  if (r.stage === 'landed' && r.into && !toStop(r)) {
    const { coin } = r.to;
    const there = await d.atHome(r);
    if (there === null) return slow(4_000);
    if (there === 0n) {
      if (r.handed) return { end: { state: 'bought', got: BigInt(r.landed ?? r.agreed.out) } };
      if (at - r.since < SLOW_AFTER) return { wait: 4_000 };
      return end('unsure', `Your ${coin} landed on ${r.to.network}, but it isn't at your account's address now. If you made it private yourself, it's in your private balance.`);
    }
    const had = BigInt(r.into.had);
    // What waited there before is still all there is: the network just hasn't shown it yet.
    if (!r.back && there <= had && at - r.since < SLOW_AFTER) return { wait: 4_000 };
    const landed = r.back && r.landed ? r.landed : landedOf(there, had, BigInt(r.agreed.out)).toString();
    return privately({ ...r, landed }, { state: 'bought', got: BigInt(landed) }, (why) => end('address', `Your ${coin} is on ${r.to.network}, at your own address, and not private yet. ${why}`));
  }

  const amount = BigInt(r.landed ?? '0');

  if (r.stage === 'landed') {
    const there = await d.inWallet(r);
    if (there === null) return slow(4_000);
    if (there < amount) {
      if (at - r.since < SLOW_AFTER) return { wait: 3_000 };
      return end('unsure', `Your ${next.cash} landed on ${next.network}, but it isn't in your Gloam wallet any more. If you added it yourself, it's in your private balance.`);
    }
    const adding: { now: FarBuy | null } = { now: null };
    try {
      await d.add(r, amount, async (note) => {
        adding.now = { ...r, stage: 'adding', note, since: d.now() };
        await d.keep(adding.now);
      });
    } catch (e) {
      // It may have gone: the vault says, on the next look.
      if (adding.now && d.maybe(e)) return { go: adding.now };
      const why = words(e, "It couldn't be added just now.");
      if (adding.now) await d.keep(r);
      if (tries + 1 >= TRIES) return end('wallet', `Your ${next.cash} is in your Gloam wallet on ${next.network}. ${why}`);
      return { wait: again, why };
    }
    return move({ stage: 'added', ...(adding.now ? { note: adding.now.note } : {}) });
  }

  if (r.stage === 'adding') {
    const has = await d.has(r);
    if (has) return move({ stage: 'added' });
    if (has === false && at - r.since > LOST_ADD) {
      const there = await d.inWallet(r);
      // Not there after a good while, and the money still in the wallet: that deposit never went.
      if (there !== null && there >= amount) return move({ stage: 'landed', note: undefined });
      // Gone from the wallet, and still not with that deposit: it was used some other way.
      if (there !== null && at - r.since > 2 * LOST_ADD && (await d.has(r)) === false)
        return end('unsure', `Your ${next.cash} landed on ${next.network}, but it isn't in your Gloam wallet any more. If you added it yourself, it's in your private balance.`);
    }
    return slow(4_000);
  }

  const kept = `Your ${next.cash} is in your private balance on ${next.network}.`;

  if (r.stage === 'added' && toStop(r)) {
    const off: { now: FarBuy | null } = { now: null };
    try {
      await d.goOn(r, amount, async (on) => {
        off.now = { ...r, stage: 'leaving', stop: { ...r.stop!, on }, landed: undefined, note: undefined, since: d.now() };
        await d.keep(off.now);
      });
    } catch (e) {
      // It may have gone: the bridge says, on the next look.
      if (off.now && d.maybe(e)) return { go: off.now };
      const why = words(e, "It couldn't go on just now.");
      if (off.now) await d.keep(r);
      return tries + 1 >= TRIES ? end('cash', `${why} ${kept}`) : { wait: again, why };
    }
    return off.now ? { go: off.now } : { wait: again };
  }

  if (r.stage === 'buying') {
    const was = await d.bought(r);
    if (was.state === 'bought') return { end: { state: 'bought', got: was.got } };
    if (was.state === 'refunded') return end('cash', `The buy didn't go through. ${kept}`);
    if (was.state === 'open') return move({ stage: 'added' });
    if (at - r.since > LOST_BUY) return end('unsure', "Nobody can say yet whether it was bought. Your balance shows it once it lands, or gets the money back within the hour.");
    return slow(4_000);
  }

  // What was sold is dollars now, and private.
  if (r.sale) return { end: { state: 'sold', got: amount } };

  // added: private on the coin's network. The price is asked again, for exactly what landed.
  let price: Awaited<ReturnType<FarDeps['price']>>;
  try {
    price = await d.price(r, amount);
  } catch (e) {
    const why = words(e, "Couldn't get a price just now.");
    return tries + 1 >= TRIES ? end('cash', `${why} ${kept}`) : { wait: again, why };
  }
  if ('stop' in price) return end('cash', `${price.stop} ${kept}`);
  if (!priceHolds(r.agreed, amount, price.out)) return end('cash', `${r.to.name} went up more than ${PRICE_ROOM_PERCENT}% while your money was on its way, so it wasn't bought. ${kept}`);
  const buying: FarBuy = { ...r, stage: 'buying', since: d.now() };
  await d.keep(buying);
  try {
    const done = await d.buy(buying, amount, price.quote);
    return done.refunded ? end('cash', `The buy didn't go through. ${kept}`) : { end: { state: 'bought', got: done.got } };
  } catch (e) {
    if (d.maybe(e)) return { go: buying };
    const why = words(e, "It couldn't be bought just now.");
    if (d.over(e)) return end('cash', why);
    if (tries + 1 >= TRIES) return end('cash', `${why} ${kept}`);
    await d.keep({ ...r, since: at });
    return { wait: again, why };
  }
}

/** Takes one all the way, from wherever it is. Null when it was stopped. */
export async function followFar(
  r: FarBuy,
  d: FarDeps,
  p: { live: () => boolean; changed: (r: FarBuy, why: string | null) => void; sleep: (ms: number) => Promise<unknown> },
): Promise<{ r: FarBuy; end: FarDone } | null> {
  let tries = 0;
  for (;;) {
    if (!p.live()) return null;
    let step: FarStep;
    try {
      step = await nextFarStep(r, d, tries);
    } catch {
      // A read that failed changes nothing.
      step = { wait: 6_000 };
    }
    if (!p.live()) return null;
    if ('r' in step && step.r) r = step.r;
    if ('end' in step) return { r, end: step.end };
    if ('go' in step) {
      if (step.go.stage !== r.stage) tries = 0;
      r = step.go;
      p.changed(r, null);
      continue;
    }
    // Only the steps that work the phone count: a slow bridge is waited for as long as it takes.
    if (step.why && (r.stage === 'landed' || r.stage === 'added' || r.stage === 'returning')) tries++;
    p.changed(r, step.why ?? null);
    await p.sleep(step.wait);
  }
}
