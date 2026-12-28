import { MONEY_LIVE } from '@/data/flags';
import type { Coin } from '@/data/mock';
import { chainNamed, OPEN_CHAINS } from '@/money/chains/assets';
import { MONEY_NETWORKS } from '@/money/config';

/** The networks Gloam keeps private balances on. */
export type Network = { name: string; logo: number; asset: string };

export const NETWORKS: Network[] = [
  { name: 'Base', logo: require('../../assets/chains/base.png'), asset: 'USDC' },
  { name: 'Ethereum', logo: require('../../assets/chains/ethereum.png'), asset: 'USDC or USDT' },
  { name: 'BNB Chain', logo: require('../../assets/chains/bnb.png'), asset: 'USDT or USDC' },
  { name: 'Elysium', logo: require('../../assets/chains/elysium.png'), asset: 'USDC' },
  { name: 'Solana', logo: require('../../assets/chains/solana.png'), asset: 'USDC' },
  { name: 'Starknet', logo: require('../../assets/chains/starknet.png'), asset: 'USDC' },
  { name: 'Stellar', logo: require('../../assets/chains/stellar.png'), asset: 'USDC' },
  { name: 'Robinhood Chain', logo: require('../../assets/chains/robinhood.png'), asset: 'USDG' },
  { name: 'Tempo', logo: require('../../assets/chains/tempo.png'), asset: 'USDC.e' },
];

/** The networks with a Gloam vault, which share one private address. With real money on, only those the app has a pool on. */
export const PRIVATE_NETWORKS: Network[] = MONEY_LIVE ? NETWORKS.filter((n) => MONEY_NETWORKS.some((m) => m.name === n.name)) : NETWORKS.filter((n) => n.name !== 'Starknet' && n.name !== 'Stellar');

const opened = (name: string) => {
  const chain = chainNamed(name);
  return chain !== null && OPEN_CHAINS.includes(chain);
};

/** Every network a private balance can sit on: the vaults', and Solana and Starknet, whose accounts are their own. What Home, the lists and the default choose from. */
export const HOME_NETWORKS: Network[] = MONEY_LIVE ? NETWORKS.filter((n) => PRIVATE_NETWORKS.includes(n) || opened(n.name)) : PRIVATE_NETWORKS;

/** One of them by name; Base when it isn't one (a default saved before the list changed). */
export function homeNetworkNamed(name: string): Network {
  return HOME_NETWORKS.find((n) => n.name === name) ?? NETWORKS[0];
}

/** Home's "every network" choice. */
export const ALL = 'All networks';

/** A network by name; the first one (Base) when the name is gone. */
export function networkNamed(name: string): Network {
  return NETWORKS.find((n) => n.name === name) ?? NETWORKS[0];
}

/** Where each sample coin sits, so a network can filter the balance and activity. */
export const COIN_NETWORK: Record<Coin, string> = { USDC: 'Base', USDT: 'BNB Chain', USDG: 'Robinhood Chain' };
