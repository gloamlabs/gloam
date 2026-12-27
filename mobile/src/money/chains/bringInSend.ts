/**
 * Paying for a move into Starknet from the Gloam wallet (./bringIn says the
 * whole way): everything up to the slide, read only, then the send. The record
 * of it is on the phone before the wallet is asked for the transaction that
 * takes the money, so a lost answer or a closed app never loses track of it.
 * Checked by scripts/selftest-bring-in.mts.
 */
import { erc20Abi, formatUnits, serializeTransaction, type Address, type PublicClient } from 'viem';

import { MONEY_SEND_LIVE } from '../../data/flags';
import { GLOAM_ORIGIN, type MoneyNetwork } from '../config';
import {
  chainTxGasCap,
  clientFor,
  DepositRefused,
  gasBudget,
  gasCoin,
  ownFee,
  simulateDeposit,
  type DepositToken,
  type FeeCheck,
  type SendTx,
  type Simulation,
} from '../deposit';
import { blockNow, receiptOf } from '../landing';
import { FEE_MANAGER, feeBudget, planFeeToken, setFeeTokenData } from '../tempoFee';
import { timedFetch } from '../timedFetch';
import { randomBytes } from '../vault/random';
import {
  bringCosts,
  bringFrom,
  bringInfoFrom,
  bringProblem,
  burnCalls,
  orderThatFits,
  readOrder,
  TOKEN_MESSENGER,
  type BringCall,
  type BringCosts,
  type BringIn,
  type BringInfo,
  type BringOrder,
  type BringSource,
  type BringToken,
} from './bringIn';

const TEMPO = 4217;
/** Gas where it can't be read from a dry run: well past what each call uses. */
const APPROVE_GAS = 120_000n;
const PAY_GAS = 400_000n;
/** Tempo charges more for new storage. */
const TEMPO_GAS = 1_500_000n;
/** An order this old is asked for again before it is paid. */
const ORDER_MS = 45_000;

type Get = typeof timedFetch;

/** Gloam's fee and Circle's, now. Off when they can't be read. */
export async function readBringInfo(get: Get = timedFetch): Promise<BringInfo> {
  const res = await get(`${GLOAM_ORIGIN}/api/starknet/cctp`).catch(() => null);
  return bringInfoFrom(res?.ok ? res.json : null);
}

/** One order from the bridge, through gloam.trade, checked before anything here sees it. */
export async function askOrder(p: { source: BringSource; token: BringToken; amount: bigint; account: string; wallet: string }, get: Get = timedFetch): Promise<BringOrder> {
  const res = await get(`${GLOAM_ORIGIN}/api/starknet/cctp/relay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chainId: p.source.chainId, symbol: p.token.symbol, amount: formatUnits(p.amount, 6), account: p.account, sender: p.wallet }),
  }).catch(() => {
    throw new DepositRefused("Couldn't reach the bridge. Check your connection and try again.");
  });
  const said = (res.json as { error?: { message?: unknown } } | null)?.error?.message;
  if (!res.ok) throw new DepositRefused(typeof said === 'string' ? said : "The bridge couldn't make a route right now. Try again.");
  return readOrder(res.json, p);
}

export type BringPlan = {
  net: MoneyNetwork;
  source: BringSource;
  token: BringToken;
  wallet: Address;
  account: { id: string; address: string };
  /** USDC burned to the account, base units. */
  amount: bigint;
  /** What leaves the wallet, in its own coin's base units. */
  pay: bigint;
  costs: BringCosts;
  /** What the bridge keeps (an order only), in USDC base units. */
  bridge: bigint;
  /** Gloam's fee to bring it in and to add it, base units. */
  fees: { bring: bigint; add: bigint };
  order: BringOrder | null;
  calls: BringCall[];
  simulation: Simulation;
  /** The network's own fee at most; null when it couldn't be read. Tempo's is paid in a dollar coin. */
  gas: { coin: string; cost: bigint | null; missing: FeeCheck | null };
  at: number;
};

const toUsdc = (v: bigint, decimals: number) => (decimals >= 6 ? v / 10n ** BigInt(decimals - 6) : v * 10n ** BigInt(6 - decimals));

/**
 * Everything up to the slide: Gloam's and Circle's fees, the bridge's order
 * where there is one, the calls, a dry run of them, and the network's fee.
 * `typed`: dollars, in the coin's base units. Throws in words fit to show.
 */
export async function planBringIn(
  p: { net: MoneyNetwork; token: DepositToken; typed: bigint; wallet: Address; account: { id: string; address: string }; addFee: bigint; maxAdd: bigint | null },
  opts: { client?: PublicClient; get?: Get; now?: () => number } = {},
): Promise<BringPlan> {
  const way = bringFrom(p.net.chainId, p.token.address);
  if (!way) throw new DepositRefused(`${p.token.symbol} on ${p.net.name} can't go to Starknet yet.`);
  const { source, token } = way;
  const client = opts.client ?? clientFor(p.net);
  const now = opts.now ?? Date.now;
  const [info, holds, gasBalance, fees] = await Promise.all([
    readBringInfo(opts.get),
    client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [p.wallet] }),
    p.net.chainId === TEMPO ? Promise.resolve(null) : client.getBalance({ address: p.wallet }).catch(() => null),
    client.estimateFeesPerGas().catch(() => null),
  ]);
  const bps = info.bps[source.domain];
  if (!info.on || bps === undefined) throw new DepositRefused('Moving money to Starknet is paused for a moment. Try again shortly.');
  // Tempo takes its own fee in dollars, out of the same balance.
  const back = p.net.chainId === TEMPO ? feeBudget(fees?.maxFeePerGas ?? 0n) : 0n;
  const balance = holds > back ? holds - back : 0n;
  if (p.typed > holds) throw new DepositRefused('More than your wallet holds.');

  let amount = toUsdc(p.typed, token.decimals);
  const check = () => {
    const costs = bringCosts(amount, bps, info.fee, p.addFee);
    const problem = bringProblem(amount, costs, info.fee, p.maxAdd);
    if (problem || !costs) throw new DepositRefused(`${problem}.`);
    return costs;
  };
  let costs = check();
  let order: BringOrder | null = null;
  let calls: BringCall[];
  let pay = p.typed;
  if (source.route === 'order') {
    const ask = (a: bigint) => askOrder({ source, token, amount: a, account: p.account.address, wallet: p.wallet }, opts.get);
    order = await ask(amount);
    if (order.pay > balance) {
      // All of it: the bridge's fee comes out of what goes.
      amount = orderThatFits(amount, toUsdc(order.pay, token.decimals) + 1n, toUsdc(balance, token.decimals));
      costs = check();
      order = await ask(amount);
      if (order.pay > balance) throw new DepositRefused("With the bridge's fee, that is more than your wallet holds.");
    }
    pay = order.pay;
    calls = order.calls;
  } else {
    const allowance = await client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [p.wallet, TOKEN_MESSENGER] });
    calls = burnCalls({ source, account: p.account.address, amount, bps, allowance });
  }

  const simulation = await simulateDeposit(client, p.wallet, calls);
  const gas = calls.map((c, i) => gasOf(p.net.chainId, c, simulation.gasUsed[i] ?? null));
  const priced = calls.map((c, i) => ({ ...c, gas: gas[i]! }));
  const cost = fees?.maxFeePerGas ? gasBudget(p.net.chainId, gas.reduce((s, g) => s + g, 0n), fees.maxFeePerGas) : null;
  const missing = p.net.chainId !== TEMPO && gasBalance !== null && cost !== null ? ownFee(p.net, gasBalance, cost) : null;
  return {
    net: p.net,
    source,
    token,
    wallet: p.wallet,
    account: p.account,
    amount,
    pay,
    costs,
    bridge: order ? toUsdc(pay, token.decimals) - amount : 0n,
    fees: { bring: info.fee, add: p.addFee },
    order,
    calls: priced,
    simulation,
    gas: { coin: gasCoin(p.net), cost, missing: missing?.missing ? missing : null },
    at: now(),
  };
}

/** What a call goes out with: what the dry run used and a fifth, else a wide guess, never past the network's own cap. */
function gasOf(chainId: number, c: BringCall, used: bigint | null): bigint {
  const guess = chainId === TEMPO ? TEMPO_GAS : c.kind === 'approve' ? APPROVE_GAS : PAY_GAS;
  const gas = used === null ? guess : (used * 12n) / 10n;
  const cap = chainTxGasCap(chainId);
  return gas > cap ? cap : gas;
}

export type BringDeps = {
  sendTx: SendTx;
  /** Writes the record down. It must be on the phone before this resolves. */
  keep: (r: BringIn) => Promise<void>;
  drop: (id: string) => Promise<void>;
  client?: PublicClient;
  get?: Get;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  live?: boolean;
};

/**
 * Sends a planned move and returns its record once it is out, or may be: from
 * there ./bringInFollow takes it the rest of the way. Throws only when nothing
 * left the wallet.
 */
export async function sendBringIn(plan: BringPlan, deps: BringDeps): Promise<BringIn> {
  if (!(deps.live ?? MONEY_SEND_LIVE)) throw new DepositRefused('Sending is switched off in this build. Everything up to the send was checked.');
  if (!plan.simulation.ok) throw new DepositRefused(`${plan.net.name} says this wouldn't go through. Nothing was sent.`);
  if (plan.gas.missing) throw new DepositRefused(`You need a little ${plan.gas.coin} on ${plan.net.name} for the network fee.`);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const get = deps.get ?? timedFetch;
  const client = deps.client ?? clientFor(plan.net);

  const screen = await get(`${GLOAM_ORIGIN}/api/screen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses: [plan.wallet], chainId: plan.net.chainId, asset: plan.token.address, flow: 'deposit' }),
  }).catch(() => null);
  const verdict = screen?.json as { allowed?: boolean; message?: string } | null | undefined;
  if (!screen || !screen.ok || !verdict?.allowed) throw new DepositRefused(verdict?.message ?? "Couldn't check this wallet, so nothing was sent. Check your connection and try again.");

  let { order, calls } = plan;
  if (order && now() - plan.at > ORDER_MS) {
    const fresh = await askOrder({ source: plan.source, token: plan.token, amount: plan.amount, account: plan.account.address, wallet: plan.wallet }, get);
    // Never more than the review said.
    if (fresh.pay > plan.pay) throw new DepositRefused("The bridge's price just moved. Nothing was sent. Go back and check the new amount.");
    order = fresh;
    calls = fresh.calls.map((c) => ({ ...c, gas: plan.calls.find((x) => x.kind === c.kind)?.gas ?? gasOf(plan.net.chainId, c, null) }));
  }

  const [fees, first] = await Promise.all([client.estimateFeesPerGas(), client.getTransactionCount({ address: plan.wallet, blockTag: 'pending' })]).catch(() => {
    throw new DepositRefused(`Couldn't reach ${plan.net.name}. Nothing was sent. Check your connection and try again.`);
  });
  let nonce = first;
  const out = [...calls];
  if (plan.net.chainId === TEMPO) {
    // Tempo's fee comes out of a dollar coin: a wallet that never chose one chooses it first.
    const fee = await planFeeToken(client, plan.wallet, plan.net.stables).catch(() => null);
    if (fee?.action === 'none' && fee.reason === 'no-funds') throw new DepositRefused(`You need a little more in dollars on ${plan.net.name} for the network fee.`);
    if (fee?.action === 'set') out.unshift({ kind: 'approve', to: FEE_MANAGER, data: setFeeTokenData(fee.token), value: 0n, gas: TEMPO_GAS });
  }

  const send = (c: BringCall) =>
    deps.sendTx({
      unsignedTransaction: serializeTransaction({
        type: 'eip1559',
        chainId: plan.net.chainId,
        nonce,
        to: c.to,
        data: c.data,
        value: c.value,
        gas: c.gas ?? gasOf(plan.net.chainId, c, null),
        maxFeePerGas: fees.maxFeePerGas!,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas!,
      }),
      rpcUrl: plan.net.rpc[0]!,
    });

  // What comes before it moves nothing, so it is simply waited for.
  for (const c of out.slice(0, -1)) {
    const hash = await send(c);
    nonce++;
    const receipt = await receiptOf(client, hash, { timeout: 120_000 });
    if (receipt.status !== 'success') throw new DepositRefused(`The approval didn't go through on ${plan.net.name}. Nothing left your wallet.`);
  }

  const block = await blockNow(client);
  const at = now();
  const record: BringIn = {
    v: 1,
    id: order?.id ?? Array.from(randomBytes(12), (b) => b.toString(16).padStart(2, '0')).join(''),
    wallet: plan.wallet.toLowerCase(),
    account: plan.account.id,
    to: plan.account.address,
    chainId: plan.net.chainId,
    paid: formatUnits(order?.pay ?? plan.pay, plan.token.decimals),
    symbol: plan.token.symbol,
    amount: plan.amount.toString(),
    fee: plan.fees.bring.toString(),
    addFee: plan.fees.add.toString(),
    nonce,
    block: block === null ? null : block.toString(),
    at,
    since: at,
    stage: 'sending',
  };
  await deps.keep(record);
  let hash: string;
  try {
    hash = await send(out[out.length - 1]!);
  } catch (e) {
    // The answer can be lost after the network took it: the wallet's next number has then moved on.
    for (let look = 0; look < 3; look++) {
      if (look) await sleep(1_500);
      const next = await client.getTransactionCount({ address: plan.wallet, blockTag: 'pending' }).catch(() => null);
      if (next !== null && next > nonce) return record;
      // Nobody can say: it stays written down, and is looked for.
      if (next === null && look === 2) return record;
    }
    await deps.drop(record.id);
    throw e instanceof Error ? e : new Error(String(e));
  }
  const sent: BringIn = { ...record, stage: 'sent', sent: hash, since: now() };
  // A write that fails here loses nothing: the record already there finds it again.
  await deps.keep(sent).catch(() => {});
  return sent;
}
