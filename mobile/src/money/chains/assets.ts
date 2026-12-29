/**
 * What Gloam lists on Solana, Starknet and Stellar mainnet, as @gloamtrade/sdk's
 * SOLANA_ASSETS and STARKNET_ASSETS have them (checked by
 * scripts/selftest-chain-keys.mts), with CoinGecko ids for the ones that aren't
 * dollars. Kept here so the app's bundle never pulls in the SDK.
 */
import { CHAIN_KEYS, type ChainKey } from './keys';

/** Relay's id for Solana (its own, not an EVM chain id). */
export const SOLANA_ID = 792703809;
/** This app's own number for Starknet, whose real id is too big for a plain number. Below zero, so it is never taken for an EVM network's. */
export const STARKNET_ID = -25;

export type ChainAsset = { id: string; symbol: string; decimals: number; stable: boolean; coingecko?: string };

export const CHAIN_ASSETS: Record<ChainKey, readonly ChainAsset[]> = {
  solana: [
    { id: 'sol', symbol: 'SOL', decimals: 9, stable: false, coingecko: 'solana' },
    { id: 'usdc', symbol: 'USDC', decimals: 6, stable: true },
    { id: 'usdt', symbol: 'USDT', decimals: 6, stable: true },
    { id: 'zec', symbol: 'ZEC', decimals: 8, stable: false, coingecko: 'zcash' },
  ],
  starknet: [{ id: 'usdc', symbol: 'USDC', decimals: 6, stable: true }],
  // Stellar counts every token to seven places.
  stellar: [{ id: 'usdc', symbol: 'USDC', decimals: 7, stable: true }],
};

export type ChainNetwork = 'Solana' | 'Starknet' | 'Stellar';
export const CHAIN_NETWORK: Record<ChainKey, ChainNetwork> = { solana: 'Solana', starknet: 'Starknet', stellar: 'Stellar' };
/** The chain a network's name is for, or null for a vault network. */
export const chainNamed = (network: string): ChainKey | null => CHAIN_KEYS.find((c) => CHAIN_NETWORK[c] === network) ?? null;

/**
 * Whether Gloam is open on Stellar mainnet: true once the app this phone's engine
 * is made from names a mainnet vault (app/src/lib/stellarPrivate/deployment
 * MAIN_VAULT; scripts/selftest-chain-keys.mts checks the two agree). Until then
 * no Stellar account is offered, opened or shown here, and testnet never stands in.
 */
export const STELLAR_OPEN: boolean = false;
/** The chains this app opens private accounts on now. */
export const OPEN_CHAINS: readonly ChainKey[] = CHAIN_KEYS.filter((c) => c !== 'stellar' || STELLAR_OPEN);

/** "Solana and Starknet", "Solana, Starknet and Stellar". */
export function chainList(chains: readonly ChainKey[], last: 'and' | 'or' = 'and'): string {
  const names = chains.map((c) => CHAIN_NETWORK[c]);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}`;
}
