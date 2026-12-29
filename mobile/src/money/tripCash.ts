/** The cash a buy was paid for with on another network (./farBuy TripPaid): its name, its places and where it was. */
import { CHAIN_ASSETS, CHAIN_NETWORK, SOLANA_ID, STARKNET_ID } from './chains/assets';
import { moneyNetwork } from './config';
import type { TripPaid } from './farBuy';

export function tripCash(t: TripPaid | undefined): { symbol: string; decimals: number; network: string } | null {
  if (!t || !/^\d+$/.test(t.wei)) return null;
  const chain = t.chainId === SOLANA_ID ? 'solana' : t.chainId === STARKNET_ID ? 'starknet' : null;
  if (chain) {
    const a = CHAIN_ASSETS[chain].find((x) => x.id === t.asset && x.stable);
    return a ? { symbol: a.symbol, decimals: a.decimals, network: CHAIN_NETWORK[chain] } : null;
  }
  const net = moneyNetwork(t.chainId);
  const token = net?.stables.find((x) => x.address.toLowerCase() === t.asset.toLowerCase());
  return net && token ? { symbol: token.symbol, decimals: token.decimals, network: net.name } : null;
}
