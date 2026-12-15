"use client";

import { useCallback } from "react";
import { formatUnits } from "viem";
import { useLiveMarkets } from "@/hooks/useLiveMarkets";
import { hasCoingeckoMarks, useCoingeckoMarks } from "@/hooks/useCoingeckoMarks";
import { feedUnitUsd } from "@/lib/unifiedBalance";
import { assetDecimals } from "@/lib/shield";
import type { GloamNetwork } from "@/lib/networks";

/**
 * What an amount of a non-dollar asset is worth in dollars, priced as Home
 * prices it (lib/unifiedBalance feedUnitUsd: the gas coin at its feed, WETH at
 * ETH's, EURC at the euro's rate, $GLOAM and the marked tokens at their marks). Null for a dollar
 * stablecoin (its amount already is dollars), for an asset nothing prices, and
 * while its price is still on its way: never a guessed or $0 figure. Reads the
 * price feeds only while `enabled`.
 */
export function useAssetUsd(net: Pick<GloamNetwork, "chainId" | "family">, enabled: boolean): (asset: string, raw: bigint) => number | null {
  const { data, isPlaceholderData } = useLiveMarkets(enabled);
  const { marks, pending } = useCoingeckoMarks(enabled && hasCoingeckoMarks(net.chainId));
  const { chainId, family } = net;
  return useCallback(
    (asset: string, raw: bigint) => {
      const p = feedUnitUsd({ chainId, family }, asset, {
        ethUsd: data?.ethUsd ?? null,
        hypeUsd: data?.hypeUsd ?? null,
        bnbUsd: data?.bnbUsd ?? null,
        eurUsd: data?.eurUsd ?? null,
        markets: data?.markets ?? [],
        marketsPending: isPlaceholderData,
        marks,
        marksPending: pending,
      });
      if (p.usd == null || p.usd === 1) return null;
      const units = Number(formatUnits(raw, assetDecimals(asset)));
      return Number.isFinite(units) ? units * p.usd : null;
    },
    [chainId, family, data, isPlaceholderData, marks, pending]
  );
}

/** "$244.89", "<$0.01": cents always, for an amount someone is about to move. */
export function usdText(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
