/**
 * Delete account's look at the Solana, Starknet and Stellar accounts on this phone: what
 * they still hold, private, waiting at the account's own address (Solana, Starknet) or
 * waiting to be accepted (Stellar).
 * Deleting the account deletes the keys those accounts come from, so a balance
 * that couldn't be read never counts as empty.
 */
import type { Left } from '@/money/accountFunds';

import { CHAIN_ASSETS, CHAIN_NETWORK } from './assets';
import type { Chains } from './ChainsProvider';
import { unitsInput, unitsText } from './rules';

export type ChainsLeft =
  /** Not every account has been read since `since` yet. */
  | { kind: 'reading' }
  /** An account's read since `since` failed, or couldn't look at its own address. */
  | { kind: 'failed' }
  | { kind: 'read'; left: Left[] };

export function chainsLeft(c: Pick<Chains, 'status' | 'accounts' | 'known'>, since: number): ChainsLeft {
  if (c.known === 0) return { kind: 'read', left: [] };
  const fresh = c.accounts.filter((a) => a.readAt >= since);
  if (fresh.some((a) => a.error || a.unlooked)) return { kind: 'failed' };
  if (c.status !== 'ready' || fresh.length < c.known) return { kind: 'reading' };
  const left: Left[] = [];
  for (const a of fresh) {
    const network = CHAIN_NETWORK[a.chain];
    for (const asset of CHAIN_ASSETS[a.chain]) {
      // A dollar coin under a cent doesn't hold a deletion back (as on the other networks); any SOL or ZEC does.
      const floor = asset.stable ? 10n ** BigInt(Math.max(asset.decimals - 2, 0)) : 1n;
      const text = (u: bigint) => (asset.stable ? unitsText(u, asset.decimals, true) : unitsInput(u, asset.decimals));
      const held = a.balances[asset.id] ?? 0n;
      const waiting = a.waiting?.[asset.id] ?? 0n;
      if (held >= floor) left.push({ kind: 'private', symbol: asset.symbol, network, amount: text(held) });
      if (waiting >= floor) left.push({ kind: 'wallet', symbol: asset.symbol, network, amount: text(waiting) });
    }
    if (a.incoming?.length) left.push({ kind: 'arriving', symbol: null, network, amount: null });
  }
  return { kind: 'read', left };
}
