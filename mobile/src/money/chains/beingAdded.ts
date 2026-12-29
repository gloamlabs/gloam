import { useMemo } from 'react';

import { useFarBuys } from '@/money/FarBuyProvider';

import { CHAIN_ASSETS, type ChainAsset } from './assets';
import { useBringing } from './BringInProvider';
import type { ChainAccount } from './ChainsProvider';

/**
 * Accounts whose money at their own address is being made private by itself: USDC brought to
 * Starknet, SOL being bought, or money a bridge is giving back to Solana after a buy that
 * couldn't happen. No button offers to do it a second time.
 */
export function useBeingAdded(): ReadonlySet<string> {
  const bringing = useBringing();
  const { list } = useFarBuys();
  return useMemo(() => new Set([...bringing, ...list.flatMap((r) => (r.end ? [] : [r.from.solana?.id, r.into?.id].filter((x) => x !== undefined)))]), [bringing, list]);
}

/** Under this, Starknet's fee takes about all of it, so Home doesn't ask. */
const WORTH_ADDING = 500_000n;

/** The coins at an account's own address that can be made private now, dollars first. */
export function toAdd(a: Pick<ChainAccount, 'chain' | 'waiting'>): readonly ChainAsset[] {
  return CHAIN_ASSETS[a.chain].filter((x) => (a.waiting?.[x.id] ?? 0n) >= (a.chain === 'starknet' ? WORTH_ADDING : 1n)).sort((x, y) => Number(y.stable) - Number(x.stable));
}
