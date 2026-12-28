import { useEffect, useState } from 'react';

import { kindOf } from '@/data/cash';

import { MONEY_NETWORKS } from './config';
import { useMoney } from './MoneyProvider';

/** Ethereum's own gas makes a small trade there cost more than it is worth, so it is offered last. */
export const lastResort = (chainId: number) => chainId === 1;

/**
 * The coins that can be bought and sold from the private balance, each with the networks
 * where there is cash to trade it for. Empty where trading is off, null until it is known.
 */
export function useTradable(): Map<string, string[]> | null {
  const { swapCoins } = useMoney();
  const [on, setOn] = useState<Map<string, string[]> | null>(null);
  const ready = Boolean(swapCoins);
  useEffect(() => {
    if (!swapCoins) return;
    let live = true;
    const nets = [...MONEY_NETWORKS].sort((a, b) => Number(lastResort(a.chainId)) - Number(lastResort(b.chainId)));
    void Promise.all(nets.map((net) => swapCoins(net.chainId).then((list) => list.map((t) => t.symbol), () => []))).then((lists) => {
      if (!live) return;
      const by = new Map<string, string[]>();
      lists.forEach((symbols, i) => {
        if (!symbols.some((s) => kindOf(s) === 'cash')) return;
        for (const s of symbols) if (kindOf(s) === 'coins') by.set(s, [...(by.get(s) ?? []), nets[i]!.name]);
      });
      setOn(by);
    });
    return () => {
      live = false;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps -- the function is rebuilt on every refresh; what it answers is not
  return on;
}
