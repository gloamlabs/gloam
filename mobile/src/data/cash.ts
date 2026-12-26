/**
 * What counts as cash: the coins that stand for money, each network's dollars and
 * Circle's euro. Everything else has a price that moves, so Home shows it apart.
 */
import { CHAIN_ASSETS } from '@/money/chains/assets';
import { MONEY_NETWORKS } from '@/money/config';

const CASH = new Set([
  ...MONEY_NETWORKS.flatMap((n) => n.stables.map((t) => t.symbol)),
  ...Object.values(CHAIN_ASSETS).flatMap((list) => list.filter((a) => a.stable).map((a) => a.symbol)),
  'EURC',
]);

export type Kind = 'cash' | 'coins';

export const kindOf = (symbol: string): Kind => (CASH.has(symbol) ? 'cash' : 'coins');
