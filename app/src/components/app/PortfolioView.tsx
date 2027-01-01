"use client";

import dynamic from "next/dynamic";
import { IntentLink } from "@/components/IntentLink";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useReadContracts } from "wagmi";
import { formatEth } from "@/lib/chain";
import { useAppAccount, useAppBalance, useAppTokenBalances, DEMO_ADDRESS } from "@/lib/demo";
import { useNetwork } from "./NetworkProvider";
import { faucetFor } from "@/lib/faucet";
import { useLiveMarkets } from "@/hooks/useLiveMarkets";
import { useLocalShieldNotes } from "@/hooks/useLocalShieldNotes";
import { useAutoRestoreStatus } from "@/hooks/useAutoRestoreStatus";
import { useTradingSettings } from "@/hooks/useTradingSettings";
import { formatTokenAmount, formatUsd, formatUsdCompact } from "@/lib/markets";
import {
  hasUiMultiplier,
  isAddableToken,
  isDollarStable,
  knownTokens,
  isNativeAddable,
  swapDisplayTokensFor,
  walletDisplayTokensFor,
  type OnchainToken,
} from "@/lib/tokens";
import { isElysiumChainId } from "@/lib/elysium";
import { isBnbChainId } from "@/lib/bnb";
import { COINGECKO_MARKED, hasCoingeckoMarks, useCoingeckoMarks } from "@/hooks/useCoingeckoMarks";
import { useOpenGated } from "@/hooks/useOpenGatedTokens";
import { useWalletElsewhere } from "@/hooks/useWalletElsewhere";
import { homeNudge, nothingToAdd, offerHref, publicMoneyLine } from "@/lib/firstDeposit";
import { openingVault } from "@/lib/vaultOpening";
import { AskToBePaid, MoneyElsewhere } from "./FirstDeposit";
import { useUnifiedBalance } from "@/hooks/useUnifiedBalance";
import {
  feedUnitUsd,
  needsMarks,
  oldVaultElsewhere,
  scopesOf,
  unifiedTotals,
  type BalanceNetwork,
  type PriceFeeds,
  type UnitPrice,
} from "@/lib/unifiedBalance";
import {
  coverageLine,
  coverageOf,
  orderRows,
  primaryAction,
  rowState,
} from "@/lib/homeOverview";
import { splitWalletRows, walletRowValue, walletTotal, type WalletHolding } from "@/lib/portfolioValue";
import { activeSpendableNotes, assetLabel, formatAssetAmount, isNativeAsset, isShieldDeployed, loadWalletNotes, nativeGasReserve } from "@/lib/shield";
import { networkName, type NetworkKey } from "@/lib/networks";
import { isClaimedNote, isSecuredClaim, isUnsecuredClaim } from "@/lib/claimSweep";
import { canExitVaultSwap } from "@/lib/vaultSwap";
import { canExitMontra } from "@/lib/montra";
import { SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_APP } from "@/lib/stellarPrivate/deployment";
import { SwapExit } from "./SwapExit";
import { SealDots } from "@/components/ui/SealDots";
import { AmountToggle } from "@/components/ui/AmountToggle";
import { useHideAmounts } from "@/lib/hideAmounts";
import { ActivityFeed } from "./ActivityFeed";
import { FirstPaymentCard } from "./FirstPaymentCard";
import { MobileBalanceView } from "./MobileBalanceView";
import { RecoveryNudge } from "./RecoveryPanel";
import { OnboardingCard } from "./OnboardingCard";
import { MoveToNewVault } from "./MoveToNewVault";
import { OldVaultElsewhere } from "./OldVaultElsewhere";
import { PaymentNoteLine } from "./PaymentNote";
import { TokenLogo } from "./TokenLogo";
import { HomeBreakdown, NetworkValue, type BreakdownRow, type NoteLine } from "./HomeBreakdown";
import { SidePanel } from "@/components/ui/SidePanel";
import { BRIDGE_DESTINATIONS } from "@/lib/bridge";
import { addAssetHref, pickAddAsset } from "@/lib/vaultHub";
import { SIGN_IN_WORDS } from "@/lib/embeddedWallet";
import { FitText } from "@/components/ui/FitText";

// The swap sheet is most of the bridge code and brings the animation library;
// it loads after the page, for the one row that offers it.
const SwapToStableButton = dynamic(() => import("./BridgeIn").then((m) => m.SwapToStableButton), { ssr: false });

/* Small marks that carry the public / private duality. */
export function LockIcon({ className = "" }: { className?: string }) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function AddIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
export function SendIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M7 17L17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export function ReceiveIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M17 7L7 17M15 17H7V9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export function CashOutIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function QuickAction({
  href,
  label,
  short,
  icon,
  primary = false,
  outline = false,
  disabled = false,
  className = "",
}: {
  href: string;
  label: string;
  /** A phone's name for it, where three share one row. */
  short?: string;
  icon: ReactNode;
  primary?: boolean;
  /** The second of two: a button in its own right, not a quiet link. */
  outline?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const cls = `btn ${primary ? "btn-ink" : outline ? "btn-ghost" : "btn-quiet"} ${className}`;
  const text = short ? (
    <>
      <span className="sm:hidden">{short}</span>
      <span className="max-sm:hidden">{label}</span>
    </>
  ) : (
    label
  );
  if (disabled) {
    return (
      <span className={cls} aria-disabled="true" title="Not live yet">
        {icon}
        {text}
      </span>
    );
  }
  return (
    <IntentLink href={href} className={cls} aria-label={short ? label : undefined}>
      {icon}
      {text}
    </IntentLink>
  );
}

/** On a phone the three share one row, as words without their marks. */
const PHONE_THREE = "btn-lg max-sm:px-1.5 max-sm:[&>svg]:hidden";

/**
 * The private balance's three moves on the Solana and Starknet homes: Add
 * funds (the one primary), Pay and Cash out. The EVM Home draws its own row
 * (HomeActions), led by Pay once there is money to pay with.
 */
export function BalanceActions({ addHref = "/app/vault?tab=shield", disabled = false }: { addHref?: string; disabled?: boolean }) {
  return (
    <div className="mt-8 grid grid-cols-3 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3 lg:mt-10">
      <QuickAction href={addHref} label="Add funds" icon={<AddIcon />} primary disabled={disabled} className={PHONE_THREE} />
      <QuickAction href="/app/vault?tab=move" label="Pay" icon={<SendIcon />} outline disabled={disabled} className={PHONE_THREE} />
      <QuickAction href="/app/vault?tab=move&mode=cashout" label="Cash out" icon={<CashOutIcon />} outline disabled={disabled} className={PHONE_THREE} />
    </div>
  );
}

/**
 * Home's one action row: Pay, Add funds, Cash out, always in that order on a
 * computer. One leads (ink): Pay once there is private money to pay with, Add
 * funds while none is known. On a phone the lead is full width on its own line,
 * the other two side by side under it. The others are tonal, not outlined.
 */
function HomeActions({ lead, addHref, disabled }: { lead: "pay" | "add"; addHref: string; disabled: boolean }) {
  const items = [
    { id: "pay" as const, href: "/app/vault?tab=move", label: "Pay", icon: <SendIcon /> },
    { id: "add" as const, href: addHref, label: "Add funds", icon: <AddIcon /> },
    { id: "cashout" as const, href: "/app/vault?tab=move&mode=cashout", label: "Cash out", icon: <CashOutIcon /> },
  ];
  return (
    <div className="mt-6 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
      {items.map((a) => {
        const primary = a.id === lead;
        const cls = `btn btn-lg cursor-pointer focus-visible:ring-2 focus-visible:ring-foreground/50 focus-visible:ring-offset-2 focus-visible:ring-offset-panel ${
          primary ? "btn-ink col-span-2 max-sm:order-first sm:min-w-[9.5rem]" : "btn-quiet bg-surface hover:bg-surface-2 sm:min-w-[8.5rem]"
        }`;
        if (disabled) {
          return (
            <span key={a.id} className={cls} aria-disabled="true" title="Not live on this network yet">
              {a.icon}
              {a.label}
            </span>
          );
        }
        return (
          <IntentLink key={a.id} href={a.href} className={cls}>
            {a.icon}
            {a.label}
          </IntentLink>
        );
      })}
    </div>
  );
}

/** A row of the wallet card: the gas coin or a token the vault takes. */
type WalletRow = WalletHolding & {
  key: string;
  native: boolean;
  id: string;
  name: string;
  raw: bigint;
  decimals: number;
  change24h: number;
  spark: number[];
  /** Add takes it (the gas coin and the pool's tokens); a stock or swap token can't be added as it is. */
  addable: boolean;
};

/** What a held refund came from, for its line: a name claim, a Montra launch or buy, or a swap. */
function heldRefundWhat(n: { nameClaim?: unknown; montra?: { launch?: unknown } }): string {
  if (n.nameClaim) return "A name claim with this";
  if (n.montra) return n.montra.launch ? "A Montra launch with this" : "A Montra buy with this";
  return "A swap of this";
}

const uiMultiplierAbi = [
  { type: "function", name: "uiMultiplier", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
    >
      <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 px-5 py-6 sm:px-6">
      <p className="text-[14.5px] text-foreground">{title}</p>
      {body && <p className="max-w-[48ch] text-[13.5px] leading-relaxed text-mute">{body}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** "Solana, Starknet and Stellar": the networks with a private balance of their own, not counted in the EVM total. */
const LEFT_OUT = [SOLANA_RINGS_ENABLED ? "Solana" : null, STARKNET_ENABLED ? "Starknet" : null, STELLAR_APP === "mainnet" ? "Stellar" : null].filter(Boolean) as string[];
const LEFT_OUT_NAMES = LEFT_OUT.length > 2 ? `${LEFT_OUT.slice(0, -1).join(", ")} and ${LEFT_OUT.at(-1)}` : LEFT_OUT.join(" and ");
const LEFT_OUT_LINE = LEFT_OUT.length
  ? `${LEFT_OUT_NAMES} ${LEFT_OUT.length === 1 ? "keeps its" : "keep their"} own private balance, not counted here. Pick ${LEFT_OUT.length === 1 ? "it" : "one"} in your account menu to see it.`
  : null;

/** How often the breakdown's "checked 3 h ago" is worked out again, ms. */
const CLOCK_MS = 30_000;

/**
 * Home: the private balance on every network added up, whatever network the
 * wallet is on (lib/unifiedBalance, lib/homeOverview), with Pay, Add funds and
 * Cash out under it and the detail in the breakdown. Then the wallet's public
 * side on the network it is on, and its public activity.
 */
export function PortfolioView() {
  const { address, isConnected, chainId, demo } = useAppAccount();
  const router = useRouter();
  const { network } = useNetwork();
  const onProduct = chainId === network.chainId;
  const wallet = demo ? address || DEMO_ADDRESS : address;
  // The private balance on every network of this kind (mainnets, or testnets), from this browser's
  // notes. The wallet's own network plays no part: the total is the same whichever it is on.
  const unified = useUnifiedBalance(address, isConnected);
  // Test funds exist on the testnets only; a mainnet has no faucet.
  const faucet = faucetFor(network.key);
  const faucetExternal = faucet?.url.startsWith("http") ?? false;
  // Tempo (testnet or mainnet) has no native coin worth counting. Arc's native coin is the
  // same USDC as its ERC-20 row (0x3600...0000), so counting both would show it twice.
  const isTempo = network.family === "tempo" || network.family === "arc";
  const { settings } = useTradingSettings();
  const showBalances = isConnected && Boolean(address);
  const { data: marketData, isPlaceholderData: marketsPending } = useLiveMarkets(showBalances);
  const ethUsd = marketData?.ethUsd ?? null;
  // a euro in dollars: EURC is a euro, never $1, and counts at this rate (unpriced while there is none)
  const eurUsd = marketData?.eurUsd ?? null;
  const markets = useMemo(() => marketData?.markets ?? [], [marketData]);
  // The native gas asset is priced differently per chain: Robinhood is ETH
  // (marked against ETH/USD), Tempo's native currency IS the US dollar, so a
  // unit is worth $1, never the ETH price. The wallet card labels it with the
  // chain's own symbol rather than a hardcoded "ETH".
  const nativeSymbol = network.primaryAsset.symbol;
  const isElysium = isElysiumChainId(network.chainId);
  const isBnb = isBnbChainId(network.chainId);
  // The gas coin's own price: HYPE on Elysium, BNB on BNB Chain, never ETH's.
  const nativeUsdRate: number | null = isTempo
    ? 1
    : isElysium
      ? (marketData?.hypeUsd ?? null)
      : isBnb
        ? (marketData?.bnbUsd ?? null)
        : ethUsd;
  const nativeId = isElysium ? "hype" : isBnb ? "bnb" : "eth";
  const nativeName = isElysium ? "Hyperliquid" : isBnb ? "BNB" : "Ether";
  // $GLOAM and the swap tokens on Robinhood Chain mainnet, and BDX on BNB Chain, priced like Transparency does.
  // also when a network not shown holds one of the tokens they price (the list asked for is fixed, never the holdings)
  const marksNeeded = useMemo(() => needsMarks(unified.holdings), [unified.holdings]);
  const { marks: geckoMarks, pending: geckoPending } = useCoingeckoMarks(showBalances && (hasCoingeckoMarks(network.chainId) || marksNeeded));
  // BDX, or ETH on Robinhood Chain, is offered to Add only once the vault's live limit for it is open.
  const { open: openGated, read: gatedRead } = useOpenGated(showBalances);
  // A mainnet stock token is worth the share price times its uiMultiplier / 1e18 per raw
  // token (splits and dividends move it; balances never rebase), as the private swap marks it.
  const multTokens = useMemo(
    () => swapDisplayTokensFor(network.chainId).filter((t) => hasUiMultiplier(network.chainId, t)),
    [network.chainId]
  );
  const { data: multData, isPending: multsPending } = useReadContracts({
    contracts: multTokens.map(
      (t) => ({ address: t.address, abi: uiMultiplierAbi, functionName: "uiMultiplier", chainId: network.chainId }) as const
    ),
    query: { enabled: showBalances && onProduct && multTokens.length > 0, staleTime: 5 * 60_000 },
  });
  const multiplierOf = useCallback(
    (t: OnchainToken): number | null => {
      const i = multTokens.findIndex((x) => x.address.toLowerCase() === t.address.toLowerCase());
      const r = i >= 0 ? multData?.[i] : undefined;
      return r?.status === "success" ? Number(r.result as bigint) / 1e18 : null;
    },
    [multTokens, multData]
  );
  /**
   * What one unit of a token is worth in dollars, or null when nothing here
   * prices it (a token with no feed; EURC while no euro rate is read): a dollar
   * stablecoin is $1, EURC the euro's dollar rate (a euro is never $1), WETH is
   * ETH's price, a stock its live mark, $GLOAM and the swap tokens CoinGecko's.
   */
  const unitUsd = useCallback(
    (t: OnchainToken): number | null => {
      if (isDollarStable(t)) return 1;
      if (t.peg === "EUR") return eurUsd;
      if (t.id === "weth") return ethUsd;
      const m = markets.find((x) => x.id === t.id);
      if (m?.mark) {
        if (!hasUiMultiplier(network.chainId, t)) return m.mark;
        // Unpriced until the multiplier is read, never the share price alone.
        const mult = multiplierOf(t);
        return mult == null ? null : m.mark * mult;
      }
      return geckoMarks.get(t.address.toLowerCase()) ?? null;
    },
    [ethUsd, eurUsd, markets, geckoMarks, network.chainId, multiplierOf]
  );
  /**
   * The price unitUsd gives a token is still on its way: the markets feed's
   * first read (WETH, the stocks; until then it holds placeholder marks) or
   * CoinGecko's. A dollar stablecoin and a token nothing prices never wait.
   */
  const pricePending = useCallback(
    (t: OnchainToken): boolean => {
      if (isDollarStable(t)) return false;
      if (t.peg === "EUR") return eurUsd == null && marketsPending;
      if (hasUiMultiplier(network.chainId, t)) return marketsPending || (multsPending && multiplierOf(t) == null);
      if (t.id === "weth" || markets.some((x) => x.id === t.id)) return marketsPending;
      const a = t.address.toLowerCase();
      return geckoPending && COINGECKO_MARKED.some((c) => c.address.toLowerCase() === a);
    },
    [eurUsd, markets, marketsPending, geckoPending, network.chainId, multsPending, multiplierOf]
  );

  // ---------------------------------------------------------------- the private total

  // A stock held privately on any network is priced with its live multiplier, read from its own
  // chain, so the total never depends on which network the wallet is on.
  const heldMultTokens = useMemo(() => {
    const out: { chainId: number; token: OnchainToken }[] = [];
    for (const net of unified.group ?? []) {
      for (const h of unified.holdings.get(net.key) ?? []) {
        if (isNativeAsset(h.asset)) continue;
        const t = knownTokens(net.chainId).find((x) => x.address.toLowerCase() === h.asset.toLowerCase());
        if (t && hasUiMultiplier(net.chainId, t)) out.push({ chainId: net.chainId, token: t });
      }
    }
    return out;
  }, [unified.group, unified.holdings]);
  const { data: heldMults, isPending: heldMultsPending } = useReadContracts({
    contracts: heldMultTokens.map(
      ({ chainId: id, token }) => ({ address: token.address, abi: uiMultiplierAbi, functionName: "uiMultiplier", chainId: id }) as const
    ),
    query: { enabled: showBalances && heldMultTokens.length > 0, staleTime: 5 * 60_000 },
  });
  const hypeUsd = marketData?.hypeUsd ?? null;
  const bnbUsd = marketData?.bnbUsd ?? null;
  const feeds = useMemo<PriceFeeds>(
    () => ({ ethUsd, hypeUsd, bnbUsd, eurUsd, markets, marketsPending, marks: geckoMarks, marksPending: geckoPending }),
    [ethUsd, hypeUsd, bnbUsd, eurUsd, markets, marketsPending, geckoMarks, geckoPending]
  );
  // Every network priced the same way, from the same feeds (lib/unifiedBalance feedUnitUsd).
  const priceOf = useCallback(
    (net: BalanceNetwork, asset: string): UnitPrice => {
      const p = feedUnitUsd(net, asset, feeds);
      if (p.usd != null || isNativeAsset(asset)) return p;
      const i = heldMultTokens.findIndex((x) => x.chainId === net.chainId && x.token.address.toLowerCase() === asset.toLowerCase());
      if (i < 0) return p;
      const mark = markets.find((x) => x.id === heldMultTokens[i]!.token.id)?.mark;
      const r = heldMults?.[i];
      if (mark != null && r?.status === "success") return { usd: mark * (Number(r.result as bigint) / 1e18), pending: false };
      return { usd: null, pending: marketsPending || heldMultsPending };
    },
    [feeds, heldMultTokens, heldMults, heldMultsPending, markets, marketsPending]
  );
  const totals = useMemo(
    () => (unified.group ? unifiedTotals(unified.group, unified.holdings, priceOf) : null),
    [unified.group, unified.holdings, priceOf]
  );

  const {
    open: shieldNotes,
    waiting: waitingClaims,
    heldRefunds,
    merged: allNotes,
    balanceSyncing,
    refresh: refreshVault,
  } = useLocalShieldNotes(address);
  // Claimed payments the vault hasn't shown yet are listed after the balance, never counted in it.
  // Swap refunds held outside the vault too, and those first.
  const vaultRows = useMemo(() => [...heldRefunds, ...shieldNotes, ...waitingClaims], [heldRefunds, shieldNotes, waitingClaims]);
  // A restore from the backup on its way (lib/autoRestore): the balance is not known yet, so never a 0.
  const autoRestore = useAutoRestoreStatus(address);
  const restoring = autoRestore.kind === "checking" || autoRestore.kind === "running";
  const shieldLive = isShieldDeployed();
  // The stablecoin a swap in the wallet should end in, which Add then takes.
  const swapTo = BRIDGE_DESTINATIONS[network.family]?.token.symbol ?? "a stablecoin";

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(t);
  }, []);

  // Each network, how current it is here, and what it holds (lib/homeOverview).
  const rows = useMemo<BreakdownRow[]>(() => {
    if (!unified.group) return [];
    return unified.group.map((net) => {
      const shown = net.key === network.key;
      return {
        key: net.key,
        name: networkName(net),
        family: net.family,
        shown,
        state: rowState({
          key: net.key,
          shown,
          syncing: balanceSyncing || restoring,
          active: unified.active,
          failed: unified.failed,
          check: unified.states?.get(net.key),
        }),
        checkedAt: shown ? null : (unified.checkedAt[net.key] ?? null),
        line: totals?.lines.find((l) => l.key === net.key) ?? null,
      };
    });
  }, [unified.group, unified.active, unified.failed, unified.states, unified.checkedAt, network.key, balanceSyncing, restoring, totals]);
  /** Money in another network's old vault: the move card below only shows on its own network. */
  const leftElsewhere = totals ? oldVaultElsewhere(totals.lines, network.key) : null;
  const ordered = useMemo(() => orderRows(rows), [rows]);
  const coverage = useMemo(() => coverageOf(rows), [rows]);
  const lead = primaryAction(rows);
  const anyHeld = rows.some((r) => r.line);
  const unpriced = totals?.unpriced ?? [];
  const coverageText = coverageLine(coverage, unpriced);
  /** The hero's figure: dollars across every network, null while a price it needs is on its way. */
  const figure: string | null = !totals
    ? null
    : totals.pending || (restoring && !anyHeld)
      ? null
      : totals.totalUsd > 0 || unpriced.length === 0
        ? formatUsdCompact(totals.totalUsd)
        : unpriced.length === 1
          ? unpriced[0]!
          : `${totals.assetCount} assets`;

  // The networks a check would help: never checked here, unavailable, or checked long ago. Not the wallet's own (its sync covers it).
  const toCheck = rows.filter((r) => !r.shown && (r.state === "unchecked" || r.state === "unavailable" || r.state === "stale"));
  const checkAll = toCheck.length ? () => toCheck.forEach((r) => unified.checkOne(r.key as NetworkKey)) : null;

  const [breakdown, setBreakdown] = useState<{ open: boolean; only: string | null }>({ open: false, only: null });
  const [activityOpen, setActivityOpen] = useState(false);

  /** A network's balances on this device, newest first, with a receipt where its transaction is known. */
  const notesOf = useCallback(
    (key: string): NoteLine[] => {
      const net = unified.group?.find((n) => n.key === key);
      if (!net || !wallet) return [];
      const held = unified.holdings.get(net.key) ?? [];
      return scopesOf(net)
        .flatMap((scope) => activeSpendableNotes(loadWalletNotes(wallet, scope)))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((n) => {
          const h = held.find((x) => x.asset.toLowerCase() === n.asset.toLowerCase());
          let amount = 0n;
          try {
            amount = BigInt(n.amountWei || "0");
          } catch {
            /* unreadable: shown as nothing */
          }
          return {
            id: n.id,
            asset: n.asset,
            symbol: h?.symbol ?? `${n.asset.slice(0, 6)}…`,
            decimals: h?.decimals ?? 18,
            amount,
            createdAt: n.createdAt,
            receipt: n.txHash ? net.explorerTx(n.txHash) : null,
          };
        });
    },
    [unified.group, unified.holdings, wallet]
  );

  // ---------------------------------------------------------------- the public wallet

  const { data: bal } = useAppBalance({
    address,
    chainId: network.chainId,
    enabled: Boolean(address),
  });

  // Public tokens differ by chain: equities on Robinhood, faucet stablecoins on
  // Tempo. Reading Robinhood's stock tokens on Tempo (or vice-versa) is exactly
  // why the holdings looked empty on the wrong chain.
  // The wallet card also reads what a private swap or a cash-out can leave there
  // (stocks, WETH) that Add does not take.
  const walletTokenSet = useMemo(() => walletDisplayTokensFor(network.chainId), [network.chainId]);
  const tokenAddresses = useMemo(() => walletTokenSet.map((t) => t.address), [walletTokenSet]);
  const tokenBals = useAppTokenBalances({
    tokens: tokenAddresses,
    address,
    chainId: network.chainId,
    enabled: showBalances && onProduct,
  });

  const positions = useMemo(() => {
    return walletTokenSet
      .map((t, i) => {
        const raw = tokenBals[i] ?? BigInt(0);
        const m = markets.find((x) => x.id === t.id);
        // unitUsd: $1 a dollar stablecoin, EURC at the euro's rate, a live mark, CoinGecko for $GLOAM; null: no USD shown
        const unit = unitUsd(t);
        const mark = unit ?? 0;
        const amount = Number(raw) / 10 ** t.decimals;
        const usd = amount * mark;
        return {
          ...t,
          raw,
          amount,
          mark,
          priced: unit != null,
          usd,
          pending: pricePending(t),
          change24h: m?.change24h ?? 0,
          spark: m?.spark ?? [],
          live: m?.source === "live",
        };
      })
      // A token Add doesn't take is listed only while held: 20-odd zero rows of stocks help no one.
      .filter((p) => p.raw > BigInt(0) || (!settings.hideZeroBalances && isAddableToken(network.chainId, p, openGated)));
  }, [network.chainId, walletTokenSet, tokenBals, markets, unitUsd, pricePending, settings.hideZeroBalances, openGated]);

  // The public balance to point at the vault: a dollar stablecoin first.
  const addSuggestion = useMemo(
    () =>
      pickAddAsset(
        positions
          .filter((p) => p.raw > BigInt(0) && isAddableToken(network.chainId, p, openGated))
          .map((p) => ({ id: p.id, symbol: p.symbol, address: p.address, raw: p.raw, amount: p.amount, dollar: isDollarStable(p) }))
      ),
    [positions, network.chainId, openGated]
  );

  // Tempo has no native coin: its nodes answer a wallet's native balance with a
  // huge placeholder, so on Tempo the wallet's public money is its stablecoins.
  const nativeWei = isTempo ? BigInt(0) : (bal?.value ?? BigInt(0));

  // Balances only mean anything when the wallet is on this network. When it is
  // connected to a different chain, its on-chain reads belong to that foreign
  // chain (and can be absurdly large), so the public side waits until the
  // wallet is switched (the account control says how).
  const balancesVisible = isConnected && onProduct;
  // The eye: hides every amount on screen (this browser only, nothing on chain).
  const [amountsHidden] = useHideAmounts();

  // The wallet's tokens: the gas coin (never on Tempo) and every token the vault
  // takes, in one list and one order, the zero balances folded after the rest.
  const walletRows = useMemo<WalletRow[]>(() => {
    const out: WalletRow[] = positions.map((p) => ({
      key: p.id,
      native: false,
      id: p.id,
      symbol: p.symbol,
      name: p.name,
      raw: p.raw,
      decimals: p.decimals,
      amount: p.amount,
      usd: p.priced ? p.usd : null,
      dollar: isDollarStable(p),
      text: `${formatTokenAmount(p.raw, p.decimals)} ${p.symbol}`,
      pending: p.pending,
      change24h: p.change24h,
      spark: p.spark,
      addable: isAddableToken(network.chainId, p, openGated),
    }));
    if (nativeWei > BigInt(0)) {
      const amount = Number(nativeWei) / 1e18;
      out.push({
        key: "native",
        native: true,
        id: nativeId,
        symbol: nativeSymbol,
        name: nativeName,
        raw: nativeWei,
        decimals: 18,
        amount,
        usd: nativeUsdRate == null ? null : amount * nativeUsdRate,
        dollar: false,
        text: `${formatEth(nativeWei)} ${nativeSymbol}`,
        pending: marketsPending,
        change24h: 0,
        spark: [],
        addable: true,
      });
    }
    return out;
  }, [network.chainId, positions, nativeWei, nativeSymbol, nativeId, nativeName, nativeUsdRate, marketsPending, openGated]);
  const walletSplit = useMemo(() => splitWalletRows(walletRows), [walletRows]);
  // A balance still being read leaves the total out until it is (a demo answers at once).
  const walletReading = tokenBals.some((b) => b === undefined) || (!isTempo && !bal);
  const walletSum = walletTotal({
    showUsd: settings.showUsd,
    loading: walletReading,
    rows: walletRows,
    formatUsd: formatUsdCompact,
  });

  // ---------------------------------------------------------------- $0 private: where the money is (lib/firstDeposit)

  const nativeOk = isNativeAddable(network.chainId, openGated);
  /** What Add takes of it: a stock in the wallet can't be made private as it is, so it is left out of the line. */
  const toMakePrivate = walletRows.filter((r) => (r.native ? nativeOk : r.addable));
  const addableSum = walletTotal({ showUsd: settings.showUsd, loading: walletReading, rows: toMakePrivate, formatUsd: formatUsdCompact });
  const addableTexts = splitWalletRows(toMakePrivate).held.map((r) => r.text);
  const moneyLine =
    addableSum.state === "ready"
      ? publicMoneyLine({ main: addableSum.figure, rest: addableSum.extra }, amountsHidden)
      : addableSum.state === "off" && addableTexts.length > 0
        ? publicMoneyLine({ main: addableTexts[0]!, rest: addableTexts.length > 1 ? `+ ${addableTexts.slice(1).join(" + ")}` : null }, amountsHidden)
        : null;
  const nothingHere =
    balancesVisible &&
    nothingToAdd({
      listRead: gatedRead,
      tokens: walletTokenSet.flatMap((t, i) => (isAddableToken(network.chainId, t, openGated) ? [tokenBals[i]] : [])),
      native: nativeOk ? { value: bal?.value, reserve: nativeGasReserve(network.chainId) } : null,
    });
  const zeroPrivate = isConnected && !demo && !network.testnet && shieldLive && !anyHeld && !restoring && !balanceSyncing;
  const elsewhere = useWalletElsewhere({ address, on: zeroPrivate, nothingHere });
  const nudge = homeNudge({
    live: isConnected && shieldLive,
    hasPrivate: anyHeld,
    privateKnown: !restoring && !balanceSyncing && figure !== null,
    walletHas: balancesVisible && moneyLine !== null && !nothingHere,
    walletNothing: nothingHere,
    offer: elsewhere !== null,
  });
  /** Closed, unless it holds the money the line above points at; a tap decides from then on. */
  const [walletTapped, setWalletTapped] = useState<boolean | null>(null);
  const walletOpen = walletTapped ?? nudge === "wallet";
  const [showEmptyRows, setShowEmptyRows] = useState(false);
  const foldEmpty = walletSplit.held.length > 0 && walletSplit.empty.length > 0;
  const walletShown = foldEmpty && !showEmptyRows ? walletSplit.held : [...walletSplit.held, ...walletSplit.empty];

  // ---------------------------------------------------------------- what needs a look on this network

  const unsecuredCount = shieldNotes.filter((n) => isUnsecuredClaim(n) && !n.unfunded).length;
  const attention = !isConnected
    ? null
    : unsecuredCount > 0
      ? unsecuredCount === 1
        ? "A payment you received isn't secured yet."
        : `${unsecuredCount} payments you received aren't secured yet.`
      : heldRefunds.length > 0
        ? "Something you swapped is on its way back to your balance."
        : waitingClaims.length > 0
          ? "A payment is on its way to your balance."
          : null;

  /** The network the wallet is on, its balances as the vault lists them: each one's state and receipt. */
  const shownBalances = (
    <ul className="divide-y divide-line">
      {vaultRows.map((n) => (
        <li key={n.id} className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="tnum break-words text-[13.5px] text-foreground">
              {amountsHidden ? (
                <SealDots n={4} className="text-foreground/60" />
              ) : isNativeAsset(n.asset) ? (
                formatEth(BigInt(n.amountWei))
              ) : (
                formatAssetAmount(BigInt(n.amountWei), n.asset)
              )}{" "}
              <span className="text-mute">{assetLabel(n.asset)}</span>
            </p>
            <p className="mt-0.5 text-[12px] text-mute">
              {n.refundHeld
                ? "Not in your balance yet"
                : n.unfunded
                  ? "Waiting for this payment to reach the vault. Not in your balance yet."
                  : n.swapProofAt
                    ? "Moving to a fresh private balance"
                    : n.leafIndex != null
                      ? "Ready to use"
                      : "Confirming…"}
              {!n.unfunded && !n.refundHeld && (isClaimedNote(n) || isSecuredClaim(n)) ? ", received" : ""}
            </p>
            {n.refundHeld && (
              <p className="mt-0.5 text-[12px] text-warn">
                {n.refundHeld === "blocked"
                  ? `${heldRefundWhat(n)} couldn't finish, and the vault isn't taking this token back right now. It stays held and comes back once the vault takes it again. Gloam tries each time you open the app.`
                  : `${heldRefundWhat(n)} couldn't finish, so it's on its way back to your private balance.`}
              </p>
            )}
            {(canExitVaultSwap(n) || canExitMontra(n)) && <SwapExit note={n} onDone={refreshVault} />}
            {isUnsecuredClaim(n) && !n.unfunded && (
              <p className="mt-0.5 text-[12px] text-warn">
                Not secured yet, so the sender can still take it back.{" "}
                <IntentLink href="/app/vault?tab=move" className="font-medium underline underline-offset-4">
                  Secure it
                </IntentLink>
              </p>
            )}
            {n.note && <PaymentNoteLine note={n.note} label="Their note" className="mt-0.5 text-[12px] text-soft" />}
          </div>
          {n.txHash && (
            <a
              href={network.explorerTx(n.txHash)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 shrink-0 cursor-pointer items-center rounded-full px-3 text-[13px] text-mute transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50"
            >
              Receipt
            </a>
          )}
        </li>
      ))}
    </ul>
  );

  const openBreakdown = (only: string | null = null) => setBreakdown({ open: true, only });

  return (
    <div className="space-y-4">
      {!demo && !network.testnet && <MobileBalanceView totals={totals} loading={restoring || balanceSyncing} />}
      <OnboardingCard />

      {/* The private balance: one label, one estimate across every network, the eye, the
          breakdown, then the one action row. Flat: a fine edge and no shadow or glow. */}
      <section aria-labelledby="home-private-label" className="rounded-[18px] border border-line bg-panel px-5 pb-5 pt-4 sm:px-7 sm:pb-6 sm:pt-5">
        <div className="flex min-h-10 items-center justify-between gap-3">
          <h2 id="home-private-label" className="text-[14px] text-soft">
            Private balance
          </h2>
          {isConnected && <AmountToggle className="-mr-2 cursor-pointer" />}
        </div>
        {/* the same height whether the figure shows, loads or is hidden, so nothing below moves */}
        <div className="mt-2 flex h-[52px] items-center sm:h-[64px]">
          {!isConnected ? (
            <SealDots n={7} dot={12} label="Sign in to see your balance" />
          ) : amountsHidden ? (
            <SealDots n={7} dot={12} label="Private balance hidden" />
          ) : figure === null ? (
            <span className="gl-skeleton inline-block h-[40px] w-[min(13rem,60%)] sm:h-[48px]" role="status" aria-label="Loading your private balance" />
          ) : (
            <FitText min={26} className="tnum w-full whitespace-nowrap text-[44px] font-light leading-none tracking-[-0.03em] text-foreground sm:text-[56px]">
              <HeroFigure text={figure} />
            </FitText>
          )}
        </div>
        <p className="mt-2 flex min-h-10 flex-wrap items-center gap-x-4 text-[13.5px] text-mute" aria-live="polite">
          {!isConnected ? (
            <span>{SIGN_IN_WORDS} to see your balance.</span>
          ) : (
            <>
              {amountsHidden ? <span>Hidden on this screen</span> : coverageText && <span>{coverageText}</span>}
              <button
                type="button"
                onClick={() => openBreakdown()}
                aria-haspopup="dialog"
                className="inline-flex min-h-10 cursor-pointer items-center font-medium text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50 rounded-sm"
              >
                View breakdown
              </button>
            </>
          )}
        </p>

        <HomeActions
          lead={lead}
          addHref={addSuggestion ? addAssetHref(addSuggestion.id) : "/app/vault?tab=shield"}
          disabled={!shieldLive}
        />
        {/* under the buttons, so what the wallet's read adds never moves them */}
        {nudge === "wallet" && <p className="tnum mt-4 max-w-[52ch] text-[14.5px] leading-relaxed text-soft">{moneyLine}</p>}
        {(nudge === "ask" || nudge === "offer") && <AskToBePaid className="mt-3" />}
      </section>

      {/* Nothing to add here, and money on another network: one tap goes there. */}
      {nudge === "offer" && elsewhere && (
        <MoneyElsewhere
          offer={elsewhere}
          onTake={(o) => {
            openingVault(offerHref(o));
            router.push(offerHref(o));
          }}
        />
      )}

      {attention && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[14px] border border-line bg-panel px-5 py-2 sm:px-6">
          <p className="py-1.5 text-[13.5px] text-foreground">{attention}</p>
          <button
            type="button"
            onClick={() => openBreakdown(network.key)}
            className="btn btn-quiet btn-sm -mr-3 h-10 cursor-pointer focus-visible:ring-2 focus-visible:ring-foreground/50"
          >
            Review
          </button>
        </div>
      )}

      {/* A network that moved to its post-quantum vault: one action moves what is left in the old one. */}
      {isConnected && onProduct && address && network.legacyVault && <MoveToNewVault network={network} address={address} />}
      {isConnected && address && leftElsewhere && <OldVaultElsewhere money={leftElsewhere} />}

      {/* Recovery: back the private balance up, or bring it back on a new device. */}
      {onProduct && shieldLive && (
        <RecoveryNudge
          hasBalance={shieldNotes.some((n) => Boolean(n.secret) && n.secret !== "0x")}
          hasDeposits={allNotes.some((n) => n.source === "chain")}
        />
      )}

      {/* Holds a private balance here but has never paid privately from this
          device: point at Pay with a small amount filled in. */}
      {balancesVisible && shieldNotes.length > 0 && shieldLive && (
        <FirstPaymentCard open={shieldNotes} all={allNotes} chainId={network.chainId} />
      )}

      <div className="grid items-start gap-4 xl:grid-cols-12">
        <div className="min-w-0 space-y-4 xl:col-span-7">
          {/* The public wallet, on the network the wallet is on: one row, its tokens a tap away. */}
          <section aria-labelledby="home-public-wallet" className="@container min-w-0 rounded-[18px] border border-line bg-panel">
            {!isConnected ? (
              <div className="px-5 py-3 sm:px-6">
                <p id="home-public-wallet" className="text-[15px] text-foreground">Public wallet</p>
                <p className="text-[12.5px] text-mute">{SIGN_IN_WORDS} to see your public balances on {networkName(network)}.</p>
              </div>
            ) : (
            <button
              type="button"
              aria-expanded={walletOpen}
              aria-controls="home-public-wallet-list"
              disabled={!balancesVisible}
              onClick={() => setWalletTapped(!walletOpen)}
              className="flex min-h-[68px] w-full cursor-pointer items-center gap-3 rounded-[18px] px-5 py-3 text-left transition-colors hover:bg-surface/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50 disabled:cursor-default disabled:hover:bg-transparent sm:px-6"
            >
              <span className="min-w-0 flex-1">
                <span id="home-public-wallet" className="block text-[15px] text-foreground">
                  Public wallet
                </span>
                <span className="block text-[12.5px] text-mute">
                  {networkName(network)}. Anyone can see it.
                </span>
              </span>
              <span className="tnum shrink-0 text-right text-[15px] text-foreground">
                {!onProduct ? (
                  <span className="text-[13px] text-mute">On another network</span>
                ) : walletSum.state === "loading" ? (
                  <span className="gl-skeleton inline-block h-4 w-16 align-middle" role="status" aria-label="Loading the total" />
                ) : amountsHidden ? (
                  <SealDots n={5} />
                ) : walletSum.state === "ready" ? (
                  walletSum.figure
                ) : (
                  formatUsd(0)
                )}
              </span>
              {balancesVisible && (
                <span className="shrink-0 text-mute">
                  <ChevronIcon open={walletOpen} />
                </span>
              )}
            </button>
            )}
            {balancesVisible && walletOpen && (
              <div id="home-public-wallet-list" className="border-t border-line">
                {walletReading && walletSplit.held.length === 0 ? (
                  // never "no tokens" while a balance is being read, or after a read that failed
                  <EmptyState title="Reading your balances" />
                ) : walletRows.length === 0 || (nothingHere && !network.testnet && walletSplit.held.length === 0) ? (
                  faucet ? (
                    <EmptyState
                      title="No tokens yet"
                      body="Claim free test tokens to try paying and holding privately."
                      action={
                        <a
                          href={faucet.url}
                          target={faucetExternal ? "_blank" : undefined}
                          rel={faucetExternal ? "noreferrer" : undefined}
                          className="btn btn-quiet h-10 bg-surface"
                        >
                          Claim from the faucet
                        </a>
                      }
                    />
                  ) : (
                    <EmptyState
                      title="No tokens yet"
                      body={`Send money to this wallet on ${network.label}, then add it privately.`}
                      action={
                        shieldLive ? (
                          <IntentLink href="/app/vault?tab=shield" className="btn btn-quiet h-10 bg-surface">
                            Show my address
                          </IntentLink>
                        ) : undefined
                      }
                    />
                  )
                ) : (
                  <>
                    <ul className="divide-y divide-line">
                      {walletShown.map((r) => {
                        const value = walletRowValue(r, settings.showUsd, formatUsd);
                        return (
                          <li
                            key={r.key}
                            className="flex min-h-[60px] flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2.5 sm:px-6 @lg:flex-nowrap"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <TokenLogo id={r.id} symbol={r.symbol} size={28} />
                              <div className="min-w-0">
                                <p className="truncate text-[14px] text-foreground">{r.symbol}</p>
                                <p className="truncate text-[12px] text-mute">{r.name}</p>
                              </div>
                            </div>
                            <div className="w-28 text-right">
                              <p className="tnum text-[14px] text-foreground">
                                {amountsHidden ? (
                                  <SealDots n={4} className="text-foreground/60" />
                                ) : r.native ? (
                                  formatEth(r.raw)
                                ) : (
                                  formatTokenAmount(r.raw, r.decimals)
                                )}
                              </p>
                              {value && !amountsHidden && <p className="tnum text-[12px] text-mute">{value}</p>}
                            </div>
                            <div className="flex gap-1 @max-lg:w-full @max-lg:justify-start @max-lg:pl-10 @max-lg:empty:hidden @lg:w-[176px] @lg:justify-end">
                              {r.native ? (
                                // The gas coin. Until the pool takes it (Robinhood Chain mainnet,
                                // before ETH's limit lands), swap it into the stablecoin it does.
                                shieldLive && isNativeAddable(network.chainId, openGated) ? (
                                  <IntentLink href={addAssetHref("eth")} className="btn btn-quiet btn-sm h-10 bg-surface">
                                    Add privately
                                  </IntentLink>
                                ) : (
                                  <SwapToStableButton recipient={address ?? undefined} onArrived={() => router.push("/app/shield")} />
                                )
                              ) : shieldLive ? (
                                r.addable ? (
                                  <IntentLink href={addAssetHref(r.id)} className="btn btn-quiet btn-sm h-10 bg-surface">
                                    Add privately
                                  </IntentLink>
                                ) : (
                                  // Add only takes the pool's tokens, so a stock or swap token can't go in as it is.
                                  <p className="text-[12px] leading-tight text-mute @lg:text-right">
                                    Swap to {swapTo} in your wallet, then add
                                  </p>
                                )
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-1.5 sm:px-4">
                      {foldEmpty ? (
                        <button
                          type="button"
                          aria-expanded={showEmptyRows}
                          onClick={() => setShowEmptyRows((v) => !v)}
                          className="btn btn-quiet btn-sm h-10 cursor-pointer text-mute hover:text-foreground"
                        >
                          {showEmptyRows ? "Show less" : `Show ${walletSplit.empty.length} more`}
                          <ChevronIcon open={showEmptyRows} />
                        </button>
                      ) : (
                        <span />
                      )}
                      {/* A public send is a wallet move, so it lives with the wallet, not in the nav. */}
                      <IntentLink href="/app/vault?tab=send" className="btn btn-quiet btn-sm h-10">
                        Send publicly
                      </IntentLink>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          {isConnected && !amountsHidden && figure !== null && totals && totals.lines.length > 0 && (
            <section aria-labelledby="home-network-balances" className="overflow-hidden rounded-[18px] border border-line bg-panel">
              <h2 id="home-network-balances" className="px-5 py-4 text-[15px] text-foreground sm:px-6">
                Private balance by network
              </h2>
              <ul className="divide-y divide-line border-t border-line">
                {totals.lines.map((line) => (
                  <li key={line.key}>
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => openBreakdown(line.key)}
                      className="flex min-h-[52px] w-full cursor-pointer items-center gap-3 px-5 py-3 text-left text-[14px] text-foreground transition-colors hover:bg-surface/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50 sm:px-6"
                    >
                      <span aria-hidden="true"><TokenLogo id={line.family} symbol={line.name} size={24} network /></span>
                      <span className="min-w-0 flex-1">{line.name}</span>
                      <span className="tnum max-w-[45%] break-words text-right">
                        <NetworkValue usd={line.usd} unpriced={line.unpriced} />
                      </span>
                      <span className="-rotate-90 text-mute"><ChevronIcon open={false} /></span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="min-w-0 xl:col-span-5">
          <ActivityFeed limit={3} onViewAll={() => setActivityOpen(true)} />
        </div>
      </div>

      <HomeBreakdown
        open={breakdown.open}
        onClose={() => setBreakdown({ open: false, only: null })}
        rows={ordered}
        figure={figure}
        coverage={coverageText}
        hidden={amountsHidden}
        now={now}
        initialFilter={breakdown.only}
        onCheck={(key) => unified.checkOne(key as NetworkKey)}
        onCheckAll={checkAll}
        notesOf={notesOf}
        shownBalances={shownBalances}
        shownHasRows={vaultRows.length > 0}
        leftOut={LEFT_OUT_LINE}
      />

      <SidePanel
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        title="Public activity"
        sub={<p className="text-[13px] text-mute">What the explorer shows about your wallet on {networkName(network)}.</p>}
        closeLabel="Close public activity"
      >
        <ActivityFeed bare />
      </SidePanel>
    </div>
  );
}

/**
 * The hero number, typeset like a bank balance: "$2.29" as a big "$2" with the
 * cents quieter, and a lone token amount ("0.00387 BNB") with its symbol small
 * beside it. Anything else ("$100 + 1,000 GLOAM", "3 assets") shows as is.
 */
export function HeroFigure({ text }: { text: string }) {
  const usd = /^(\$[\d,]+)(\.\d+)$/.exec(text);
  if (usd) {
    return (
      <>
        {usd[1]}
        <span className="text-foreground/35">{usd[2]}</span>
      </>
    );
  }
  const amount = /^([<\d.,]+)\s+([A-Za-z.$][\w.$]*)$/.exec(text);
  if (amount) {
    return (
      <>
        {amount[1]}
        <span className="ml-3 align-baseline text-[0.42em] font-normal tracking-normal text-mute">{amount[2]}</span>
      </>
    );
  }
  return <>{text}</>;
}

/**
 * What the private balance holds, one quiet chip per asset with its own mark; three at most, then "+2".
 * `label` names the network first ("On Base") where the number above adds up more than one.
 */
export function VaultChips({
  rows,
  label,
}: {
  rows: { key: string; id: string | null; symbol: string; amount: string }[];
  label?: string;
}) {
  if (rows.length === 0) return null;
  const shown = rows.slice(0, 3);
  const more = rows.length - shown.length;
  return (
    <ul className="mt-5 flex flex-wrap items-center gap-2" aria-label={label ? `${label}, in your private balance` : "In your private balance"}>
      {label && <li className="mr-1 text-[13px] text-mute">{label}</li>}
      {shown.map((r) => (
        <li
          key={r.key}
          className="tnum inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-panel/60 pl-1 pr-3 text-[13px] text-soft"
        >
          <TokenLogo id={r.id ?? r.symbol.toLowerCase()} symbol={r.symbol} size={20} />
          <span className="text-foreground">{r.amount}</span>
          <span className="text-mute">{r.symbol}</span>
        </li>
      ))}
      {more > 0 && <li className="h-9 px-2 text-[13.5px] leading-9 text-mute">+{more}</li>}
    </ul>
  );
}
