"use client";

import { useQueries } from "@tanstack/react-query";
import type { Address } from "viem";
import { useNetwork } from "@/components/app/NetworkProvider";
import { useLiveMarkets } from "@/hooks/useLiveMarkets";
import { useCoingeckoMarks } from "@/hooks/useCoingeckoMarks";
import { useAppAccount } from "@/lib/demo";
import { depositsPaused } from "@/lib/depositsPause";
import { SPONSOR_CHAINS } from "@/lib/embeddedGas";
import { EMBEDDED_CONNECTOR_ID } from "@/lib/embeddedWallet";
import { nothingOnSelected, pickOffer, type HeldOn, type NetworkRead, type Offer } from "@/lib/firstDeposit";
import { COINGECKO_MARKED } from "@/lib/markedTokens";
import { networkName, type GloamNetwork } from "@/lib/networks";
import { isTempoWallet } from "@/lib/tempoWallet";
import { knownTokens, nativeTokenFor } from "@/lib/tokens";
import { feedUnitUsd, shownBalanceGroup, type PriceFeeds } from "@/lib/unifiedBalance";
import { feeInStablecoin, readWalletOn, type WalletOnNetwork } from "@/lib/walletOn";

const NATIVE = "0x0000000000000000000000000000000000000000";
const MARKED = new Set(COINGECKO_MARKED.map((t) => t.address.toLowerCase()));
const FRESH_MS = 60_000;
/** A network that hasn't answered by then counts as failed, so one slow network doesn't hold the offer back. */
const GIVE_UP_MS = 8_000;

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.finally(() => clearTimeout(t)), new Promise<T>((_, no) => (t = setTimeout(() => no(new Error("timeout")), ms)))]);
}

/** A network's answer as the rules read it (lib/firstDeposit): each asset over zero, priced from the page's own feeds. */
function heldOn(net: GloamNetwork, on: WalletOnNetwork, feeds: PriceFeeds): HeldOn[] {
  const known = knownTokens(net.chainId);
  const rows: HeldOn[] = on.tokens.flatMap(({ address, raw }) => {
    const t = known.find((x) => x.address.toLowerCase() === address.toLowerCase());
    if (!t || raw <= 0n) return [];
    const { usd, pending } = feedUnitUsd(net, address, feeds);
    return [{ id: t.id, symbol: t.symbol, decimals: t.decimals, raw, usd: usd === null ? null : (Number(raw) / 10 ** t.decimals) * usd, pricing: pending }];
  });
  if (on.nativeAddable > 0n && on.native !== null) {
    const { usd, pending } = feedUnitUsd(net, NATIVE, feeds);
    rows.push({ id: "eth", symbol: nativeTokenFor(net.chainId).symbol, decimals: 18, raw: on.native, usd: usd === null ? null : (Number(on.nativeAddable) / 1e18) * usd, pricing: pending });
  }
  return rows;
}

/**
 * The connected wallet's money on another mainnet, when this one has nothing to
 * add: the app opens on one network, so a wallet with USDC on Base saw $0 on
 * Robinhood Chain. One call per network, together, only when `on`, and kept a
 * minute. With the wallet on another network than the one picked, the picked
 * one is read here too, since the page's own reads wait for the switch.
 *
 * Null while nothing is found, a read runs, or one failed: the page never says
 * there is nothing, it only offers what a network answered.
 */
export function useWalletElsewhere({ address, on, nothingHere, watch = false }: {
  address: Address | undefined;
  /** The page wants it: signed in, and (on Home) no private balance yet. */
  on: boolean;
  /** Every balance on the picked network is read and there is nothing to add (lib/firstDeposit nothingToAdd). */
  nothingHere: boolean;
  /** Look again each minute while the page is on screen: money sent to the right address on the wrong network turns up here. */
  watch?: boolean;
}): Offer | null {
  const { network, settled, solana, starknet, stellar } = useNetwork();
  const { chainId, connector, demo } = useAppAccount();
  const onProduct = chainId === network.chainId;
  // a Tempo passkey account lives on Tempo alone: it can't be moved to another network
  const enabled =
    on && Boolean(address) && !demo && settled && !solana && !starknet && !stellar && !network.testnet && !isTempoWallet(connector) && (onProduct ? nothingHere : true);
  const group = enabled ? (shownBalanceGroup(network) ?? []) : [];
  const nets = group.filter((n) => (n.key === network.key ? !onProduct : !depositsPaused(n)));

  const reads = useQueries({
    queries: nets.map((net) => ({
      queryKey: ["wallet-on", net.key, address?.toLowerCase()],
      queryFn: () => within(readWalletOn(net, address!), GIVE_UP_MS),
      staleTime: FRESH_MS,
      retry: 1,
      refetchInterval: watch ? FRESH_MS : (false as const),
    })),
  });

  const { data: feed, isPlaceholderData: marketsPending } = useLiveMarkets(enabled);
  const marked = reads.some((r) => r.data?.tokens.some((t) => t.raw > 0n && MARKED.has(t.address.toLowerCase())));
  const { marks, pending: marksPending } = useCoingeckoMarks(marked);
  if (!enabled) return null;

  const feeds: PriceFeeds = {
    ethUsd: feed?.ethUsd ?? null,
    hypeUsd: feed?.hypeUsd ?? null,
    bnbUsd: feed?.bnbUsd ?? null,
    eurUsd: feed?.eurUsd ?? null,
    markets: marketsPending ? [] : (feed?.markets ?? []),
    marketsPending,
    marks,
    marksPending,
  };
  const embedded = connector?.id === EMBEDDED_CONNECTOR_ID;
  const known: NetworkRead[] = nets.map((net, i) => {
    const r = reads[i];
    const data = r?.data;
    return {
      key: net.key,
      name: networkName(net),
      chainId: net.chainId,
      testnet: net.testnet,
      state: data ? "read" : r?.isError ? "failed" : "reading",
      held: data ? heldOn(net, data, feeds) : [],
      feeCoin: feeInStablecoin(net) || (embedded && SPONSOR_CHAINS.has(net.chainId)) ? null : net.primaryAsset.symbol,
      fee: data?.native ?? null,
    };
  });
  if (!onProduct && !nothingOnSelected(network.key, known)) return null;
  return pickOffer(network.key, known);
}
