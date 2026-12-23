"use client";

import { useMemo } from "react";
import { useReadContract, useReadContracts } from "wagmi";
import { isShieldDeployed, shieldPoolAbi } from "@/lib/shield";
import { limitGatedAssetsFor, openGatedFromReads } from "@/lib/tokens";
import { useNetwork } from "@/components/app/NetworkProvider";

const NONE: ReadonlySet<string> = new Set();

/**
 * The gated assets (BDX on BNB Chain; AI, ORBIO and native ETH on
 * Robinhood Chain) whose deposit limit is open on the active network's vault, as
 * lowercase addresses, read live from the pool every minute. Pass it to
 * addableTokensFor / isAddableToken / isNativeAddable. Empty while unread, on a
 * read error, and on a chain with no such asset, so Add never offers an asset the
 * vault would refuse. AI and ORBIO are delisted, so Add never offers them
 * whatever this says; a private swap out of either still follows it (lib/vaultSwap
 * offeredSwapAssets), since its refund note lands in the vault.
 */
export function useOpenGatedTokens(): ReadonlySet<string> {
  return useOpenGated().open;
}

/** The same, and whether every gated asset's limit is read: until it is, "Add takes nothing this wallet holds" isn't known. */
export function useOpenGated(active = true): { open: ReadonlySet<string>; read: boolean } {
  const { network } = useNetwork();
  const gated = useMemo(() => limitGatedAssetsFor(network.chainId), [network.chainId]);
  const pool = network.pool;
  const enabled = active && gated.length > 0 && Boolean(pool) && isShieldDeployed();
  const query = { enabled, refetchInterval: 60_000 };
  const { data: limitsOn } = useReadContract({
    address: pool ?? undefined,
    abi: shieldPoolAbi,
    functionName: "depositLimitsOn",
    chainId: network.chainId,
    query,
  });
  const { data: limits } = useReadContracts({
    contracts: pool
      ? gated.map((t) => ({
          address: pool,
          abi: shieldPoolAbi,
          functionName: "depositLimit" as const,
          args: [t.address] as const,
          chainId: network.chainId,
        }))
      : [],
    query,
  });
  return useMemo(() => {
    if (!enabled) return { open: NONE, read: true };
    if (limitsOn === undefined || !limits) return { open: NONE, read: false };
    const read = gated.map((_, i) => {
      const r = limits[i];
      return r?.status === "success" ? (r.result as readonly [bigint, bigint]) : undefined;
    });
    return { open: openGatedFromReads(gated, Boolean(limitsOn), read), read: !read.includes(undefined) };
  }, [enabled, limitsOn, limits, gated]);
}
