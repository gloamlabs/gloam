/**
 * What Gloam lists on Solana and Starknet mainnet, as @gloamtrade/sdk's
 * SOLANA_ASSETS and STARKNET_ASSETS have them (checked by
 * scripts/selftest-chain-keys.mts), with CoinGecko ids for the ones that aren't
 * dollars. Kept here so the app's bundle never pulls in the SDK.
 */
import type { ChainKey } from './keys';

export type ChainAsset = { id: string; symbol: string; decimals: number; stable: boolean; coingecko?: string };

export const CHAIN_ASSETS: Record<ChainKey, readonly ChainAsset[]> = {
  solana: [
    { id: 'sol', symbol: 'SOL', decimals: 9, stable: false, coingecko: 'solana' },
    { id: 'usdc', symbol: 'USDC', decimals: 6, stable: true },
    { id: 'usdt', symbol: 'USDT', decimals: 6, stable: true },
    { id: 'zec', symbol: 'ZEC', decimals: 8, stable: false, coingecko: 'zcash' },
  ],
  starknet: [{ id: 'usdc', symbol: 'USDC', decimals: 6, stable: true }],
};

export const CHAIN_NETWORK: Record<ChainKey, 'Solana' | 'Starknet'> = { solana: 'Solana', starknet: 'Starknet' };
