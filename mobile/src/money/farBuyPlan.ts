/**
 * Pricing and planning a buy whose cash is on another network (./farBuy), and what each
 * step of the trip does for real. Planning reads and proves; nothing is sent until
 * FarBuyProvider's `start`.
 */
import { erc20Abi, formatUnits, isAddressEqual, parseAbiItem, parseUnits, zeroAddress, type Address, type Hex } from 'viem';

import { spentOnChain } from './balance';
import { BRIDGE_LANDS, BRIDGE_MAX_USD, BRIDGE_MIN_USD, bridgeStatus, requestBridgeQuote, requestSolQuote, SOL_LANDS, type BridgeLand, type BridgeQuote, type SolQuote } from './bridgeIn';
import { moneyNetwork, type MoneyNetwork, type MoneyToken } from './config';
import { CHAIN_ASSETS, SOLANA_ID, STARKNET_ID } from './chains/assets';
import { outCosts, outSlack, type OutCosts, type OutDelivery, type OutPrice } from './chains/cashOutTo';
import { CASH_OUT_FEE_BPS, solanaCashOutSplit } from './chains/rules';
import { LEAST_SOL_PUT_BACK } from './chains/solanaPublic';
import { cashOutNet } from './crossChain';
import { clientFor, depositProblem, depositTokens, planDeposit, readFeeCheck, readForDeposit, vaultAbi, type DepositEngine, type DepositPlan } from './deposit';
import { PRICE_ROOM_PERCENT, STARKNET_LANDS, aboutLands, bridgeable, buysAcross, byCircle, landsNext, openAt, priceHolds, sellsAcross, type FarBuy, type FarDeps, type FarStop } from './farBuy';
import { findLanded, notConfirmed } from './landing';
import { logClient } from './logReads';
import { usdPrices } from './prices';
import type { SwapStop } from './prover/types';
import { planCashOut, poolOf, readFeeBps, SpendRefused, type CashOutPlan, type SpendEngine } from './spend';
import { planSwap, quoteSwapOf, SwapEnded, swapRecord, type SwapPlan, type SwapQuoteView, type SwapResult } from './swap';
import type { NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Cash in a private account on Solana: the app's name for the account, its public address, and the token (`asset`, its listed id). */
export type SolanaCash = { id: string; address: string; asset: string; symbol: string; decimals: number };
/** What leaving Starknet costs now: Gloam's two fees, taken on top, and Circle's price to carry it, taken out of what lands. */
export type StarknetCosts = { relayFee: bigint; burnFee: bigint; price: OutPrice };
/** The same on Starknet. `costs`: read now, or null while it is paused. */
export type StarknetCash = SolanaCash & { costs: () => Promise<StarknetCosts | null> };
/** The private account on Solana a coin is bought into, and what waits at its own address already. */
export type IntoSolana = { id: string; address: string; had: bigint };
/** What is being bought, with what, and where. `sale`: the coin itself is what leaves Solana, and dollars are what it is for. `into`: the coin itself is what lands there. */
export type FarAsk = { amountWei: bigint; land: BridgeLand; coin: string; name: string; sale?: true; into?: IntoSolana } & ({ net: MoneyNetwork; token: MoneyToken; solana?: undefined; starknet?: undefined } | { solana: SolanaCash; starknet?: undefined } | { starknet: StarknetCash; solana?: undefined });
export type FarHome = { net: Pick<MoneyNetwork, 'chainId' | 'name'>; cash: { symbol: string; address: string; decimals: number }; coin: Pick<MoneyToken, 'symbol' | 'decimals'> };
/** One of ours: a network with a vault. */
type VaultHome = { net: MoneyNetwork; cash: MoneyToken };

/** The coin's network, its cash and the coin itself, as the app lists them. */
export function homeOf(land: BridgeLand, coin: string): VaultHome & { coin: MoneyToken } {
  const net = moneyNetwork(land.chainId);
  const cash = net?.stables.find((t) => same(t.address, land.token));
  const it = net?.priced.find((t) => t.symbol === coin);
  if (!net || !cash || !it) throw new SpendRefused(`${coin} can't be bought there.`);
  return { net, cash, coin: it };
}

const fees = new Map<number, Promise<number>>();
/** The vault's fee on money leaving it, read once a run for the figures shown while typing. The plan reads it again. */
function feeOf(net: MoneyNetwork): Promise<number> {
  const had = fees.get(net.chainId);
  if (had) return had;
  const read = readFeeBps(clientFor(net), net.pool);
  fees.set(net.chainId, read);
  read.catch(() => fees.delete(net.chainId));
  return read;
}

/** Where the cash is, as the trip is written down with it. */
function cashFrom(q: FarAsk): Omit<FarBuy['from'], 'amount'> {
  if (q.solana) return { chainId: SOLANA_ID, network: 'Solana', symbol: q.solana.symbol, asset: q.solana.asset, decimals: q.solana.decimals, solana: { id: q.solana.id, address: q.solana.address } };
  if (q.starknet) return { chainId: STARKNET_ID, network: 'Starknet', symbol: q.starknet.symbol, asset: q.starknet.asset, decimals: q.starknet.decimals };
  return { chainId: q.net.chainId, network: q.net.name, symbol: q.token.symbol, asset: q.token.address, decimals: q.token.decimals };
}

type VaultAsk = Exclude<FarAsk, { starknet: StarknetCash }>;
/** What reaches the bridge once Gloam's fee to leave is off, and that fee. */
const leaves = (q: VaultAsk, bps: number): { bps: number; receives: bigint } => ({ bps, receives: q.solana ? solanaCashOutSplit(q.amountWei, '').out : cashOutNet(q.amountWei, bps) });

/** Why the bridge won't take this much, or null. */
function bounds(pays: bigint, decimals: number): string | null {
  if (pays < parseUnits(String(BRIDGE_MIN_USD), decimals)) return `Spend a little over $${BRIDGE_MIN_USD} at least`;
  if (pays > parseUnits(String(BRIDGE_MAX_USD), decimals)) return `At most $${BRIDGE_MAX_USD.toLocaleString('en-US')} at once`;
  return null;
}

/** Where cash from Starknet stops on its way to `land`, or null when it lands there. */
export function stopFor(land: Pick<BridgeLand, 'chainId'>): { net: MoneyNetwork; token: MoneyToken } | null {
  if (land.chainId === STARKNET_LANDS.chainId) return null;
  const net = moneyNetwork(STARKNET_LANDS.chainId)!;
  return { net, token: net.stables.find((t) => same(t.address, STARKNET_LANDS.token))! };
}

const PAUSED = 'Moving money out of Starknet is paused for a moment. Pick other cash, or try again soon.';
/** Its fees come out of the amount before the bridge's own least of a dollar, and two leaves room for them. */
const STARKNET_LEAST = 'From Starknet, spend $2 or more';
/** Why this much of what is left of it can't go, or null. */
const starknetBounds = (pays: bigint, decimals: number): string | null => (pays < parseUnits(String(BRIDGE_MIN_USD), decimals) ? STARKNET_LEAST : bounds(pays, decimals));
/** What leaves a Starknet account when `amount` goes in all: Gloam's fees are taken out of it first, then Circle's. */
async function offStarknet(q: { amountWei: bigint; starknet: StarknetCash }): Promise<{ costs: OutCosts; burn: bigint; relayFee: bigint } | string> {
  const now = await q.starknet.costs();
  if (!now) return PAUSED;
  const burn = q.amountWei - now.relayFee - now.burnFee;
  const costs = outCosts(burn, now.price, now.relayFee, now.burnFee);
  return costs ? { costs, burn, relayFee: now.relayFee } : STARKNET_LEAST;
}

/* ------------------------------------------------------------------ a coin sold from Solana */

/** Where it lands and as what, for a coin that is on no network of ours. */
function saleHome(q: FarAsk & { solana: SolanaCash }): VaultHome & Pick<FarHome, 'coin'> {
  const net = moneyNetwork(q.land.chainId);
  const cash = net?.stables.find((t) => same(t.address, q.land.token));
  if (!net || !cash || !sellsAcross('Solana', q.solana.symbol)) throw new SpendRefused(`${q.solana.symbol} on Solana can't be sold here yet.`);
  return { net, cash, coin: { symbol: q.solana.symbol, decimals: q.solana.decimals } };
}

/** Its price now, in dollars. Null: nobody says. */
async function salePrice(symbol: string): Promise<number | null> {
  const id = CHAIN_ASSETS.solana.find((a) => a.symbol === symbol)?.coingecko;
  if (!id) return null;
  return (await usdPrices([id]).catch((): Record<string, number> => ({})))[id] ?? null;
}

/** How much of it that many dollars are at a price. */
export const unitsFor = (cash: bigint, cashDecimals: number, price: number, decimals: number): bigint => parseUnits((Number(formatUnits(cash, cashDecimals)) / price).toFixed(decimals), decimals);

/** What `units` of it are worth at a price, in the dollars it lands as. */
export const worthOf = (units: bigint, decimals: number, price: number, cash: number): bigint => parseUnits((Number(formatUnits(units, decimals)) * price).toFixed(Math.min(cash, 6)), cash);

/** Why this much of it can't be sold, or null. The bridge holds it to the same bounds at its own price. */
function saleBounds(worth: bigint, decimals: number, symbol: string): string | null {
  if (worth < parseUnits(String(BRIDGE_MIN_USD), decimals)) return `Sell a little over $${BRIDGE_MIN_USD} of ${symbol} at least`;
  if (worth > parseUnits(String(BRIDGE_MAX_USD), decimals)) return `At most $${BRIDGE_MAX_USD.toLocaleString('en-US')} at once`;
  return null;
}

/** The bridge pays at least this much of what it is worth, less a few cents of its own, or it isn't sold there. */
const FAIR_PERCENT = 95;
/** Whether what lands is close to the going price. */
export function fairSale(worth: bigint, lands: bigint, decimals: number): boolean {
  return (lands + 10n ** BigInt(decimals) / 10n) * 100n >= worth * BigInt(FAIR_PERCENT);
}

/** A price older than this is asked again before anything is sent: nothing else stops a sale once it has left. */
export const SALE_PRICE_GOOD = 45_000;
/** Whether a new price is as good as the one shown, give or take half a percent. */
export const asGood = (saw: bigint, now: bigint): boolean => now * 1000n >= saw * 995n;

/* ------------------------------------------------------------------ SOL bought into Solana */

type IntoAsk = FarAsk & { into: IntoSolana };
const isInto = (q: FarAsk): q is IntoAsk => q.into !== undefined;
/** Where it lands: the account itself, as the coin itself. */
function solHome(q: IntoAsk): FarHome {
  if (buysAcross(q.coin)?.chainId !== q.land.chainId) throw new SpendRefused(`${q.name} can't be bought there.`);
  const sol = CHAIN_ASSETS.solana.find((a) => a.id === SOL_LANDS.token)!;
  return { net: { chainId: SOL_LANDS.chainId, name: SOL_LANDS.name }, cash: { symbol: sol.symbol, address: sol.id, decimals: sol.decimals }, coin: { symbol: sol.symbol, decimals: sol.decimals } };
}

/** What an order for SOL brings, and what crossing costs in dollars. Throws when the bridge asks well over the going price, or for less than can be made private there. */
async function solOf(order: SolQuote, pays: number): Promise<{ lands: bigint; moving: number }> {
  const lands = parseUnits(order.receive.amount, order.receive.decimals);
  if (lands < LEAST_SOL_PUT_BACK) throw new SpendRefused('That is too little SOL to make private. Buy a little more.');
  const price = await salePrice(SOL_LANDS.symbol);
  const worth = price === null ? null : worthOf(lands, order.receive.decimals, price, 6);
  if (worth !== null && !fairSale(parseUnits(pays.toFixed(6), 6), worth, 6)) throw new SpendRefused('The bridge is asking well over the going price for SOL right now. Try again soon, or buy less at once.');
  const gets = order.receive.usd ?? pays - order.feeUsd;
  return { lands, moving: Math.max(0, pays - gets - (order.appFee?.usd ?? 0)) };
}

const FEE_SMALL = (e: string) => ({ quote: null, stop: { code: 'bridge_bounds' as const, message: e } });

const about = (amountOut: bigint): SwapQuoteView => ({ id: 'about', amountOut, feeBps: 0, impactBps: null, pegBps: null, warnings: [], routerVersion: 3, quotedAt: Date.now() });

/** About what it buys, while the amount is typed. */
export async function quoteFar(q: FarAsk, engine: Pick<SpendEngine, 'swapQuote'>): Promise<{ quote: SwapQuoteView; stop: null } | { quote: null; stop: SwapStop }> {
  if (q.sale && q.solana) {
    const { cash } = saleHome(q);
    const price = await salePrice(q.solana.symbol);
    if (price === null) throw new Error(`Couldn't read the price of ${q.solana.symbol} just now. Try again.`);
    const worth = worthOf(leaves(q, CASH_OUT_FEE_BPS).receives, q.solana.decimals, price, cash.decimals);
    const no = saleBounds(worth, cash.decimals, q.solana.symbol);
    if (no) return FEE_SMALL(no);
    return { quote: about(aboutLands(worth, cash.decimals, cash.decimals)), stop: null };
  }
  const { decimals } = cashFrom(q);
  /** SOL is told from its going price; anything else is priced where it trades. */
  const buys = async (cash: bigint, lands: bigint) => {
    if (!isInto(q)) {
      const home = homeOf(q.land, q.coin);
      return quoteSwapOf({ net: home.net, from: home.cash, to: home.coin, amountWei: lands }, engine);
    }
    const { coin } = solHome(q);
    const price = await salePrice(coin.symbol);
    if (price === null) throw new Error(`Couldn't read the price of ${coin.symbol} just now. Try again.`);
    return { quote: about(unitsFor(aboutLands(cash, decimals, 6), 6, price, coin.decimals)), stop: null };
  };
  const landsAs = isInto(q) ? decimals : homeOf(q.land, q.coin).cash.decimals;
  if (q.starknet) {
    const off = await offStarknet(q);
    if (typeof off === 'string') return FEE_SMALL(off);
    const stop = stopFor(q.land);
    const pays = stop ? cashOutNet(off.costs.arrives, await feeOf(stop.net)) : off.costs.arrives;
    const no = starknetBounds(pays, decimals);
    if (no) return FEE_SMALL(no);
    return buys(pays, stop ? aboutLands(pays, decimals, landsAs) : pays);
  }
  const { receives: pays } = leaves(q, q.solana ? CASH_OUT_FEE_BPS : await feeOf(q.net));
  const no = bounds(pays, decimals);
  if (no) return FEE_SMALL(no);
  return buys(pays, aboutLands(pays, decimals, landsAs));
}

export type FarPlan = {
  ask: FarAsk;
  from: FarBuy['from'];
  home: FarHome;
  /** The cash out of a vault that starts it, proved and dry-run, to the bridge's one-time address. */
  cash: CashOutPlan | null;
  /** The one from a private account on Solana, which is proved as it is sent. */
  solana: { id: string; to: string; asset: string; amount: bigint } | null;
  /** The one from a private account on Starknet, proved as it is sent: what is burned there, at most what may leave, and the block on the network it lands on. */
  starknet?: { id: string; to: Address; burn: bigint; costs: OutCosts; relayFee: bigint; block: bigint };
  /** Where that stops before going on to the coin's network. */
  stop?: FarStop;
  /** Gloam's fee to leave, and what reaches the bridge. `bps` is the vault's: from Starknet, the one it stops at, or 0. */
  fee: { bps: number; receives: bigint };
  /** What moving it costs, in dollars: Circle's fee and the bridge's. */
  moving: number;
  /** Gloam's own part of what the bridge takes, which isn't in `moving`. */
  cut: { bps: number; usd: number };
  /** The bridge's order. One from Starknet has its own only once it goes on from the stop. */
  order: Pick<BridgeQuote, 'requestId' | 'depositAddress'>;
  /** About what lands, and about what that buys. */
  lands: bigint;
  /** In a sale, what lands is what it is sold for. Bought into Solana, it is the coin. */
  quote: Pick<SwapQuoteView, 'amountOut' | 'feeBps'>;
  /** When the bridge gave its price. */
  at: number;
  dryRun: { ok: boolean; detail?: string | null };
};

const MOVED = "The bridge's answer didn't match what you asked for. Nothing was sent. Try again.";
const NO_CUT = { bps: 0, usd: 0 };
const dollars = (wei: bigint, decimals: number) => Number(formatUnits(wei, decimals));

/** Throws when what lands on `net` couldn't be made private there: found out now, while nothing has moved. The balance is what will be there. */
async function mustFit(net: MoneyNetwork, cash: MoneyToken, lands: bigint, owner: Address): Promise<void> {
  const token = depositTokens(net).find((t) => same(t.address, cash.address))!;
  const [reads, fee] = await Promise.all([readForDeposit(net, token, owner), readFeeCheck(net, owner)]);
  const wont = depositProblem(net, token, lands, { ...reads, balance: reads.balance + lands });
  if (wont) throw new SpendRefused(wont);
  if (fee?.missing) throw new SpendRefused(`Your Gloam wallet needs a little ${fee.coin} on ${net.name} for this.`);
}

/** Everything up to the slide for cash on Starknet. The proof is made as it is sent. */
async function planFromStarknet(q: FarAsk & { starknet: StarknetCash }, p: { owner: Address; engine: SpendEngine }): Promise<FarPlan> {
  const vault = isInto(q) ? null : homeOf(q.land, q.coin);
  const home: FarHome = vault ?? solHome(q as IntoAsk);
  const { decimals } = q.starknet;
  const off = await offStarknet(q);
  if (typeof off === 'string') throw new SpendRefused(/[.!?]$/.test(off) ? off : `${off}.`);
  const { arrives } = off.costs;
  const stop = stopFor(q.land);
  const first = moneyNetwork(STARKNET_LANDS.chainId)!;
  const bps = stop ? await readFeeBps(clientFor(stop.net), stop.net.pool) : 0;
  const pays = stop ? cashOutNet(arrives, bps) : arrives;
  const no = starknetBounds(pays, decimals);
  if (no) throw new SpendRefused(`${no}.`);
  // Asked only for its price: the address the money goes to is asked for once it is at the stop.
  const via = stop ? bridgeable(stop.net.chainId, stop.token.symbol)! : null;
  const [quoted, block] = await Promise.all([
    !via ? null : isInto(q) ? requestSolQuote({ from: via.from, coin: via.coin, amount: formatUnits(pays, decimals), account: q.into.address, refundTo: p.owner }, true) : requestBridgeQuote({ from: via.from, coin: via.coin, amount: formatUnits(pays, decimals), land: q.land, wallet: p.owner }),
    clientFor(first).getBlockNumber(),
    stop ? mustFit(stop.net, stop.token, arrives, p.owner) : null,
  ]);
  const sol = vault || !quoted ? null : await solOf(quoted as SolQuote, dollars(pays, decimals));
  const lands = sol?.lands ?? (quoted ? parseUnits(quoted.receive.amount, home.cash.decimals) : arrives);
  const [priced] = vault ? await Promise.all([quoteSwapOf({ net: vault.net, from: vault.cash, to: vault.coin, amountWei: lands }, p.engine), mustFit(vault.net, vault.cash, lands, p.owner)]) : [{ quote: about(lands), stop: null }];
  if (priced.stop) throw new SpendRefused(priced.stop.message);
  const { id, address } = q.starknet;
  return {
    ask: q,
    from: { ...cashFrom(q), amount: q.amountWei.toString(), starknet: { id, address, burn: off.burn.toString(), arrives: arrives.toString(), block: block.toString() } },
    home,
    cash: null,
    solana: null,
    starknet: { id, to: p.owner, burn: off.burn, costs: off.costs, relayFee: off.relayFee, block },
    ...(stop ? { stop: { chainId: stop.net.chainId, network: stop.net.name, symbol: stop.token.symbol, asset: stop.token.address, decimals: stop.token.decimals } } : {}),
    fee: { bps, receives: arrives },
    moving: dollars(off.costs.circle, decimals) + (sol ? sol.moving : stop ? Math.max(0, dollars(pays, decimals) - dollars(lands, home.cash.decimals) - (quoted?.appFee?.usd ?? 0)) : 0),
    cut: quoted?.appFee ?? NO_CUT,
    order: { requestId: newTripId(), depositAddress: p.owner },
    lands,
    quote: priced.quote,
    at: Date.now(),
    dryRun: { ok: true },
  };
}

/** Everything up to the slide for a coin sold from Solana. The proof is made as it is sent. */
async function planSale(q: FarAsk & { solana: SolanaCash }, p: { owner: Address }): Promise<FarPlan> {
  const home = saleHome(q);
  const { net, cash } = home;
  const { id, address, asset, symbol, decimals } = q.solana;
  const via = sellsAcross('Solana', symbol)!;
  const fee = leaves(q, CASH_OUT_FEE_BPS);
  const price = await salePrice(symbol);
  const worth = price === null ? null : worthOf(fee.receives, decimals, price, cash.decimals);
  const no = worth === null ? null : saleBounds(worth, cash.decimals, symbol);
  if (no) throw new SpendRefused(`${no}.`);
  const order = await requestBridgeQuote({ from: via.from, coin: via.coin, amount: formatUnits(fee.receives, decimals), land: q.land, wallet: p.owner, refundTo: address });
  const at = Date.now();
  // What the engine will send for this address is exactly the bridge's order, or nothing goes.
  if (order.depositAddress === address || order.receive.symbol !== q.land.symbol || solanaCashOutSplit(q.amountWei, order.depositAddress).out !== fee.receives) throw new SpendRefused(MOVED);
  const lands = parseUnits(order.receive.amount, cash.decimals);
  if (worth !== null && !fairSale(worth, lands, cash.decimals)) throw new SpendRefused(`The bridge is paying well under the going price for ${symbol} right now. Try again soon, or sell less at once.`);
  await mustFit(net, cash, lands, p.owner);
  return {
    ask: q,
    from: { ...cashFrom(q), amount: q.amountWei.toString() },
    home,
    cash: null,
    solana: { id, to: order.depositAddress, asset, amount: q.amountWei },
    fee,
    moving: Math.max(0, (order.send.usd === null ? order.feeUsd : order.send.usd - dollars(lands, cash.decimals)) - (order.appFee?.usd ?? 0)),
    cut: order.appFee ?? NO_CUT,
    order,
    lands,
    quote: { amountOut: lands, feeBps: 0 },
    at,
    dryRun: { ok: true },
  };
}

/** Everything up to the slide for SOL bought with cash in a vault. */
async function planInto(q: IntoAsk & { net: MoneyNetwork; token: MoneyToken; solana?: undefined; starknet?: undefined }, p: { notes: PhoneNote[]; owner: Address; engine: SpendEngine }): Promise<FarPlan> {
  const home = solHome(q);
  const { net, token, into } = q;
  const via = bridgeable(net.chainId, token.symbol);
  if (!via) throw new SpendRefused(`${token.symbol} on ${net.name} can't buy ${q.name} yet.`);
  const fee = leaves(q, await readFeeBps(clientFor(net), net.pool));
  const pays = fee.receives;
  const no = bounds(pays, token.decimals);
  if (no) throw new SpendRefused(`${no}.`);
  const order = await requestSolQuote({ from: via.from, coin: via.coin, amount: formatUnits(pays, token.decimals), account: into.address, refundTo: p.owner });
  const at = Date.now();
  const [{ lands, moving }, cash] = await Promise.all([
    solOf(order, dollars(pays, token.decimals)),
    planCashOut({ notes: p.notes, net, token, amountWei: q.amountWei, to: order.depositAddress, owner: p.owner, engine: p.engine }),
  ]);
  // The proof pays exactly the bridge's order, or nothing goes.
  if (!isAddressEqual(cash.to, order.depositAddress as Address) || cash.fee.receives !== pays) throw new SpendRefused(MOVED);
  const trip = { id: order.requestId, address: order.depositAddress, land: home.net.name, symbol: home.cash.symbol, got: lands.toString(), decimals: home.cash.decimals, wallet: into.address };
  return { ask: q, from: { ...cashFrom(q), amount: q.amountWei.toString() }, home, cash: { ...cash, trip }, solana: null, fee, moving, cut: order.appFee ?? NO_CUT, order, lands, quote: { amountOut: lands, feeBps: 0 }, at, dryRun: cash.dryRun };
}

/** Nothing but the slide stands between this price and the money going: no price is asked for on the way. */
const pricedOnce = (plan: FarPlan): boolean => Boolean(plan.ask.sale || (plan.ask.into && !plan.stop));

/**
 * Such a price asked again when it is old by the time of the slide. The same plan when it is
 * fresh, the new one when it is as good, and `moved` with the new one to be shown first when it isn't.
 */
export async function freshSale(plan: FarPlan, again: () => Promise<FarPlan>, now = Date.now()): Promise<{ plan: FarPlan; moved: boolean }> {
  if (!pricedOnce(plan) || now - plan.at <= SALE_PRICE_GOOD) return { plan, moved: false };
  const next = await again();
  return { plan: next, moved: !asGood(plan.lands, next.lands) };
}

/** A number for a trip that has no order at a bridge to be known by. */
function newTripId(): Hex {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Everything up to the slide: the bridge's price and address, room in the vault it lands in, the price of the coin there, and the proof that starts it. */
export async function planFar(q: FarAsk, p: { notes: PhoneNote[]; owner: Address; engine: SpendEngine }): Promise<FarPlan> {
  if (q.starknet) return planFromStarknet(q, p);
  if (q.into) {
    if (q.solana) throw new SpendRefused(`Cash on Solana can't buy ${q.coin} yet.`);
    return planInto({ ...q, into: q.into }, p);
  }
  if (q.sale) {
    if (!q.solana) throw new SpendRefused(`${q.name} can't be sold from there.`);
    return planSale(q, p);
  }
  const home = homeOf(q.land, q.coin);
  const from = { ...cashFrom(q), amount: q.amountWei.toString() };
  const via = bridgeable(from.chainId, from.symbol);
  if (!via) throw new SpendRefused(`${from.symbol} on ${from.network} can't buy ${q.name} yet.`);
  const cut = leaves(q, q.solana ? CASH_OUT_FEE_BPS : await readFeeBps(clientFor(q.net), q.net.pool));
  const pays = cut.receives;
  const no = bounds(pays, from.decimals);
  if (no) throw new SpendRefused(`${no}.`);
  const order = await requestBridgeQuote({ from: via.from, coin: via.coin, amount: formatUnits(pays, from.decimals), land: q.land, wallet: p.owner, ...(q.solana ? { refundTo: q.solana.address } : {}) });
  const lands = parseUnits(order.receive.amount, home.cash.decimals);
  const [priced, cash] = await Promise.all([
    quoteSwapOf({ net: home.net, from: home.cash, to: home.coin, amountWei: lands }, p.engine),
    q.solana ? null : planCashOut({ notes: p.notes, net: q.net, token: q.token, amountWei: q.amountWei, to: order.depositAddress, owner: p.owner, engine: p.engine }),
    mustFit(home.net, home.cash, lands, p.owner),
  ]);
  if (priced.stop) throw new SpendRefused(priced.stop.message);
  const all = { ask: q, from, home, fee: cut, moving: Math.max(0, dollars(pays, from.decimals) - dollars(lands, home.cash.decimals) - (order.appFee?.usd ?? 0)), cut: order.appFee ?? NO_CUT, order, lands, quote: priced.quote, at: Date.now() };
  if (q.solana) {
    // What the engine will send for this address is exactly the bridge's order, or nothing goes.
    if (order.depositAddress === q.solana.address || solanaCashOutSplit(q.amountWei, order.depositAddress).out !== pays) throw new SpendRefused(MOVED);
    return { ...all, cash: null, solana: { id: q.solana.id, to: order.depositAddress, asset: q.solana.asset, amount: q.amountWei }, dryRun: { ok: true } };
  }
  // The proof pays exactly the bridge's order, or nothing goes.
  if (!cash || !isAddressEqual(cash.to, order.depositAddress as Address) || cash.fee.receives !== pays) throw new SpendRefused(MOVED);
  const trip = { id: order.requestId, address: order.depositAddress, land: home.net.name, symbol: home.cash.symbol, got: lands.toString(), decimals: home.cash.decimals, wallet: p.owner };
  return { ...all, cash: { ...cash, trip }, solana: null, dryRun: cash.dryRun };
}

/** The one it starts, as it is written down. */
export function farBuyOf(plan: Pick<FarPlan, 'ask' | 'from' | 'home' | 'order' | 'lands' | 'quote' | 'stop'>, wallet: string, now = Date.now()): FarBuy {
  const { ask, home } = plan;
  return {
    id: plan.order.requestId,
    address: plan.order.depositAddress,
    wallet,
    at: now,
    since: now,
    stage: 'leaving',
    ...(ask.sale ? { sale: true as const } : {}),
    from: plan.from,
    ...(plan.stop ? { stop: plan.stop } : {}),
    to: { chainId: home.net.chainId, network: home.net.name, cash: home.cash.symbol, asset: home.cash.address, decimals: home.cash.decimals, coin: home.coin.symbol, name: ask.name, coinDecimals: home.coin.decimals },
    ...(ask.into ? { into: { id: ask.into.id, address: ask.into.address, had: ask.into.had.toString() } } : {}),
    agreed: { paid: plan.lands.toString(), out: plan.quote.amountOut.toString() },
  };
}

/** What the trip needs of the open account (MoneyProvider). */
export type FarPort = {
  account: Address;
  engine: SpendEngine & DepositEngine;
  /** Every one of the account's notes that can be spent, as they are now. */
  notes: () => Promise<PhoneNote[]>;
  store: () => NoteStore;
  leave: (plan: CashOutPlan) => Promise<{ hash: Hex; id: string }>;
  add: (plan: DepositPlan) => Promise<unknown>;
  swap: (plan: SwapPlan) => Promise<SwapResult>;
};

/** What the trip needs of the private accounts on Solana (chains/ChainsProvider). */
export type SolanaPort = {
  /** How much of a listed token sits at an address, in the open. */
  at: (address: string, asset: string) => Promise<bigint>;
  /** Makes what the trip left at that account's own address (./farBuy openAt) private. */
  putBack: (r: FarBuy) => Promise<void | 'none'>;
};

/** What the trip needs of Circle's side of a Starknet cash out. */
export type StarknetPort = { delivery: (tx: string) => Promise<OutDelivery> };

/** A send whose answer got lost, in the kit's words or the chains engine's. */
export const maybeWent = (e: unknown): boolean => notConfirmed(e) || (e instanceof Error && /may still go through/i.test(e.message));

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** What a transaction paid `to` in one token, from its own logs. */
export function paidTo(logs: readonly { address: string; topics: readonly string[]; data: string }[], token: string, to: string): bigint {
  const who = `0x${to.slice(2).toLowerCase().padStart(64, '0')}`;
  return logs.reduce((sum, l) => (same(l.address, token) && l.topics[0] === TRANSFER && l.topics[2]?.toLowerCase() === who && /^0x[0-9a-f]{64}$/i.test(l.data) ? sum + BigInt(l.data) : sum), 0n);
}

const MINTED = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
/** How far past the block it set off at a delivery is looked for: about three hours on Base. */
const MINT_WITHIN = 5_400n;
/** Circle names the transaction itself, most of the time. After this its delivery is looked for where it lands. */
const ASK_CHAIN_AFTER = 90_000;

/** Whether `value` is what this cash out brings: never more than was burned, nor less than agreed by more than its fee can move. */
export function isDelivery(s: { burn: string; arrives: string }, value: bigint): boolean {
  const [burn, arrives] = [BigInt(s.burn), BigInt(s.arrives)];
  return value <= burn && value + 2n * outSlack(burn - arrives) >= arrives;
}

/** The transaction Circle delivered it with, from the network it lands on: money made there for this wallet, of this size, since it set off. Null: not there yet. */
async function deliveredWith(net: MoneyNetwork, r: FarBuy): Promise<string | null> {
  const s = r.from.starknet!;
  const c = clientFor(net);
  const [head, from] = [await c.getBlockNumber(), BigInt(s.block)];
  const last = head < from + MINT_WITHIN ? head : from + MINT_WITHIN;
  for (let a = from; a <= last; a += net.logSpan) {
    const b = a + net.logSpan - 1n;
    const logs = await logClient(net, c, a, head).getLogs({ address: landsNext(r).asset as Address, event: MINTED, args: { from: zeroAddress, to: r.wallet as Address }, fromBlock: a, toBlock: b < last ? b : last });
    const it = logs.find((l) => l.args.value !== undefined && isDelivery(s, l.args.value));
    if (it?.transactionHash) return it.transactionHash;
  }
  return null;
}

/** What the trade is written down with: what left another network for it. */
const tripOf = (r: FarBuy) => ({ id: r.id, chainId: r.from.chainId, asset: r.from.asset, wei: r.from.amount });

/** How much more the bridge may cost by the time the money goes on from its stop than the review said, in percent of it. */
const BRIDGE_ROOM_PERCENT = 2;

/** Each step done for real. `port` is asked for each time: the account can be reading its balance, or be another by then. */
export function farDeps(port: () => FarPort, keep: FarDeps['keep'], solana: () => SolanaPort, starknet: () => StarknetPort): FarDeps {
  const netAt = (chainId: number) => {
    const net = moneyNetwork(chainId);
    if (!net) throw new Error('Not a network in this app');
    return net;
  };
  const home = (r: FarBuy) => {
    const net = netAt(r.to.chainId);
    const all = [...net.stables, ...net.priced];
    return { net, cash: all.find((t) => same(t.address, r.to.asset))!, coin: all.find((t) => t.symbol === r.to.coin)! };
  };
  const held = (chainId: number, token: string, who: string) =>
    clientFor(netAt(chainId))
      .readContract({ address: token as Address, abi: erc20Abi, functionName: 'balanceOf', args: [who as Address] })
      .catch(() => null);
  const seen = (net: MoneyNetwork, commitment: string) =>
    clientFor(net)
      .readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [commitment as Hex] })
      .catch(() => null);
  const deposit = async (r: FarBuy) => {
    const note = (await port().store().list()).find((n) => n.id === r.note?.id) ?? (await port().notes()).find((n) => r.note !== undefined && same(n.commitment, r.note.commitment));
    if (!note) throw new SpendRefused("This phone doesn't have that money's record yet. Pull down on Home to read it again.");
    return note;
  };
  /** The trade written down as every other is, for one that was seen only after the app had closed or stopped waiting. */
  const recorded = async (r: FarBuy, spent: PhoneNote, got: PhoneNote) => {
    const store = port().store();
    const all = (await store.list()) as (PhoneNote & { swapped?: { trip?: { id: string } } })[];
    if (all.some((n) => n.swapped?.trip?.id === r.id)) return;
    const { net, cash, coin } = home(r);
    // Its own transaction, picked out of the vault's logs since the deposit it spent. The deposit's own is never shown for it.
    const find = async (): Promise<string | null> => {
      if (!got.sweptFrom) return null;
      const c = clientFor(net);
      const from = spent.txHash ? await c.getTransactionReceipt({ hash: spent.txHash as Hex }).then((x) => x.blockNumber, () => null) : null;
      const it = await findLanded(c, net, { nullifier: got.sweptFrom.nullifier, notes: [got.commitment] }, from, { looks: 3 });
      return it && it !== 'elsewhere' ? it.hash : null;
    };
    const hash = got.txHash ?? (await find());
    if (!hash) return;
    await store.add([swapRecord({ net, from: cash, to: coin, amountWei: BigInt(r.landed ?? r.agreed.paid), trip: tripOf(r) }, { amountWei: got.amountWei, refunded: false }, hash as Hex)]);
  };
  /** The vault has it; the list its proof is made over can be a few seconds behind. */
  const listed = async (net: MoneyNetwork, note: PhoneNote) => {
    const { engine } = port();
    for (let i = 0; i < 15 && !(await engine.leafOf(poolOf(net), note.commitment)).found; i++) await new Promise((ok) => setTimeout(ok, 2_000));
  };
  return {
    order: async (r) => {
      if (!byCircle(r)) return r.stop?.on ? bridgeStatus(r.stop.on.id, r.stop.on.address) : bridgeStatus(r.id, r.address);
      const { tx } = r.from.starknet!;
      const said = tx ? await starknet().delivery(tx).catch(() => null) : null;
      if (said?.state === 'arrived' && said.tx) return { stage: 'done', outTx: said.tx };
      const outTx = !tx || said?.state === 'arrived' || Date.now() - r.since > ASK_CHAIN_AFTER ? await deliveredWith(netAt(landsNext(r).chainId), r) : null;
      if (outTx) return { stage: 'done', outTx };
      return { stage: tx ? 'moving' : 'waiting', outTx: null };
    },
    atAddress: (r) => (r.stop?.on ? held(r.stop.chainId, r.stop.asset, r.stop.on.address) : r.from.solana ? solana().at(r.address, r.from.asset).catch(() => null) : held(r.from.chainId, r.from.asset, r.address)),
    atHome: async (r) => {
      const it = openAt(r);
      if (!it) return 0n;
      const there = await solana().at(it.address, it.asset).catch(() => null);
      // Less SOL than can be made private is nothing: an address can hold a few lamports for good.
      return there !== null && it.asset === 'sol' && there < LEAST_SOL_PUT_BACK ? 0n : there;
    },
    putBack: async (r) => {
      if (openAt(r)) return solana().putBack(r);
    },
    paid: async (r, tx) => {
      if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) return null;
      const at = landsNext(r);
      const got = await clientFor(netAt(at.chainId))
        .getTransactionReceipt({ hash: tx as Hex })
        .catch(() => null);
      return got?.status === 'success' ? paidTo(got.logs, at.asset, r.wallet) || null : null;
    },
    inWallet: (r) => held(landsNext(r).chainId, landsNext(r).asset, r.wallet),
    add: async (r, amount, began) => {
      const at = landsNext(r);
      const net = netAt(at.chainId);
      const { engine, account } = port();
      const token = depositTokens(net).find((t) => same(t.address, at.asset))!;
      const plan = await planDeposit(net, token, amount, account, engine);
      const note: PhoneNote = { ...plan.note, trip: r.id };
      await began({ id: note.id, commitment: note.commitment });
      await port().add({ ...plan, note });
    },
    has: async (r) => {
      if (!r.note) return false;
      const there = await seen(netAt(landsNext(r).chainId), r.note.commitment);
      if (there) await port().store().update(r.note.id, { sweepPending: false, sendFailed: undefined }).catch(() => undefined);
      return there;
    },
    goOn: async (r, amount, began) => {
      const at = landsNext(r);
      const net = netAt(at.chainId);
      const token = net.stables.find((t) => same(t.address, at.asset))!;
      const via = bridgeable(net.chainId, token.symbol)!;
      const { engine, account } = port();
      const note = { ...(await deposit(r)), sweepPending: false };
      const pays = cashOutNet(amount, await readFeeBps(clientFor(net), net.pool));
      const ask = { from: via.from, coin: via.coin, amount: formatUnits(pays, token.decimals) };
      const order = r.into ? await requestSolQuote({ ...ask, account: r.into.address, refundTo: account }) : await requestBridgeQuote({ ...ask, land: BRIDGE_LANDS.find((l) => l.chainId === r.to.chainId)!, wallet: account });
      const lands = parseUnits(order.receive.amount, r.to.decimals);
      if (r.into) {
        if (!priceHolds({ paid: '1', out: r.agreed.out }, 1n, lands)) throw new SpendRefused(`${r.to.name} went up more than ${PRICE_ROOM_PERCENT}% while your money was on its way, so it wasn't bought.`);
      } else if (lands * 100n < BigInt(r.agreed.paid) * BigInt(100 - BRIDGE_ROOM_PERCENT)) throw new SpendRefused(`Moving it on to ${r.to.network} costs more than it did.`);
      await listed(net, note);
      const cash = await planCashOut({ notes: [note], net, token, amountWei: amount, to: order.depositAddress, owner: account, engine });
      // The proof pays exactly the bridge's order, or nothing goes.
      if (!isAddressEqual(cash.to, order.depositAddress as Address) || cash.fee.receives !== pays) throw new SpendRefused(MOVED);
      if (!cash.dryRun.ok) throw new SpendRefused(cash.dryRun.detail ?? 'The network says this would fail.');
      await began({ id: order.requestId, address: order.depositAddress, amount: amount.toString() });
      await port().leave({ ...cash, trip: { id: r.id, order: order.requestId, address: order.depositAddress, land: r.to.network, symbol: r.to.cash, got: lands.toString(), decimals: r.to.decimals, wallet: r.into?.address ?? account } });
    },
    price: async (r, amount) => {
      const { net, cash, coin } = home(r);
      const q = await quoteSwapOf({ net, from: cash, to: coin, amountWei: amount }, port().engine);
      if (!q.stop) return { out: q.quote.amountOut, quote: q.quote };
      return { stop: /[.!?]$/.test(q.stop.message) ? q.stop.message : `${q.stop.message}.` };
    },
    buy: async (r, amount, quote) => {
      const { net, cash, coin } = home(r);
      const { engine, account } = port();
      const note = { ...(await deposit(r)), sweepPending: false };
      await listed(net, note);
      const plan = await planSwap({ notes: [note], net, from: cash, to: coin, amountWei: amount, quote: quote as SwapQuoteView, owner: account, engine });
      const done = await port().swap({ ...plan, trip: tripOf(r) });
      // It went through, and the vault doesn't show yet which way: that is asked until it does.
      if (done.unseen) throw new Error("The network hasn't shown it yet. It may still go through.");
      return { got: done.amountOutWei, refunded: done.refunded };
    },
    bought: async (r) => {
      const net = netAt(r.to.chainId);
      const note = await deposit(r);
      const made = (await port().store().list()).filter((n) => n.sweptFrom?.id === note.id);
      if (!(await spentOnChain(net, [note])).has(note.id)) return { state: made.length ? 'unknown' : 'open' };
      for (const n of made) {
        if (!(await seen(net, n.commitment))) continue;
        if (n.id.startsWith('sw-')) {
          await recorded(r, note, n).catch(() => undefined);
          return { state: 'bought', got: BigInt(n.amountWei) };
        }
        if (n.id.startsWith('swr-')) return { state: 'refunded' };
      }
      return { state: 'unknown' };
    },
    keep,
    now: Date.now,
    maybe: maybeWent,
    over: (e) => e instanceof SwapEnded,
  };
}
