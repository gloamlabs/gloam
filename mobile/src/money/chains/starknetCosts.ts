/**
 * What moving USDC out of a private account on Starknet to Base costs now, for a buy that is
 * paid with it (money/farBuyPlan): Gloam's fee on the cash out, its fee on the burn, and the
 * price of carrying it. Null while any part of that is off. What is sent is checked against
 * what was shown again, inside the engine (scripts/chains/cctpOut).
 */
import { STARKNET_LANDS } from '../farBuy';
import type { StarknetCosts } from '../farBuyPlan';
import type { OutPrice } from './cashOutTo';
import { chains as engine } from './index';
import type { StarknetRelay } from './types';

export function starknetCostsFrom(relay: Pick<StarknetRelay, 'on' | 'funded' | 'fees'>, out: { on: boolean; burnFee: bigint; prices: Record<number, OutPrice> }): StarknetCosts | null {
  const fee = relay.fees.usdc;
  const price = out.prices[STARKNET_LANDS.chainId];
  return relay.on && relay.funded && fee != null && out.on && price ? { relayFee: BigInt(fee), burnFee: out.burnFee, price } : null;
}

const GOOD_MS = 20_000;
const had = new Map<string, { at: number; costs: Promise<StarknetCosts | null> }>();

/** Read at most every 20 seconds an account, so typing an amount asks once. `act` runs it with the account open. */
export function readStarknetCosts(id: string, act: <T>(id: string, run: () => Promise<T>, reread?: boolean) => Promise<T>): Promise<StarknetCosts | null> {
  const was = had.get(id);
  if (was && Date.now() - was.at < GOOD_MS) return was.costs;
  const costs = Promise.all([act(id, () => engine.starknet.relay(id), false), engine.starknet.outFees()]).then(([relay, out]) => starknetCostsFrom(relay, out));
  const mine = { at: Date.now(), costs };
  had.set(id, mine);
  // An answer that didn't come, or said it is paused, is asked for again next time.
  const drop = () => {
    if (had.get(id) === mine) had.delete(id);
  };
  costs.then((c) => (c ? undefined : drop()), drop);
  return costs;
}
