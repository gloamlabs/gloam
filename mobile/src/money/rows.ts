import { useActivity } from '@/activity';
import { holdings } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';
import { balanceRows, useChains } from '@/money/chains/ChainsProvider';
import { useMoney } from '@/money/MoneyProvider';
import { tokenLogo } from '@/money/tokenLogo';

export type Row = { key: string; symbol: string; name: string; network: string; logo: number | undefined; usd: number; old: boolean; /** How much of the coin itself, when it is known. */ units?: number };

/**
 * What the private balance holds, one row per coin, network and vault: the real
 * balance with money live, the sample otherwise. Money left in a network's old
 * vault (from before the post-quantum move) is its own row, listed apart.
 */
export function useRows(): Row[] {
  const money = useMoney();
  const chains = useChains();
  const { coinBalance } = useActivity();
  if (MONEY_LIVE) {
    return balanceRows(money.holdings, chains.holdings)
      .filter((h) => h.usd > 0)
      .sort((a, b) => b.usd - a.usd)
      .map((h) => ({ key: `${h.network}:${h.vault}:${h.symbol}`, symbol: h.symbol, name: h.symbol, network: h.network, logo: tokenLogo(h.symbol), usd: h.usd, old: h.vault === 'old', units: h.units }));
  }
  return holdings.map((h) => ({ key: h.symbol, symbol: h.symbol, name: h.name, network: h.network, logo: h.logo, usd: coinBalance(h.symbol), old: false }));
}
