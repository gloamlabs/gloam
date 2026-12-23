"use client";

import { CashOutPercentChips } from "./CashOutPrivacy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useGasPrice, useReadContract, useReadContracts } from "wagmi";
import {
  decodeEventLog,
  formatEther,
  formatUnits,
  maxUint256,
  type Address,
  type Hex,
} from "viem";
import {
  useAppAccount,
  useAppBalance,
  useAppTokenBalance,
  useAppTokenBalancesRead,
  useAppTxReceipt,
  useAppWriteContract,
} from "@/lib/demo";
import { useNetwork } from "./NetworkProvider";
import { useAccountScope } from "./AccountScope";
import { getActiveNetwork } from "@/lib/networks";
import { walletDepositSecret } from "@/lib/walletNotes";
import { safeParseEther, safeParseUnits } from "@/lib/amount";
import { amountTextError, amountChars } from "@/lib/amountText";
import { erc20Abi } from "@/lib/dex";
import { useEthPrice, useLiveMarkets } from "@/hooks/useLiveMarkets";
import { useLocalShieldNotes } from "@/hooks/useLocalShieldNotes";
import { formatUsd } from "@/lib/markets";
import { addableTokensFor, approvalsBeforeDeposit, isDollarStable, isNativeAddable, nativeTokenFor } from "@/lib/tokens";
import { useOpenGated } from "@/hooks/useOpenGatedTokens";
import { useWalletElsewhere } from "@/hooks/useWalletElsewhere";
import { WATCH_MS, addScreen, nothingToAdd, offerHref } from "@/lib/firstDeposit";
import { countAdd } from "@/lib/funnel";
import { SPONSOR_CHAINS } from "@/lib/embeddedGas";
import { EMBEDDED_CONNECTOR_ID } from "@/lib/embeddedWallet";
import { feeInStablecoin } from "@/lib/walletOn";
import { softVaultGo } from "@/lib/vaultSoftNav";
import { MoneyElsewhere, MoneyLanded, WalletAddressToFund } from "./FirstDeposit";
import { hasCoingeckoMarks, useCoingeckoMarks } from "@/hooks/useCoingeckoMarks";
import { lacksGasFunds, surelyNotSent, walletErrorForPeople } from "@/lib/walletErrors";
import { publicClientFor } from "@/lib/rhClient";

import { isNoLimit } from "@gloamtrade/sdk";
import { approveGasFor, arcUsdcGasReserve, depositGasFor, HASH_SCHEME, NATIVE_ASSET, type LocalNote, assetLabel, dropUnsentNote, isNativeAsset, isShieldDeployed, makeNoteMaterial, markAllNotesRecovered, nativeGasReserve, saveLocalNote, shieldPoolAbi } from "@/lib/shield";
import { makeBoundNotePoseidon } from "@/lib/notePoseidon";
import {
  createTxLog,
  depositAfterLostApproval,
  depositCall,
  depositTimedOutMessage,
  isDepositTimeout,
  networkMovedMessage,
  readSentTx,
  saveWithin,
  txNeverReachedChain,
  txNeverReachedMessage,
  UNSEEN_TX_POLL_MS,
  type DepositCall,
} from "@/lib/depositFlow";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenWallets } from "@/lib/screeningClient";
import { useVaultStatus } from "@/lib/passkey";
import { AccountPrompt } from "./AccountPrompt";
import { WalletMenu } from "./WalletMenu";
import { TokenLogo } from "./TokenLogo";
import { Select } from "@/components/ui/Select";
import { SuccessModal } from "./SuccessModal";
import { displayAmount, displayAmountText, typedAmount } from "@/lib/amountShort";
import { DevKeysBanner } from "./DevKeysBanner";
import { BridgeInCard } from "./BridgeIn";
import { RefreshIcon } from "./VaultHealth";
import { BRIDGE_DESTINATIONS, bridgeVisible } from "@/lib/bridge";
import { countPerson } from "@/lib/people";
import { pickAddAsset } from "@/lib/vaultHub";
import { faucetFor } from "@/lib/faucet";
import { TempoFaucetButton } from "./TempoFaucetButton";
import { BackupStep, useBackupGate } from "./RecoveryPanel";
import { keepStorage } from "@/lib/backupGate";
import { DEPOSITS_PAUSED_MESSAGE, DEPOSITS_PAUSED_TITLE, depositsPaused } from "@/lib/depositsPause";
import { FitText } from "@/components/ui/FitText";
import { FlowProgress, SentCheck } from "./FlowProgress";

type TxKind = "shield" | "approve" | "pull" | null;
type AssetChoice = "eth" | string; // eth | token id

/** The receipt wait gave up; the deposit may still land. */
const DEPOSIT_SLOW =
  "Your deposit was sent, but the network is slow to confirm it. It's saved in this browser and shows in your private balance as soon as it lands. Check the link below.";
const DEPOSIT_REVERTED =
  "This deposit didn't go through on chain, so nothing was added to your private balance. Only the network fee was spent. Check the link below.";

/** A wallet error that may have come after the deposit went out (a timeout, a lost reply): the note is kept. */
export const DEPOSIT_MAYBE_SENT =
  "Your wallet answered with an error, but the deposit may still have gone out. It's saved in this browser and shows in your private balance if it lands. Check your wallet's activity before trying again.";

export function ShieldView() {
  const { address, isConnected, chainId, connector, demo } = useAppAccount();
  const { network, settled } = useNetwork();
  // Deposits paused from the app (lib/depositsPause); a demo runs as before.
  const paused = !demo && depositsPaused(network);
  // the wallet keeps switching accounts and the page can't reload yet (lib/accountScope "leaving")
  const scopeLeaving = useAccountScope().phase === "leaving";
  // The network the page shows now. Work that outlives the render it started in
  // (a proof, an approval's wait) checks against it right before it sends.
  const networkNow = useRef(network);
  useLayoutEffect(() => {
    networkNow.current = network;
  }, [network]);
  const onProduct = chainId === network.chainId;
  const { ethUsd, hypeUsd, bnbUsd } = useEthPrice();
  const { data: marketData } = useLiveMarkets();
  // The chain's own coin (HYPE on Elysium, BNB on BNB Chain, ETH elsewhere): its name, logo and price.
  const nativeToken = nativeTokenFor(network.chainId);
  const nativeUsd = network.family === "elysium" ? hypeUsd : network.family === "bnb" ? bnbUsd : ethUsd;
  // $GLOAM, PONS, AI and the like: the markets feed has no price for them.
  const { marks: geckoMarks } = useCoingeckoMarks(hasCoingeckoMarks(network.chainId));
  const deployed = isShieldDeployed() && Boolean(network.pool);
  const { refresh: refreshNotes } = useLocalShieldNotes(address);

  // An asset listed ahead of its deposit limit (BDX, ETH on Robinhood Chain) shows
  // only once the vault's live limit for it is open, so no one is offered a deposit
  // it would refuse.
  const { open: openGated, read: gatedRead } = useOpenGated();
  const tokens = useMemo(() => addableTokensFor(network.chainId, openGated), [network.chainId, openGated]);
  const nativeOk = isNativeAddable(network.chainId, openGated);
  // A link can pick the asset (?asset=usdg, from a Holdings row or the Vault
  // overview); that choice, or one made here, is never changed for you.
  const searchParams = useSearchParams();
  const askedAsset = searchParams.get("asset");
  const askedValid =
    askedAsset !== null &&
    (askedAsset === "eth" ? nativeOk : tokens.some((t) => t.id === askedAsset));
  const [assetChoice, setAssetChoice] = useState<AssetChoice>(() =>
    askedValid ? askedAsset! : nativeOk ? "eth" : tokens[0]?.id ?? "eth"
  );
  // The network an asset was picked on, by a link or by hand; there it stays.
  const [pickedOn, setPickedOn] = useState<number | null>(askedValid ? network.chainId : null);
  const selectedToken =
    assetChoice === "eth"
      ? null
      : tokens.find((t) => t.id === assetChoice) ?? null;
  // Reset the asset choice when the network changes to one where it is invalid
  // (e.g. Tempo has no native ETH shield, and different tokens).
  useEffect(() => {
    const valid =
      assetChoice === "eth" ? nativeOk : tokens.some((t) => t.id === assetChoice);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a network that can't take the picked asset falls back to its first one
    if (!valid) setAssetChoice(nativeOk ? "eth" : tokens[0]?.id ?? "eth");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [network.chainId]);
  // A link to a token that opens with its live limit (?asset=bdx) is valid only
  // once that limit is read open: then it is picked, unless one was picked by hand.
  useEffect(() => {
    if (!askedValid || pickedOn !== null || assetChoice === askedAsset) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the asked asset became addable after the first render
    setAssetChoice(askedAsset as AssetChoice);
    setPickedOn(network.chainId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedValid]);
  const assetAddress: Address = selectedToken
    ? selectedToken.address
    : NATIVE_ASSET;

  // This visit saw the wallet empty here ("<chain>:<wallet>"): its balances are read again quietly, while the page is
  // on screen, until the money lands (react-query stops asking while the tab is hidden).
  const walletKey = address && onProduct ? `${network.chainId}:${address}` : null;
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  // What landed while the page waited, filled in for the person; one they changed since is left alone.
  const [landed, setLanded] = useState<{ id: string; amount: string } | null>(null);
  const waiting = waitingFor !== null && waitingFor === walletKey && !network.testnet;

  const { data: ethBal, refetch: refetchEth } = useAppBalance({
    address,
    chainId: network.chainId,
    enabled: Boolean(address),
    refetchInterval: waiting && WATCH_MS,
  });
  // What a native deposit keeps back for its own gas, from the chain's gas price now
  // (lib/shield nativeGasReserve): about 0.003 HYPE on Elysium.
  const { data: gasPrice } = useGasPrice({
    chainId: network.chainId,
    // On Arc too: its gas is paid out of the same USDC the deposit takes (lib/shield arcUsdcGasReserve).
    query: { enabled: Boolean(address && (nativeOk || network.family === "arc") && !demo), refetchInterval: 60_000 },
  });
  const gasReserve = nativeGasReserve(network.chainId, gasPrice);
  const arcGasReserve = network.family === "arc" ? arcUsdcGasReserve(gasPrice) : BigInt(0);

  // Every asset the vault takes, read once, so the form opens on one this
  // wallet holds rather than on one it has none of.
  const tokenAddrs = useMemo(() => tokens.map((t) => t.address), [tokens]);
  const { balances: allTokenBals, refetch: refetchAllTok } = useAppTokenBalancesRead({
    tokens: tokenAddrs,
    address,
    chainId: network.chainId,
    enabled: Boolean(address && onProduct),
    refetchInterval: waiting && WATCH_MS,
  });
  // Every balance is read and there is nothing Add could take (lib/firstDeposit): never while one is unread or failed.
  const walletEmpty =
    Boolean(walletKey) &&
    nothingToAdd({
      listRead: gatedRead,
      tokens: allTokenBals,
      native: nativeOk ? { value: ethBal?.value, reserve: network.testnet ? BigInt(0) : gasReserve } : null,
    });
  // This network has nothing to add, and the wallet holds money on another one: offered over the form.
  const elsewhere = useWalletElsewhere({ address, on: isConnected && settled, nothingHere: walletEmpty, watch: true });

  const { data: tokenBal, refetch: refetchTok } = useAppTokenBalance({
    token: selectedToken?.address,
    address,
    chainId: network.chainId,
    enabled: Boolean(selectedToken && onProduct),
  });

  const { data: allowanceRead, refetch: refetchAllow } = useReadContract({
    address: selectedToken?.address,
    abi: erc20Abi,
    functionName: "allowance",
    args:
      address && network.pool
        ? [address, network.pool]
        : undefined,
    chainId: network.chainId,
    query: { enabled: Boolean(address && selectedToken && onProduct && !demo) },
  });
  // The pretend wallet approved the vault long ago, so a demo deposit is one step.
  const allowance = demo ? maxUint256 : allowanceRead;

  const { data: poolData, refetch: refetchPool } = useReadContracts({
    contracts: deployed
      ? [
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "nextIndex",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "deposited",
            args: [NATIVE_ASSET],
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "currentRoot",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "verifier",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "owner",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "deposited",
            args: [assetAddress],
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "shieldVerifier",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "depositLimitsOn",
            chainId: network.chainId,
          },
          {
            address: network.pool!,
            abi: shieldPoolAbi,
            functionName: "depositLimit",
            args: [assetAddress],
            chainId: network.chainId,
          },
        ]
      : [],
    query: { enabled: deployed && !demo, refetchInterval: 12_000 },
  });

  // Balances read again on demand: after a bridge or swap lands, or when a
  // wallet's own app moved money, the numbers here catch up without a reload.
  const [refreshing, setRefreshing] = useState(false);
  const refreshBalances = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([refetchEth(), refetchTok(), refetchAllTok(), refetchAllow(), refetchPool()]);
    } finally {
      setRefreshing(false);
    }
  };

  // poolData[0..4] (next index, pool ETH, current root, verifier, owner) are
  // read with the rest but not shown here.
  const poolSelected =
    poolData?.[5]?.status === "success"
      ? (poolData[5].result as bigint)
      : null;
  const shieldVerifierAddr =
    poolData?.[6]?.status === "success"
      ? (poolData[6].result as string)
      : null;
  // Deposit limits. Pools from before them fail this read: no limits.
  const limitsOn = poolData?.[7]?.status === "success" && poolData[7].result === true;
  const limit =
    limitsOn && poolData?.[8]?.status === "success"
      ? (poolData[8].result as readonly [bigint, bigint])
      : null;
  // A side set to type(uint128).max is no limit (isNoLimit): never checked or shown.
  const limitPer = limit && !isNoLimit(limit[0]) ? limit[0] : null;
  const limitRoom =
    limit && !isNoLimit(limit[1]) && poolSelected !== null
      ? (limit[1] > poolSelected ? limit[1] - poolSelected : BigInt(0))
      : null;
  // C1: when the pool enforces bound shields, plain shield() reverts and we must
  // prove commitment == Poseidon(secret, amount, asset) via shieldBound().
  // A demo takes that path without asking the chain (both live pools enforce it).
  const shieldVerifierLive =
    demo ||
    (Boolean(shieldVerifierAddr) &&
      shieldVerifierAddr !== "0x0000000000000000000000000000000000000000");

  const [amount, setAmount] = useState("");

  // The first time every balance is in for this wallet and network, open on
  // an asset it holds (a dollar stablecoin first), unless one was picked. Once
  // per wallet and network, so the form never jumps under you.
  const [autoFor, setAutoFor] = useState<string | null>(null);
  const autoKey = walletKey;
  if (
    autoKey &&
    autoFor !== autoKey &&
    pickedOn !== network.chainId &&
    !allTokenBals.some((b) => b === undefined) &&
    (!nativeOk || ethBal)
  ) {
    setAutoFor(autoKey);
    const best = pickAddAsset(inWallet());
    if (best && best.id !== assetChoice) {
      setAssetChoice(best.id);
      setAmount("");
    }
  }
  /** What this wallet holds of what Add takes here, as read last. */
  function inWallet() {
    return [
      ...(nativeOk && ethBal ? [{ id: "eth", raw: ethBal.value, decimals: 18, amount: Number(formatEther(ethBal.value)), dollar: false }] : []),
      ...tokens.map((t, i) => ({
        id: t.id,
        raw: allTokenBals[i] ?? BigInt(0),
        decimals: t.decimals,
        amount: Number(formatUnits(allTokenBals[i] ?? BigInt(0), t.decimals)),
        dollar: isDollarStable(t),
      })),
    ];
  }
  const [formError, setFormError] = useState<string | null>(null);
  const vault = useVaultStatus();
  // Sanctions screening of the depositing wallet (public address only). Checked
  // when the wallet connects so a blocked wallet never fills in the form, and
  // again right before signing.
  const [blockedAddr, setBlockedAddr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** Before money first lands in this browser: the backup step shows in place of the button (lib/backupGate). */
  const backupGate = useBackupGate();
  const [backupAsk, setBackupAsk] = useState(false);
  const screenBlocked = Boolean(address) && blockedAddr === address;
  useEffect(() => {
    if (!address || demo) return;
    let live = true;
    void screenWallets([address]).then(({ allowed }) => {
      if (live) setBlockedAddr(allowed ? null : address);
    });
    return () => {
      live = false;
    };
  }, [address, demo]);
  const [showSuccess, setShowSuccess] = useState(false);
  const [successTitle, setSuccessTitle] = useState("Added privately");
  const [successBody, setSuccessBody] = useState<React.ReactNode>(null);
  const [pendingNote, setPendingNote] = useState<LocalNote | null>(null);
  const [pendingKind, setPendingKind] = useState<TxKind>(null);
  const [sentLabel, setSentLabel] = useState("");
  /** This deposit's transactions: an approval first (2) or the deposit alone (1), for the progress bar. */
  const [runSteps, setRunSteps] = useState(1);
  /** The asset of the deposit under way, for its mark on the receipt. */
  const [sentMark, setSentMark] = useState<{ id: string | null; symbol: string } | null>(null);
  /** The receipt's big line and mark: a finished deposit only. */
  const [successAmount, setSuccessAmount] = useState<{ label: string; mark: { id: string | null; symbol: string } | null } | null>(null);
  const autoShieldAfterApprove = useRef(false);
  /** Approvals still to send before the deposit: the exact amount, after USDT's stale allowance is set to 0. */
  const approvalsLeft = useRef<{ token: `0x${string}`; values: bigint[] } | null>(null);
  /** The approval in the wallet now only clears an old allowance (USDT on Ethereum). */
  const [clearingAllowance, setClearingAllowance] = useState(false);
  /**
   * The deposit's proof, started at the click so it is made while the approval
   * is mined instead of after it. Keyed by the note's commitment.
   */
  const depositProof = useRef<{ commitment: Hex; proofBytes: Promise<Hex> } | null>(null);
  const pendingShieldArgs = useRef<{
    value: bigint;
    commitment: Hex;
    note: LocalNote;
  } | null>(null);

  const {
    writeContract,
    data: hash,
    isPending,
    error: writeError,
    reset,
  } = useAppWriteContract();

  const {
    isLoading: confirming,
    isSuccess,
    isError: receiptLost,
    data: receipt,
  } = useAppTxReceipt({
    hash,
    chainId: network.chainId,
  });

  const handledHash = useRef<string | null>(null);
  /** Which of this form's transactions each hash is: only the deposit's lost receipt says "your deposit was sent". */
  const [txLog] = useState(createTxLog);
  /** A click is being checked and prepared: a second one waits for it. */
  const submitting = useRef(false);
  // Declared before the effects that read it, so it is current when they run.
  useEffect(() => {
    txLog.handed(hash);
  }, [hash, txLog]);

  const busy = isPending || confirming;
  // The browser is building the proof that binds the deposit (hardened pools)
  // or saving its note, before the wallet prompt opens: nothing is on chain yet,
  // approved or not ("Sent" is only the deposit's own transaction).
  const proving =
    pendingKind === "shield" && !isPending && !confirming && !formError;
  const working = busy || proving || checking;
  const connectedOk = isConnected && onProduct;

  // While the page waits for money to land, the list is the read that is kept fresh.
  const listed = waiting && selectedToken ? allTokenBals[tokens.indexOf(selectedToken)] : undefined;
  const walletBalance = selectedToken
    ? (listed ?? (tokenBal as bigint | undefined))
    : ethBal?.value;
  // The chain's own gas coin (HYPE on Elysium), never a hardcoded "ETH".
  const symbol = selectedToken?.symbol ?? network.primaryAsset.symbol;
  const decimals = selectedToken?.decimals ?? 18;

  const mark = selectedToken
    ? isDollarStable(selectedToken)
      ? 1
      : (marketData?.markets?.find((m) => m.id === selectedToken.id)?.mark ?? geckoMarks.get(selectedToken.address.toLowerCase()) ?? 0)
    : nativeUsd ?? 0;

  useEffect(() => {
    if (!isSuccess || !hash || !receipt) return;
    if (handledHash.current === hash) return;
    handledHash.current = hash;

    if (pendingKind === "pull") {
      markAllNotesRecovered(address, assetAddress);
      refreshNotes();
      void refetchEth();
      void refetchTok();
      void refetchPool();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a transaction's receipt arrived: update the notes and show the result once per transaction
      setSuccessTitle("Pulled back");
      setSuccessAmount(null);
      setSuccessBody(
        <>
          <p>
            {assetLabel(assetAddress)} went back from the vault to the owner
            wallet.
          </p>
          <p className="mt-2">Testnet recovery only.</p>
        </>
      );
      setShowSuccess(true);
      setPendingKind(null);
      return;
    }

    if (pendingKind === "approve") {
      void refetchAllow();
      const pending = pendingShieldArgs.current;
      // USDT: the old allowance is 0 now, so the deposit's exact amount can be approved
      const queued = approvalsLeft.current;
      const nextApproval = queued?.values.shift();
      if (queued && nextApproval !== undefined && pending && network.pool && autoShieldAfterApprove.current) {
        setClearingAllowance(false);
        // The page moved to another network while the old allowance was cleared:
        // the next approval would name the old chain's token on the new one. Stop.
        if (pending.note.chainId !== network.chainId) {
          approvalsLeft.current = null;
          autoShieldAfterApprove.current = false;
          pendingShieldArgs.current = null;
          depositProof.current = null;
          setPendingKind(null);
          setPendingNote(null);
          setFormError(networkMovedMessage(pending.note.chainId, network));
          return;
        }
        txLog.writing("approve");
        writeContract({
          address: queued.token,
          abi: erc20Abi,
          functionName: "approve",
          args: [network.pool, nextApproval],
          gas: approveGasFor(network.chainId),
          chainId: network.chainId,
        });
        return;
      }
      approvalsLeft.current = null;
      setPendingKind(null);
      setClearingAllowance(false);
      // auto continue shield
      if (pending && network.pool && autoShieldAfterApprove.current) {
        autoShieldAfterApprove.current = false;
        // Keep handledHash on the approval: the deposit has its own hash, and
        // clearing it here let this approval's receipt count as the deposit.
        // Route through executeShield so the shieldBound (C1) branch applies
        // after an ERC20 approval too.
        // eslint-disable-next-line react-hooks/immutability -- declared further down; the effect runs after render, when it exists
        void executeShield(pending.value, pending.note, pending.commitment);
      }
      return;
    }

    let leafIndex: number | undefined;
    for (const log of receipt.logs) {
      try {
        const decoded = decodeEventLog({
          abi: shieldPoolAbi,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "Shielded") {
          leafIndex = Number(decoded.args.leafIndex);
          break;
        }
      } catch {
        /* not ours */
      }
    }
    // Only the deposit itself emits Shielded; any other receipt is not a deposit.
    // (Demo receipts carry no logs; the pretend chain only plays the deposit.)
    if (pendingKind !== "shield" || (leafIndex === undefined && !demo)) return;

    if (pendingNote) {
      // Landed: the note saved before sending (waiting, out of the balance) now counts
      saveLocalNote({
        ...pendingNote,
        txHash: hash,
        leafIndex,
        status: "open",
      });
    }
    setPendingNote(null);
    setPendingKind(null);
    pendingShieldArgs.current = null;
    depositProof.current = null;
    refreshNotes();
    void refetchEth();
    void refetchTok();
    void refetchAllow();
    void refetchAllTok();
    void refetchPool();
    // the page isn't waiting for money any more: what is left in the wallet is not news
    setWaitingFor(null);
    setLanded(null);
    countPerson("deposit", address, network.testnet);
    if (!demo) countAdd("add_done", network.testnet);
    void import("@/lib/track").then(({ track }) => {
      track("shield_success", {
        asset: sentLabel.replace(/[<\d.,]+/g, "").trim().slice(0, 16) || "asset",
      });
    });
    setSuccessTitle("Added privately");
    setSuccessAmount({ label: sentLabel, mark: sentMark });
    setSuccessBody(
      <span className="inline-flex items-center rounded-full bg-sealed-soft px-3 py-1 text-[13px] font-medium text-sealed">
        In your private balance
      </span>
    );
    setShowSuccess(true);
    void import("@/lib/onboarding").then(({ markOnboardingStep }) => {
      markOnboardingStep("shield");
      markOnboardingStep("faucet");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- executeShield reads this render's form; a new one every render must not run the receipt again
  }, [
    isSuccess,
    hash,
    receipt,
    pendingNote,
    pendingKind,
    address,
    network,
    assetAddress,
    sentLabel,
    refreshNotes,
    refetchEth,
    refetchTok,
    refetchAllTok,
    refetchAllow,
    refetchPool,
    writeContract,
    txLog,
    demo,
  ]);

  function parseAmount(): bigint | null {
    if (selectedToken) {
      return safeParseUnits(amount || "0", decimals);
    }
    return safeParseEther(amount || "0");
  }

  /**
   * What Max adds: the whole token balance, less a little on Tempo where gas is
   * paid in the stablecoin itself (the approve and the deposit need it), or the
   * gas coin less its gas reserve.
   */
  function spendableOf(balance: bigint | undefined, native: boolean, decimals: number): bigint {
    if (balance === undefined) return BigInt(0);
    const leave = native
      ? gasReserve
      : network.family === "tempo"
        ? BigInt(2) * BigInt(10) ** BigInt(Math.max(0, decimals - 2)) // ~0.02 of the token
        : arcGasReserve; // Arc: USDC pays the gas, so its approve and deposit are kept back
    return balance > leave ? balance - leave : BigInt(0);
  }
  const spendable = spendableOf(walletBalance, !selectedToken, decimals);
  /**
   * Max as it is typed in: the spendable amount floored to 6 decimals, so an
   * 18-decimal coin (BNB, ETH, USDT and USDC on BNB Chain) reads 0.003868, not
   * 0.003868049052992449. The dust left behind is under a millionth of a coin.
   */
  function maxOf(spendable: bigint, decimals: number): bigint {
    if (decimals <= 6) return spendable;
    const step = BigInt(10) ** BigInt(decimals - 6);
    const floored = (spendable / step) * step;
    return floored > BigInt(0) ? floored : spendable;
  }
  const maxPick = maxOf(spendable, decimals);
  const typedAdd = amount.trim() ? parseAmount() : null;

  // An empty wallet: its own address to send money to, in place of a form it can't fill in (lib/firstDeposit).
  const settledForm = connectedOk && !screenBlocked && !working && !showSuccess && !formError && !writeError;
  const screen = addScreen({ ready: settledForm, nothing: walletEmpty, testnet: network.testnet, paused, demo });
  if (screen === "address" && (waitingFor !== walletKey || landed)) {
    setWaitingFor(walletKey);
    setLanded(null);
  } else if (waiting && settledForm && !walletEmpty && !allTokenBals.includes(undefined) && (!nativeOk || ethBal)) {
    const best = pickAddAsset(inWallet().filter((r) => spendableOf(r.raw, r.id === "eth", r.decimals) > BigInt(0)));
    // a coin sent for the fee can land first; the money itself then takes its place
    const untouched = !landed || (assetChoice === landed.id && amount === landed.amount);
    if (best && best.id !== landed?.id && untouched) {
      const filled = formatUnits(maxOf(spendableOf(best.raw, best.id === "eth", best.decimals), best.decimals), best.decimals);
      setLanded({ id: best.id, amount: filled });
      setAssetChoice(best.id);
      setAmount(filled);
    }
  }
  useEffect(() => {
    if (landed) void Promise.allSettled([refetchTok(), refetchAllow()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, [landed]);

  // Anonymous daily totals (lib/funnel): each at most once a day in this browser, never in the demo.
  const opened = isConnected && Boolean(address) && settled && !demo;
  useEffect(() => {
    if (opened) countAdd("add_opened", network.testnet);
  }, [opened, network.testnet]);
  const cameEmpty = !demo && screen !== "form";
  useEffect(() => {
    // a wallet this visit's own deposit just emptied did not come empty
    if (cameEmpty && handledHash.current === null) countAdd("add_empty", network.testnet);
  }, [cameEmpty, network.testnet]);

  function limitText(v: bigint): string {
    return `${displayAmount(v, decimals)} ${symbol}`;
  }

  /** Why the vault's deposit limits refuse this amount, or null. */
  function limitProblem(value: bigint): string | null {
    if (!limitsOn) return null;
    if (!limit || limit[1] === BigInt(0)) {
      return `${symbol} deposits are closed right now. Private payments and cash out still work.`;
    }
    if (limitPer !== null && value > limitPer) {
      return `One deposit can be up to ${limitText(limitPer)}.`;
    }
    if (limitRoom !== null && value > limitRoom) {
      return limitRoom === BigInt(0)
        ? `The vault is at its deposit limit for ${symbol}. Try again later.`
        : `The vault has room for ${limitText(limitRoom)} more right now.`;
    }
    return null;
  }

  function validate(): string | null {
    if (paused) return DEPOSITS_PAUSED_MESSAGE;
    if (!deployed) return "Pool not configured.";
    if (!isConnected || !onProduct) return network.testnet ? "Connect and switch to testnet." : `Connect and switch to ${network.label}.`;
    const value = parseAmount();
    if (value === null) return "Invalid amount.";
    if (value <= BigInt(0)) return "Amount must be greater than zero.";
    if (walletBalance !== undefined && value > walletBalance) {
      return `Not enough ${symbol}.`;
    }
    const overLimit = limitProblem(value);
    if (overLimit) return overLimit;
    if (selectedToken && arcGasReserve > BigInt(0) && walletBalance !== undefined && value > walletBalance - arcGasReserve) {
      // Arc pays gas in the same USDC: the whole balance would leave nothing for the approve and the deposit.
      return `Leave a little ${symbol} for gas.`;
    }
    if (!selectedToken && ethBal) {
      // value is at most the balance here (checked above), so this also catches the whole balance
      if (value > ethBal.value - gasReserve) {
        return `Leave a little ${network.primaryAsset.symbol} for gas.`;
      }
    }
    return null;
  }

  /**
   * A token deposit's approve and deposit are paid in the chain's gas coin. A
   * wallet with none refuses the approve before anything is sent, in words viem
   * passes on as the call reverting. Said plainly here instead. Not blocked up
   * front: some wallets pay the fee in a stablecoin for the person.
   */
  function noGasFundsText(): string {
    return `You need a little ${network.primaryAsset.symbol} on ${network.label} for the network fee.`;
  }

  /**
   * The proof that binds a deposit (C1): commitment == Poseidon(secret, amount,
   * asset). Made once per note: onSubmit starts it, executeShield waits for it.
   */
  function proveDeposit(value: bigint, note: LocalNote, commitment: Hex, asset: Address): Promise<Hex> {
    const started = depositProof.current;
    if (started && started.commitment === commitment) return started.proofBytes;
    const proofBytes = import("@/lib/proveClient")
      .then(({ proveShieldInBrowser }) =>
        proveShieldInBrowser({
          commitment: BigInt(commitment).toString(),
          amount: value.toString(),
          asset: BigInt(asset).toString(),
          secret: BigInt(note.secret).toString(),
        })
      )
      .then((made) => made.proofBytes);
    // a failure is read where the proof is awaited (executeShield)
    proofBytes.catch(() => undefined);
    depositProof.current = { commitment, proofBytes };
    return proofBytes;
  }

  /**
   * The deposit's call while the page is still on the note's network, or null
   * (said in the form). Checked again right before the wallet is asked: the
   * page can move to another network while the proof is made or the approval
   * is mined, and the deposit must not go out on the old one behind it.
   */
  function callForNote(note: LocalNote, proofBytes: Hex | null): DepositCall | null {
    // NetworkProvider names a switch to lib code as it happens, before the next render
    const shown = getActiveNetwork();
    const page = shown.chainId !== note.chainId ? shown : networkNow.current;
    const call = depositCall(note, page, proofBytes);
    if (!call) setFormError(networkMovedMessage(note.chainId, page));
    return call;
  }

  /** Stop a deposit before it went out: a note saved for it is dropped again (lib/shield dropUnsentNote). */
  function stopDeposit(saved: LocalNote | null) {
    if (saved) dropUnsentNote(saved.id);
    setPendingKind(null);
    setPendingNote(null);
    pendingShieldArgs.current = null;
    depositProof.current = null;
  }

  async function executeShield(value: bigint, note: LocalNote, commitment: Hex) {
    // The deposit is the note's: its chain, vault and asset, whatever the form
    // shows by now (lib/depositFlow depositCall), and only while the page is
    // still on that network (callForNote).
    if (!callForNote(note, null)) return stopDeposit(null);
    setPendingNote(note);
    setPendingKind("shield");
    // The note's secret is the money: keep it in the browser before anything is
    // sent, out of the balance until the chain shows it (lib/claimSweep settles it
    // if this tab never hears back). A refused wallet prompt drops it again.
    // A save that never settles stops the deposit before the wallet is asked (saveWithin), and the note is dropped.
    const keepUntilLanded = () => saveWithin(saveLocalNote({ ...note, status: "open", sweepPending: true }));

    // C1 (audit): a hardened pool requires a proof that commitment ==
    // Poseidon(secret, amount, asset), submitted via shieldBound(). On legacy
    // pools (shieldVerifier unset) plain shield() still works, unchanged.
    if (shieldVerifierLive) {
      try {
        const proofBytes = await proveDeposit(value, note, commitment, note.asset);
        // a switch while the proof was made: stop before the note is saved
        if (!callForNote(note, proofBytes)) return stopDeposit(null);
        // stored and read back before the wallet is asked: a refused write stops here
        await keepUntilLanded();
        // and one while it was saved: right before the wallet is asked
        const call = callForNote(note, proofBytes);
        if (!call) return stopDeposit(note);
        txLog.writing("shield");
        writeContract({
          ...call,
          abi: shieldPoolAbi,
          gas: depositGasFor(note.chainId, true),
          chainId: networkNow.current.chainId,
        } as Parameters<typeof writeContract>[0]);
      } catch (err) {
        // The note store's own words say what to do; a prover or chunk-load error is no use to read.
        // A proof or a save that took too long (the prover was restarted): nothing went out, Add starts again.
        setFormError(
          isDepositTimeout(err)
            ? depositTimedOutMessage(!isNativeAsset(note.asset))
            : err instanceof Error && (err.name === "NoteSaveError" || err.name === "SignedOutError")
              ? err.message
              : "Could not prepare your private deposit. Try again."
        );
        stopDeposit(note);
      }
      return;
    }

    try {
      await keepUntilLanded();
    } catch (err) {
      if (isDepositTimeout(err)) {
        setFormError(depositTimedOutMessage(!isNativeAsset(note.asset)));
        return stopDeposit(note);
      }
      setFormError(err instanceof Error ? err.message : "Could not save your private deposit. Try again.");
      setPendingKind(null);
      setPendingNote(null);
      return;
    }
    const call = callForNote(note, null);
    if (!call) return stopDeposit(note);
    txLog.writing("shield");
    writeContract({
      ...call,
      abi: shieldPoolAbi,
      gas: depositGasFor(note.chainId, false),
      chainId: networkNow.current.chainId,
    } as Parameters<typeof writeContract>[0]);
  }

  /** `afterBackup`: the backup step just finished or was skipped, so it isn't asked again. */
  async function onSubmit(e?: React.FormEvent, afterBackup = false) {
    e?.preventDefault();
    // the page is bound to another account than the one signed in: nothing is deposited
    if (scopeLeaving) {
      setFormError("Your wallet switched accounts. Reload the page to add money.");
      return;
    }
    const err = validate();
    if (err) {
      setFormError(err);
      return;
    }
    if (!network.pool || !address) return;
    if (vault.locked) {
      setFormError("Unlock your private balance with your passkey first.");
      return;
    }
    // Nothing is saved or sent yet: a browser with no backup is asked for one first.
    if (!afterBackup && backupGate.needed()) {
      setFormError(null);
      setBackupAsk(true);
      return;
    }
    // A private balance is about to live in this browser: ask it to keep its storage.
    keepStorage();

    const value = parseAmount();
    if (value === null) {
      setFormError("Invalid amount.");
      return;
    }

    // "Checking…" holds from the click until the approvals are worked out, so a
    // second click cannot start a second note and approval meanwhile.
    if (submitting.current) return;
    submitting.current = true;
    setChecking(true);
    if (!demo) countAdd("add_started", network.testnet);
    let ready: { note: LocalNote; commitment: Hex; steps: bigint[] } | null = null;
    try {
      ready = await prepareDeposit(value, network.pool, address);
    } catch {
      // nothing is saved or sent before prepareDeposit returns
      setFormError("Could not prepare your private deposit. Try again.");
    } finally {
      submitting.current = false;
      setChecking(false);
    }
    if (!ready) return;
    const { note, commitment, steps } = ready;

    setFormError(null);
    reset();
    setShowSuccess(false);
    handledHash.current = null;
    txLog.clear();
    // the success dialog's amount: two places, never rounded up
    setSentLabel(`${displayAmount(value, decimals)} ${symbol}`);
    setRunSteps(selectedToken && steps.length ? 2 : 1);
    setSentMark(selectedToken ? { id: selectedToken.id, symbol: selectedToken.symbol } : { id: nativeToken.id, symbol: nativeToken.symbol });
    pendingShieldArgs.current = { value, commitment, note };
    // Proved while any approval is mined, so the deposit goes out as soon as it lands.
    if (shieldVerifierLive) void proveDeposit(value, note, commitment, note.asset);

    if (selectedToken && steps.length) {
      autoShieldAfterApprove.current = true;
      approvalsLeft.current = { token: selectedToken.address, values: steps.slice(1) };
      setClearingAllowance(steps.length > 1);
      setPendingKind("approve");
      setPendingNote(note);
      sendApprove(selectedToken.address, steps[0]!);
      return;
    }

    await executeShield(value, note, commitment);
  }

  /**
   * Everything between the click and the first wallet prompt: screening, the
   * note, and the approvals it needs from an allowance read now. Null when
   * something stops the deposit (said in the form).
   */
  async function prepareDeposit(
    value: bigint,
    pool: Address,
    address: Address
  ): Promise<{ note: LocalNote; commitment: Hex; steps: bigint[] } | null> {
    // The allowance as the chain has it now, read alongside the screening: the
    // cached one can be from before an approval that already landed, and
    // approving again would cost a wallet prompt and a block for nothing.
    const allowanceNow: Promise<bigint | undefined> =
      selectedToken && !demo
        ? refetchAllow().then(
            (r) => (r.isSuccess ? (r.data as bigint) : allowance),
            () => allowance
          )
        : Promise.resolve(allowance);

    // Screen the depositing wallet on the server before the wallet signs (on
    // Tempo, also the asset's TIP-403 issuer policy for this deposit).
    const { allowed, scope, message } = await screenWallets([address], {
      chainId: network.chainId,
      asset: assetAddress,
      flow: "deposit",
    });
    if (!allowed && scope === "asset") {
      setFormError(message ?? SCREEN_BLOCKED_MESSAGE);
      return null;
    }
    if (!allowed) {
      setBlockedAddr(address);
      setFormError(null);
      return null;
    }

    let secret: `0x${string}`;
    let commitment: `0x${string}`;
    let nullifier: `0x${string}`;
    if (HASH_SCHEME === "poseidon") {
      const n = await makeBoundNotePoseidon(value, assetAddress, await walletDepositSecret(network));
      secret = n.secret;
      commitment = n.commitment;
      nullifier = n.nullifier;
    } else {
      const n = makeNoteMaterial(value, assetAddress);
      secret = n.secret;
      commitment = n.commitment;
      nullifier = n.nullifier;
    }
    // eslint-disable-next-line react-hooks/purity -- runs in the submit handler, never during render
    const now = Date.now();
    const note: LocalNote = {
      id: `${now}-${commitment.slice(0, 10)}`,
      chainId: network.chainId,
      pool,
      asset: assetAddress,
      amountWei: value.toString(),
      commitment,
      secret,
      nullifier,
      bound: true,
      scheme: HASH_SCHEME,
      from: address,
      createdAt: now,
      status: "open",
      source: "local",
    };

    // ERC20: approve first if needed. USDT on Ethereum refuses to change one
    // non-zero allowance into another, so a stale one (a deposit that never went
    // through) is set to 0 first. Only a non-zero allowance actually read is
    // reset; one that could not be read is read again instead of guessed.
    const steps = selectedToken ? approvalsBeforeDeposit(selectedToken, await allowanceNow, value) : [];
    if (steps === null) {
      setFormError(`Could not read your ${symbol} approval for the vault. Try again in a moment.`);
      return null;
    }
    return { note, commitment, steps };
  }

  function sendApprove(token: `0x${string}`, value: bigint) {
    if (!network.pool) return;
    txLog.writing("approve");
    writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "approve",
      // Exactly this deposit, never an open-ended allowance: a standing
      // approval would let any key on this account move more than it meant to.
      args: [network.pool, value],
      gas: approveGasFor(network.chainId),
      chainId: network.chainId,
    });
  }

  // Clear in-memory pending on wallet reject / failed write
  useEffect(() => {
    if (!writeError) return;
    // The deposit's note goes only when the wallet surely never sent it (lib/walletErrors).
    // A timeout or a lost reply can come after the wallet already sent it: then the note
    // stays saved and settles once the chain shows it (lib/claimSweep).
    if (pendingKind === "shield" && pendingNote) {
      if (surelyNotSent(writeError)) dropUnsentNote(pendingNote.id);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the wallet answered with an error after the deposit may have gone out: say the note is kept
      else setFormError(DEPOSIT_MAYBE_SENT);
    }
    if (pendingKind === "shield" || pendingKind === "approve") {
      setPendingNote(null);
      setPendingKind(null);
      pendingShieldArgs.current = null;
      depositProof.current = null;
      autoShieldAfterApprove.current = false;
      approvalsLeft.current = null;
      setClearingAllowance(false);
    }
  }, [writeError, pendingKind, pendingNote]);

  // The receipt wait gave up (a busy network). The deposit may still land: its
  // note is already saved and settles on its own, so stop the spinner and say so.
  useEffect(() => {
    // Only the deposit's own receipt: an approval's lost receipt is handled below.
    if (!receiptLost || !txLog.isDeposit(hash) || pendingKind !== "shield") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the receipt wait gave up on a busy network: stop waiting and say the deposit may still land
    setPendingNote(null);
    setPendingKind(null);
    pendingShieldArgs.current = null;
    depositProof.current = null;
    setFormError(DEPOSIT_SLOW);
    // The wait also gives up when the deposit reverted (wagmi throws on a reverted
    // receipt). Read the receipt once more and say so then: only the message changes.
    if (hash) {
      void publicClientFor(network)
        .getTransactionReceipt({ hash })
        .then(
          (r) => {
            if (r.status === "reverted") setFormError((cur) => (cur === DEPOSIT_SLOW ? DEPOSIT_REVERTED : cur));
          },
          () => undefined
        );
    }
    const t = window.setTimeout(() => refreshNotes(), 15_000);
    return () => window.clearTimeout(t);
  }, [receiptLost, hash, pendingKind, refreshNotes, txLog, network]);

  // The wait for an approval's receipt gave up (a busy RPC). It may have landed
  // anyway: read the allowance and go on to the deposit when it covers it,
  // instead of leaving the button to ask for the same approval again.
  useEffect(() => {
    if (!receiptLost || !hash || pendingKind !== "approve") return;
    const pending = pendingShieldArgs.current;
    const more = approvalsLeft.current?.values.length ?? 0;
    let live = true;
    // the button waits ("Checking…") rather than offer the approval again meanwhile
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a receipt wait gave up: hold the button while the allowance is read
    setChecking(true);
    void refetchAllow().then((r) => {
      setChecking(false);
      if (!live) return;
      const carryOn =
        pending !== null &&
        depositAfterLostApproval({
          depositWanted: autoShieldAfterApprove.current,
          amount: pending.value,
          approvalsLeft: more,
          allowance: r.isSuccess ? (r.data as bigint) : undefined,
        });
      autoShieldAfterApprove.current = false;
      approvalsLeft.current = null;
      setClearingAllowance(false);
      setPendingKind(null);
      if (carryOn && pending) {
        // Drop the approval's hash and lost wait first: the deposit gets its own.
        reset();
        void executeShield(pending.value, pending.note, pending.commitment);
        return;
      }
      pendingShieldArgs.current = null;
      depositProof.current = null;
      setPendingNote(null);
      setFormError("Your approval was sent, but the network is slow to confirm it. Check the link below, then try again.");
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- executeShield reads this render's form; the effect runs once per lost receipt
  }, [receiptLost, hash, pendingKind, refetchAllow]);

  // The wallet handed back a hash the network never got (15 Dec 2026, Base: "Submitted" and
  // "Adding privately…" for good, the account's nonce unmoved, the money still in the wallet). The
  // receipt wait never ends for a transaction the chain never saw, so while it runs the hash and the
  // account's pending nonce are read here too; past UNSEEN_TX_TIMEOUT with the hash unknown and the
  // nonce unmoved (lib/depositFlow txNeverReachedChain), the form stops and says nothing moved.
  //
  // A deposit's note stays saved (sweepPending): if the transaction turns up after all, the note
  // settles when it lands (lib/claimSweep reconcileClaims). Add again makes a new deposit, and the
  // two can't both take the money: Gloam approves exactly one deposit's amount (approve sets it
  // outright), so if both land, the second transferFrom reverts and moves nothing. A native coin
  // deposit has no allowance; if both of those land, both are the person's own, two notes in the
  // private balance.
  const sentWatch = useRef<{ hash: Hex; at: number; nonce: number | null; looked: number } | null>(null);
  useEffect(() => {
    if (demo || !hash || !address || isSuccess || receiptLost || (pendingKind !== "shield" && pendingKind !== "approve")) return;
    const kind = pendingKind;
    if (sentWatch.current?.hash !== hash) sentWatch.current = { hash, at: Date.now(), nonce: null, looked: 0 };
    const watch = sentWatch.current;
    const client = publicClientFor(network);
    let live = true;
    let looking = false;
    const look = async () => {
      // one read per poll, however often this effect runs again
      if (looking || Date.now() - watch.looked < UNSEEN_TX_POLL_MS - 1_000) return;
      looking = true;
      watch.looked = Date.now();
      const seen = await readSentTx(client, hash, address).finally(() => (looking = false));
      if (!live) return;
      // the nonce when the hash came back: the first read that answers
      if (watch.nonce === null) watch.nonce = seen.pendingNonce;
      if (!txNeverReachedChain({ sentAt: watch.at, now: Date.now(), known: seen.known, nonceAtSend: watch.nonce, pendingNonce: seen.pendingNonce, contract: seen.contract })) return;
      live = false;
      const token = kind === "shield" ? (pendingNote ? !isNativeAsset(pendingNote.asset) : false) : true;
      autoShieldAfterApprove.current = false;
      approvalsLeft.current = null;
      pendingShieldArgs.current = null;
      depositProof.current = null;
      setClearingAllowance(false);
      setPendingKind(null);
      setPendingNote(null);
      // drop the hash so the receipt wait and "Submitted" stop; the note is never dropped here
      reset();
      setFormError(txNeverReachedMessage(kind, network, token));
    };
    void look();
    const t = window.setInterval(() => void look(), UNSEEN_TX_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one watch per handed-back hash; pendingNote and reset are read when it stops
  }, [demo, hash, address, isSuccess, receiptLost, pendingKind, network]);

  const amtNum = Number(amount);
  // "1,25" or "-1" is refused out loud, never quietly turned into 125 or 1
  const amountProblem = amountTextError(amount, decimals);
  const usdHint =
    mark > 0 && Number.isFinite(amtNum) && amtNum > 0
      ? formatUsd(amtNum * mark)
      : null;

  if (!deployed) {
    return (
      <div className="gl-card max-w-[620px] p-6 sm:p-8">
        <span className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-1 text-[12px] font-medium text-warn">
          Not set up
        </span>
        <p className="t-title mt-4 text-foreground">
          The private vault is not on this network yet
        </p>
        <p className="mt-2 max-w-[52ch] text-[14px] leading-relaxed text-mute">
          The vault address is missing for {network.label}. Pick another network
          from the menu, or check back soon.
        </p>
      </div>
    );
  }

  // The wallet balance beside the field: two places, cut down. Max still writes every unit into the field.
  const maxDisplay = displayAmount(isConnected ? (walletBalance ?? BigInt(0)) : BigInt(0), decimals);


  // What stops this deposit before the wallet is asked, said on the button
  // itself; the checks on submit (validate) stay as they were.
  const typedValue = amount.trim() && !amountProblem ? parseAmount() : null;
  const liveLimit = typedValue !== null && typedValue > BigInt(0) ? limitProblem(typedValue) : null;
  const ctaStop: string | null = working
    ? null
    : paused
      ? "Deposits are paused"
    : scopeLeaving
      ? "Reload the page to add money"
    : walletBalance === BigInt(0)
      ? `No ${symbol} in this wallet`
      : !amount.trim() || (typedValue === null && !amountProblem) || (typedValue !== null && typedValue <= BigInt(0))
        ? "Enter an amount"
        : amountProblem
          ? "Enter a valid amount"
          : typedValue !== null && walletBalance !== undefined && typedValue > walletBalance
            ? `Not enough ${symbol}`
            : liveLimit
              ? limit && limit[1] === BigInt(0)
                ? `${symbol} deposits are closed`
                : "Over the deposit limit"
              : null;
  const faucet = network.testnet ? faucetFor(network.key) : null;
  // A long list reads worse than a short one: name the first two and say there are more.
  const sendable =
    tokens.length > 3
      ? `${tokens[0]?.symbol}, ${tokens[1]?.symbol} or another asset the vault takes`
      : tokens.map((t) => t.symbol).join(" or ");

  // Short words on the button while it works (founder review, 22 Dec 2026: the sentences read as
  // slow); "Sent" only once the network has the deposit, with a bar under it until it lands.
  const shieldSent = confirming && pendingKind === "shield" && Boolean(hash);
  const ctaLabel = checking
    ? "Checking"
    : isPending && pendingKind === "approve"
      ? clearingAllowance
        ? "Clear the old approval in your wallet"
        : "Approve in your wallet"
      : confirming && pendingKind === "approve"
        ? clearingAllowance
          ? "Clearing the old approval"
          : "Approving"
        : proving
          ? "Preparing"
          : isPending && pendingKind === "shield"
            ? "Confirm in your wallet"
            : shieldSent
              ? `Sent ${sentLabel}`
              : confirming && pendingKind === "shield"
                ? "Sending"
                : selectedToken &&
                    allowance !== undefined &&
                    parseAmount() !== null &&
                    (allowance as bigint) < (parseAmount() as bigint)
                  ? `Approve and add ${symbol}`
                  : `Add ${symbol} privately`;
  // How far this deposit is: each transaction asked for, then mined; the deposit's own landing is the end.
  const shieldShare = (() => {
    const at = pendingKind === "approve" || runSteps === 1 ? 0 : 1;
    const within = checking
      ? 0.05
      : isPending
        ? 0.3
        : confirming && pendingKind === "approve"
          ? 0.7
          : shieldSent
            ? 0.85
            : 0.15;
    return (at + within) / runSteps;
  })();
  const shieldProgressOn = working || (showSuccess && Boolean(hash));

  const assetPicker = (value: AssetChoice) => (
    <Select
      variant="pill"
      align="end"
      className="shrink-0"
      label="Asset to add"
      value={value}
      // the deposit under way is for the asset it started with
      disabled={working || pendingKind !== null}
      onChange={(v) => {
        setPickedOn(network.chainId);
        setAssetChoice(v);
        setAmount("");
      }}
      options={[
        ...(nativeOk
          ? [{ value: "eth", label: nativeToken.symbol, description: nativeToken.name, icon: <AssetMark id={nativeToken.id} symbol={nativeToken.symbol} size={30} /> }]
          : []),
        ...tokens.map((t) => ({
          value: t.id,
          label: t.symbol,
          description: t.name,
          icon: <AssetMark id={t.id} symbol={t.symbol} size={30} />,
        })),
      ]}
    />
  );
  // What an empty wallet is told to send: the asset asked for, else a dollar stablecoin, which most people come with.
  const toSend = pickedOn === network.chainId ? selectedToken : (tokens.find(isDollarStable) ?? selectedToken);

  if (!isConnected || !address) {
    return (
      <section className="gl-card min-w-0 p-5 sm:p-7">
        <DevKeysBanner compact />
        <AccountPrompt description="Move funds from your wallet into your private balance. The deposit amount and token are public." />
      </section>
    );
  }

  return (
    <>
      <div className="grid items-start gap-6">
        {elsewhere && !screenBlocked && !working && !showSuccess && (
          <MoneyElsewhere
            offer={elsewhere}
            onTake={(o) => {
              // this page stays: it opens on that network with that asset picked
              setPickedOn(o.chainId);
              setAssetChoice(o.id);
              setAmount("");
              setFormError(null);
              softVaultGo(offerHref(o), "replace");
            }}
          />
        )}
        <form onSubmit={onSubmit} className="gl-card min-w-0 p-5 sm:p-7">
          <DevKeysBanner compact />

          {/* titled by the page (Add funds), and the form says from where to where itself */}
          <h2 className="gl-action-title t-title text-foreground">Add privately</h2>
          {paused && (
            <p role="status" className="mt-3 text-[13.5px] text-mute">
              <span className="font-medium text-foreground">{DEPOSITS_PAUSED_TITLE}.</span> Your private balance,
              payments and cash out work as usual.
            </p>
          )}

          {/* `waiting`: said only on the network and wallet it landed in */}
          {waiting && landed?.id === assetChoice && !working && !showSuccess && <MoneyLanded symbol={symbol} />}

          {screen === "address" ? (
            <WalletAddressToFund
              address={address}
              what={toSend?.symbol ?? network.primaryAsset.symbol}
              network={network.label}
              picker={tokens.length + Number(nativeOk) > 1 ? assetPicker(toSend?.id ?? "eth") : undefined}
              feeCoin={
                toSend && !feeInStablecoin(network) && ethBal?.value === BigInt(0) && !(connector?.id === EMBEDDED_CONNECTOR_ID && SPONSOR_CHAINS.has(network.chainId))
                  ? network.primaryAsset.symbol
                  : null
              }
            />
          ) : (
          <>
          <div className="mt-6">
            {/* from: your wallet */}
            <div className="gl-inputcard p-5 sm:p-6">
              {/* the balance is never cut: on the narrowest phones "In wallet" goes, then the row wraps */}
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px]">
                <label htmlFor="shield-amount" className="shrink-0 whitespace-nowrap text-mute">
                  You add
                </label>
                <span className="flex min-w-0 items-center gap-1">
                <button
                  type="button"
                  disabled={!isConnected || refreshing}
                  onClick={() => void refreshBalances()}
                  aria-label="Refresh balance"
                  title="Refresh balance"
                  className="-my-2 grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-panel hover:text-foreground disabled:opacity-45"
                >
                  <span className={refreshing ? "animate-spin motion-reduce:animate-none" : ""}>
                    <RefreshIcon />
                  </span>
                </button>
                <span className="tnum -my-2 inline-flex min-h-10 items-center whitespace-nowrap text-mute">
                  <span className="max-[359px]:sr-only">In wallet&nbsp;</span>
                  {maxDisplay} {symbol}
                </span>
                </span>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <input
                  id="shield-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(amountChars(e.target.value))}
                  className="gl-amount-input tnum min-w-0 flex-1 bg-transparent text-[40px] font-light leading-[1.15] tracking-[-0.02em] text-foreground outline-none! placeholder:text-faint sm:text-[46px]"
                  aria-label="Amount to add"
                />
                {assetPicker(assetChoice)}
              </div>
              <p
                className={`tnum mt-1 min-h-5 text-[13px] ${amountProblem ? "text-danger" : liveLimit ? "text-warn" : "text-mute"}`}
                role={amountProblem || liveLimit ? "alert" : undefined}
              >
                {amountProblem ?? liveLimit ?? (usdHint ? `≈ ${usdHint}` : " ")}
              </p>
              {isConnected && spendable > BigInt(0) && (
                <CashOutPercentChips
                  balance={spendable}
                  decimals={decimals}
                  current={typedAdd}
                  maxActive={typedAdd !== null && typedAdd === maxPick}
                  onPick={setAmount}
                  onMax={() => setAmount(formatUnits(maxPick, decimals))}
                  disabled={working}
                />
              )}
            </div>

            <div
              aria-hidden
              className="relative z-10 mx-auto -my-3 grid h-9 w-9 place-items-center rounded-full border-4 border-panel bg-sealed-soft text-sealed"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                <path d="M12 5v14m0 0l-5-5m5 5l5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>

            {/* to: private balance */}
            <div className="rounded-[16px] bg-surface p-[16px] sm:p-5">
              <div className="flex items-center justify-between gap-3 text-[13px]">
                <span className="min-w-0 text-mute">Into your private balance</span>
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-sealed">
                  <span className="h-1.5 w-1.5 rounded-full bg-sealed" aria-hidden />
                  Only you
                </span>
              </div>
              <FitText min={18} className="tnum mt-3 text-[28px] font-light leading-none tracking-[-0.02em] text-foreground">
                {amtNum > 0 ? typedAmount(amount) : displayAmountText("0")}{" "}
                <span className="text-[15px] tracking-normal text-mute">{symbol}</span>
              </FitText>
            </div>
          </div>

          <dl className="mt-5 divide-y divide-line text-[14px]">
            {limitsOn && limitPer !== null && limitPer > BigInt(0) && (
              <div className="flex h-11 items-center justify-between gap-3">
                <dt className="text-mute">Deposit limit</dt>
                <dd className="tnum text-foreground">{limitText(limitPer)} per deposit</dd>
              </div>
            )}
          </dl>

          <div className="mt-5">
            {!connectedOk ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3">
                <p className="text-[14px] text-mute">
                  Switch to {network.label} to add money.
                </p>
                <WalletMenu />
              </div>
            ) : screenBlocked ? (
              <p role="status" className="rounded-[16px] bg-surface px-4 py-3.5 text-center text-[14px] text-mute">
                {SCREEN_BLOCKED_MESSAGE}
              </p>
            ) : backupAsk && backupGate.route ? (
              <BackupStep
                route={backupGate.route}
                onDone={() => {
                  setBackupAsk(false);
                  void onSubmit(undefined, true);
                }}
                onSkip={() => {
                  backupGate.skip();
                  setBackupAsk(false);
                  void onSubmit(undefined, true);
                }}
              />
            ) : (
              <div className="relative">
                <button
                  type="submit"
                  disabled={working || ctaStop !== null}
                  className="btn btn-ink btn-lg btn-block"
                >
                  {shieldSent ? <SentCheck /> : working && <Spinner />}
                  {ctaStop ?? ctaLabel}
                </button>
                <FlowProgress
                  className="pointer-events-none absolute inset-x-6 -bottom-[9px]"
                  active={shieldProgressOn}
                  share={showSuccess && Boolean(hash) ? 1 : shieldShare}
                />
              </div>
            )}
            {/* A testnet wallet with nothing the vault takes: say where it comes from. */}
            {screen === "test-funds" && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[16px] bg-surface px-4 py-3">
                <p className="min-w-0 text-[13.5px] leading-relaxed text-soft">
                  {faucet ? "Nothing to add yet. Get testnet funds first." : `Nothing to add yet. Send ${sendable} to this wallet first.`}
                </p>
                {faucet &&
                  (network.key === "tempo" ? (
                    <TempoFaucetButton className="btn btn-ghost h-10 shrink-0" />
                  ) : (
                    <a
                      href={faucet.url}
                      target={faucet.url.startsWith("http") ? "_blank" : undefined}
                      rel={faucet.url.startsWith("http") ? "noreferrer" : undefined}
                      className="btn btn-ghost h-10 shrink-0"
                    >
                      Get testnet funds
                    </a>
                  ))}
              </div>
            )}
          </div>

          </>
          )}

          {(formError || writeError) && (
            <p
              role="alert"
              className="mt-4 break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger"
            >
              {formError ||
                (writeError?.message.includes("OverDepositLimit")
                  ? "This deposit is over the vault's deposit limit. Try a smaller amount."
                  : lacksGasFunds(writeError) && network.family !== "tempo"
                    ? noGasFundsText()
                    : walletErrorForPeople(writeError, undefined, {
                        feeIn: network.family === "tempo" ? "stablecoin" : "gas",
                      }))}
            </p>
          )}
          {hash && !isSuccess && (
            <p className="mt-4 flex items-center justify-center gap-2 text-[13.5px] text-mute">
              Waiting for network confirmation.
              <a
                href={network.explorerTx(hash)}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                View transaction
              </a>
            </p>
          )}

          <p className="mt-4 text-center text-[12.5px] text-mute">Adding money is public. What you do after stays private.</p>
        </form>

          {!paused && bridgeVisible(network) && (!demo || process.env.NEXT_PUBLIC_BRIDGE_PREVIEW === "1") && (
            <BridgeInCard
              recipient={address ?? undefined}
              startOpen={searchParams.get("bridge") === "open"}
              onArrived={(arrived) => {
                // By address on mainnet (Tempo lists Relay's USDC as USDC.e), by symbol in a testnet preview.
                const dest = BRIDGE_DESTINATIONS[network.family]?.token;
                const landed = dest
                  ? (tokens.find((t) => t.address.toLowerCase() === dest.address.toLowerCase()) ??
                    tokens.find((t) => t.symbol === dest.symbol))
                  : undefined;
                if (landed) {
                  setPickedOn(network.chainId);
                  setAssetChoice(landed.id as AssetChoice);
                }
                setAmount(arrived);
                // The new balance can take a few seconds to show on the RPC.
                void refreshBalances();
                for (const ms of [4_000, 10_000]) window.setTimeout(() => void refreshBalances(), ms);
              }}
              onPrivate={() => {
                refreshNotes();
                void refetchPool();
              }}
            />
          )}
      </div>

      <SuccessModal
        open={showSuccess && Boolean(hash)}
        title={successTitle}
        body={
          <>
            {successBody}
          </>
        }
        logo={successAmount?.mark ? <AssetMark id={successAmount.mark.id} symbol={successAmount.mark.symbol} size={56} /> : undefined}
        amount={successAmount?.label}
        primaryHref={hash ? network.explorerTx(hash) : undefined}
        primaryLabel="View on explorer"
        secondaryLabel="Done"
        onClose={() => {
          setShowSuccess(false);
          setAmount("");
        }}
      />
    </>
  );
}

function AssetMark({
  id,
  symbol,
  size = 28,
}: {
  id: string | null;
  symbol: string;
  size?: number;
}) {
  if (!id) return <EthMark size={size} />;
  return <TokenLogo id={id} symbol={symbol} size={size} />;
}

/** ETH's real mark, the same one Portfolio and every token list show. */
function EthMark({ size = 28 }: { size?: number }) {
  return <TokenLogo id="eth" symbol="ETH" size={size} />;
}

function Spinner() {
  return (
    <span
      className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent opacity-80 motion-reduce:animate-none"
      aria-hidden
    />
  );
}
