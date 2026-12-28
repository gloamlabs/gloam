/**
 * Pricing and planning a buy whose cash is on another network (./farBuy), and what each
 * step of the trip does for real. Planning reads and proves; nothing is sent until
 * FarBuyProvider's `start`.
 */
import { erc20Abi, formatUnits, isAddressEqual, parseUnits, type Address, type Hex } from 'viem';

import { spentOnChain } from './balance';
import { BRIDGE_MAX_USD, BRIDGE_MIN_USD, bridgeStatus, requestBridgeQuote, type BridgeLand, type BridgeQuote } from './bridgeIn';
import { moneyNetwork, type MoneyNetwork, type MoneyToken } from './config';
import { SOLANA_ID } from './chains/assets';
import { CASH_OUT_FEE_BPS, solanaCashOutSplit } from './chains/rules';
import { cashOutNet } from './crossChain';
import { clientFor, depositProblem, depositTokens, planDeposit, readFeeCheck, readForDeposit, vaultAbi, type DepositEngine, type DepositPlan } from './deposit';
import { aboutLands, bridgeable, type FarBuy, type FarDeps } from './farBuy';
import { notConfirmed } from './landing';
import type { SwapStop } from './prover/types';
import { planCashOut, poolOf, readFeeBps, SpendRefused, type CashOutPlan, type SpendEngine } from './spend';
import { planSwap, quoteSwapOf, SwapEnded, type SwapPlan, type SwapQuoteView, type SwapResult } from './swap';
import type { NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Cash in a private account on Solana: the app's name for the account, its public address, and the token (`asset`, its listed id). */
export type SolanaCash = { id: string; address: string; asset: string; symbol: string; decimals: number };
/** What is being bought, with what, and where. */
export type FarAsk = { amountWei: bigint; land: BridgeLand; coin: string; name: string } & ({ net: MoneyNetwork; token: MoneyToken; solana?: undefined } | { solana: SolanaCash });
export type FarHome = { net: MoneyNetwork; cash: MoneyToken; coin: MoneyToken };

/** The coin's network, its cash and the coin itself, as the app lists them. */
export function homeOf(land: BridgeLand, coin: string): FarHome {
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
  return { chainId: q.net.chainId, network: q.net.name, symbol: q.token.symbol, asset: q.token.address, decimals: q.token.decimals };
}

/** What reaches the bridge once Gloam's fee to leave is off, and that fee. */
const leaves = (q: FarAsk, bps: number): { bps: number; receives: bigint } => ({ bps, receives: q.solana ? solanaCashOutSplit(q.amountWei, '').out : cashOutNet(q.amountWei, bps) });

/** Why the bridge won't take this much, or null. */
function bounds(pays: bigint, decimals: number): string | null {
  if (pays < parseUnits(String(BRIDGE_MIN_USD), decimals)) return `Spend a little over $${BRIDGE_MIN_USD} at least`;
  if (pays > parseUnits(String(BRIDGE_MAX_USD), decimals)) return `At most $${BRIDGE_MAX_USD.toLocaleString('en-US')} at once`;
  return null;
}

/** About what it buys, while the amount is typed. */
export async function quoteFar(q: FarAsk, engine: Pick<SpendEngine, 'swapQuote'>): Promise<{ quote: SwapQuoteView; stop: null } | { quote: null; stop: SwapStop }> {
  const home = homeOf(q.land, q.coin);
  const { decimals } = cashFrom(q);
  const { receives: pays } = leaves(q, q.solana ? CASH_OUT_FEE_BPS : await feeOf(q.net));
  const no = bounds(pays, decimals);
  if (no) return { quote: null, stop: { code: 'bridge_bounds', message: no } };
  const lands = aboutLands(pays, decimals, home.cash.decimals);
  return quoteSwapOf({ net: home.net, from: home.cash, to: home.coin, amountWei: lands }, engine);
}

export type FarPlan = {
  ask: FarAsk;
  from: FarBuy['from'];
  home: FarHome;
  /** The cash out of a vault that starts it, proved and dry-run, to the bridge's one-time address. */
  cash: CashOutPlan | null;
  /** The one from a private account on Solana, which is proved as it is sent. */
  solana: { id: string; to: string; asset: string; amount: bigint } | null;
  /** Gloam's fee to leave, and what reaches the bridge. */
  fee: { bps: number; receives: bigint };
  order: BridgeQuote;
  /** About what lands, and about what that buys. */
  lands: bigint;
  quote: SwapQuoteView;
  dryRun: { ok: boolean; detail?: string | null };
};

const MOVED = "The bridge's answer didn't match what you asked for. Nothing was sent. Try again.";

/** Everything up to the slide: the bridge's price and address, room in the vault it lands in, the price of the coin there, and the proof that starts it. */
export async function planFar(q: FarAsk, p: { notes: PhoneNote[]; owner: Address; engine: SpendEngine }): Promise<FarPlan> {
  const home = homeOf(q.land, q.coin);
  const from = { ...cashFrom(q), amount: q.amountWei.toString() };
  const via = bridgeable(from.chainId, from.symbol);
  if (!via) throw new SpendRefused(`${from.symbol} on ${from.network} can't buy ${q.name} yet.`);
  const cut = leaves(q, q.solana ? CASH_OUT_FEE_BPS : await readFeeBps(clientFor(q.net), q.net.pool));
  const pays = cut.receives;
  const no = bounds(pays, from.decimals);
  if (no) throw new SpendRefused(`${no}.`);
  const token = depositTokens(home.net).find((t) => same(t.address, home.cash.address))!;
  const [order, reads, fee] = await Promise.all([
    requestBridgeQuote({ from: via.from, coin: via.coin, amount: formatUnits(pays, from.decimals), land: q.land, wallet: p.owner, ...(q.solana ? { refundTo: q.solana.address } : {}) }),
    readForDeposit(home.net, token, p.owner),
    readFeeCheck(home.net, p.owner),
  ]);
  const lands = parseUnits(order.receive.amount, home.cash.decimals);
  // What would stop it once it had landed is found out now, while nothing has moved. The balance is what will be there.
  const wont = depositProblem(home.net, token, lands, { ...reads, balance: reads.balance + lands });
  if (wont) throw new SpendRefused(wont);
  if (fee?.missing) throw new SpendRefused(`Your Gloam wallet needs a little ${fee.coin} on ${home.net.name} for this.`);
  const [priced, cash] = await Promise.all([
    quoteSwapOf({ net: home.net, from: home.cash, to: home.coin, amountWei: lands }, p.engine),
    q.solana ? null : planCashOut({ notes: p.notes, net: q.net, token: q.token, amountWei: q.amountWei, to: order.depositAddress, owner: p.owner, engine: p.engine }),
  ]);
  if (priced.stop) throw new SpendRefused(priced.stop.message);
  const all = { ask: q, from, home, fee: cut, order, lands, quote: priced.quote };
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
export function farBuyOf(plan: Pick<FarPlan, 'ask' | 'from' | 'home' | 'order' | 'lands' | 'quote'>, wallet: string, now = Date.now()): FarBuy {
  const { ask, home } = plan;
  return {
    id: plan.order.requestId,
    address: plan.order.depositAddress,
    wallet,
    at: now,
    since: now,
    stage: 'leaving',
    from: plan.from,
    to: { chainId: home.net.chainId, network: home.net.name, cash: home.cash.symbol, asset: home.cash.address, decimals: home.cash.decimals, coin: home.coin.symbol, name: ask.name, coinDecimals: home.coin.decimals },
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
  /** Makes what sits at the account's own address private. */
  putBack: (id: string, asset: string) => Promise<void>;
};

/** A send whose answer got lost, in the kit's words or the chains engine's. */
export const maybeWent = (e: unknown): boolean => notConfirmed(e) || (e instanceof Error && /may still go through/i.test(e.message));

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** What a transaction paid `to` in one token, from its own logs. */
export function paidTo(logs: readonly { address: string; topics: readonly string[]; data: string }[], token: string, to: string): bigint {
  const who = `0x${to.slice(2).toLowerCase().padStart(64, '0')}`;
  return logs.reduce((sum, l) => (same(l.address, token) && l.topics[0] === TRANSFER && l.topics[2]?.toLowerCase() === who && /^0x[0-9a-f]{64}$/i.test(l.data) ? sum + BigInt(l.data) : sum), 0n);
}

/** Each step done for real. `port` is asked for each time: the account can be reading its balance, or be another by then. */
export function farDeps(port: () => FarPort, keep: FarDeps['keep'], solana: () => SolanaPort): FarDeps {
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
  return {
    order: (r) => bridgeStatus(r.id, r.address),
    atAddress: (r) => (r.from.solana ? solana().at(r.address, r.from.asset).catch(() => null) : held(r.from.chainId, r.from.asset, r.address)),
    atHome: async (r) => (r.from.solana ? solana().at(r.from.solana.address, r.from.asset).catch(() => null) : 0n),
    putBack: async (r) => {
      if (r.from.solana) await solana().putBack(r.from.solana.id, r.from.asset);
    },
    paid: async (r, tx) => {
      if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) return null;
      const got = await clientFor(netAt(r.to.chainId))
        .getTransactionReceipt({ hash: tx as Hex })
        .catch(() => null);
      return got?.status === 'success' ? paidTo(got.logs, r.to.asset, r.wallet) || null : null;
    },
    inWallet: (r) => held(r.to.chainId, r.to.asset, r.wallet),
    add: async (r, amount, began) => {
      const { net, cash } = home(r);
      const { engine, account } = port();
      const token = depositTokens(net).find((t) => same(t.address, cash.address))!;
      const plan = await planDeposit(net, token, amount, account, engine);
      const note: PhoneNote = { ...plan.note, trip: r.id };
      await began({ id: note.id, commitment: note.commitment });
      await port().add({ ...plan, note });
    },
    has: async (r) => {
      if (!r.note) return false;
      const there = await seen(netAt(r.to.chainId), r.note.commitment);
      if (there) await port().store().update(r.note.id, { sweepPending: false, sendFailed: undefined }).catch(() => undefined);
      return there;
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
      // The vault has it; the list its proof is made over can be a few seconds behind.
      for (let i = 0; i < 15 && !(await engine.leafOf(poolOf(net), note.commitment)).found; i++) await new Promise((ok) => setTimeout(ok, 2_000));
      const plan = await planSwap({ notes: [note], net, from: cash, to: coin, amountWei: amount, quote: quote as SwapQuoteView, owner: account, engine });
      const done = await port().swap({ ...plan, trip: { id: r.id, chainId: r.from.chainId, asset: r.from.asset, wei: r.from.amount } });
      return { got: done.amountOutWei, refunded: done.refunded };
    },
    bought: async (r) => {
      const net = netAt(r.to.chainId);
      const note = await deposit(r);
      const made = (await port().store().list()).filter((n) => n.sweptFrom?.id === note.id);
      if (!(await spentOnChain(net, [note])).has(note.id)) return { state: made.length ? 'unknown' : 'open' };
      for (const n of made) {
        if (!(await seen(net, n.commitment))) continue;
        if (n.id.startsWith('sw-')) return { state: 'bought', got: BigInt(n.amountWei) };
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
