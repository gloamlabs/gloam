import { Platform } from 'react-native';

import { request } from './host';
import type { ChainsPing, ChainsRequest, Opened, SolanaBalances, SolanaHistoryRow, StarknetBalances } from './types';

export type { SolanaHistoryRow } from './types';

function ask<T>(req: ChainsRequest): Promise<T> {
  if (Platform.OS === 'web') return Promise.reject(new Error('Solana and Starknet are in the phone app.'));
  return request<T>(req);
}

const HEX32 = /^[0-9a-f]{64}$/;
function seedHex(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('A private account key is 32 bytes.');
  const hex = Array.from(seed, (b) => b.toString(16).padStart(2, '0')).join('');
  if (!HEX32.test(hex)) throw new Error('A private account key is 32 bytes.');
  return hex;
}

/** The chains engine, in its own hidden WebView (ChainsHost). */
export const chains = {
  ping: () => ask<ChainsPing>({ op: 'ping' }),
  solana: {
    open: (id: string, seed: Uint8Array, snapshot?: string) => ask<Opened>({ op: 'solana.open', id, seed: seedHex(seed), ...(snapshot ? { snapshot } : {}) }),
    balances: (id: string) => ask<SolanaBalances>({ op: 'solana.balances', id }),
    history: (id: string) => ask<{ rows: SolanaHistoryRow[] }>({ op: 'solana.history', id }).then((r) => r.rows),
    close: (id: string) => ask<{ closed: true }>({ op: 'solana.close', id }),
  },
  starknet: {
    open: (id: string, seed: Uint8Array) => ask<Opened>({ op: 'starknet.open', id, seed: seedHex(seed) }),
    balances: (id: string) => ask<StarknetBalances>({ op: 'starknet.balances', id }),
    close: (id: string) => ask<{ closed: true }>({ op: 'starknet.close', id }),
  },
};
