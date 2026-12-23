"use client";

/**
 * Add privately on Stellar, from another network: the person's own wallet sends
 * USDC there through Circle's CCTP, Gloam's relay delivers it to their Stellar
 * wallet, and the normal add follows, one wait for all of it
 * (lib/stellarPrivate/cctp says how).
 *
 * A burn that names the wrong receiver on Stellar loses the money, so it is
 * written in one place (cctpIn) and its exact bytes are read again as the
 * wallet is asked. Its transaction is kept in this browser at once; if that was
 * lost, pasting it carries on.
 */
import { useId, useState, type ReactNode } from "react";
import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { useConfig, useReadContract } from "wagmi";
import { circleFee, evmMessenger, type CctpSource } from "@/lib/cctp";
import { useAppAccount } from "@/lib/demo";
import type { GloamChainId } from "@/lib/networks";
import { approvalIn, payRelayTxs, wagmiPayActions, walletPaysAcrossChains } from "@/lib/relayWalletPay";
import { MIN_BRING_IN, bringInLands } from "@/lib/stellarPrivate/cctp";
import { StarknetAmountCard, starkAmountProblem } from "./StarknetParts";
import { parseStarkAmount } from "./StarknetAccount";
import { useStellar } from "./StellarAccount";
import { CCTP, Row, broughtInEnd, type Ended } from "./StellarBridgeParts";
import { StellarActionButton, StellarError, StellarSteps, relayStop, stellarAmount } from "./StellarParts";
import { EvmWalletMenu } from "./WalletMenu";
import type { BringInPlan } from "./useStellarBridge";

/** USDC as Circle counts it, and as every network but Stellar holds it. */
export const CIRCLE_USDC = { symbol: "USDC", decimals: 6 } as const;
const { symbol } = CIRCLE_USDC;
/** What Stellar keeps in a wallet with USDC on, and a little for the add's network fee: 1.7 XLM. */
const XLM_NEEDED = 1.7;

/** What both kinds of bring-in read from the amount: the fee, what lands, and why it can't go yet. */
export function useBringInAmount(source: CctpSource, balance: bigint | null) {
  const st = useStellar()!;
  const [amount, setAmount] = useState("");
  const value = parseStarkAmount(amount, CIRCLE_USDC.decimals);
  const { info } = st.bridge;
  const bps = info?.sources.find((s) => s.domain === source.domain)?.fastBps ?? null;
  const problem = starkAmountProblem(amount, CIRCLE_USDC, balance);
  const cap = st.maxAdd === null ? null : st.maxAdd / 10n;
  const xlm = Number(st.funding?.funds?.xlm ?? "0");
  let stop = relayStop(st.relay);
  if (!stop) {
    if (bps === null) stop = info ? "The transfer fee isn't available right now" : "One moment";
    else if (cap === 0n) stop = "Deposits are paused for a moment";
    else if (xlm < XLM_NEEDED) stop = "Your Stellar wallet needs about 2 XLM";
    else if (!amount.trim() || !value) stop = "Enter an amount";
    else if (problem) stop = problem;
    else if (value < MIN_BRING_IN) stop = `At least 1 ${symbol}`;
    else if (cap !== null && value > cap) stop = `At most ${stellarAmount(cap * 10n)} ${symbol} at once`;
  }
  const fee = bps === null ? (info ? null : "...") : value !== null ? `${stellarAmount(circleFee(value, bps) * 10n)} ${symbol} at most` : `${Number((bps / 100).toFixed(4))}% of the amount`;
  const lands = value !== null && bps !== null ? bringInLands(source, value, bps) : null;
  return { amount, setAmount, value, bps, problem, stop, fee, lands };
}

/** Under the amount: what it costs, the button, the wait, and the way back in for one already sent. */
export function BringInRest({ source, stop, fee, lands, network, plan, onEnd, onSent, connect }: {
  source: CctpSource;
  stop: string | null;
  fee: string | null;
  lands: bigint | null;
  /** What the wallet pays there. */
  network: ReactNode;
  plan: () => BringInPlan | null;
  onEnd: (e: Ended) => void;
  onSent: () => void;
  /** Shown in place of the costs and the button, while there is no wallet to pay from. */
  connect?: ReactNode;
}) {
  const st = useStellar()!;
  const working = st.task?.kind === "bringin";
  const go = (p: BringInPlan | null) => {
    if (!p) return;
    void st.bridge.bringIn(p).then((r) => {
      if (!r) return;
      onSent();
      onEnd(broughtInEnd(r, source));
    });
  };
  return (
    <>
      {connect ?? (
        <>
          <dl className="mt-3 divide-y divide-line text-[13.5px]">
            <Row name="You add privately">{lands !== null && lands > 0n ? `${stellarAmount(lands)} ${symbol}${source.fast ? " or a little more" : ""}` : `0.00 ${symbol}`}</Row>
            {source.fast && <Row name="Transfer fee">{fee ?? "Not available right now"}</Row>}
            <Row name="Gloam's fee">Free</Row>
            <Row name="Network fees">{network}</Row>
            <Row name="Arrives">In a few minutes</Row>
          </dl>
          <div className="mt-5">
            <StellarActionButton kind="bringin" label="Bring in privately" stop={stop} onClick={() => go(plan())} />
          </div>
        </>
      )}
      <StellarSteps task={working ? st.task : null} amount={lands ? `${stellarAmount(lands)} ${symbol}` : undefined} className="mt-4" />
      <StellarError kind="bringin" className="mt-4" />
      <p className="mt-4 text-[12.5px] leading-relaxed text-mute">
        Your wallet sends {symbol} on {source.name} to your Stellar wallet. That transfer is public. It becomes private once it is added.
      </p>
      <Already source={source} disabled={Boolean(st.task)} onCarryOn={(tx) => go({ source, tx, pasted: true })} />
    </>
  );
}

const TX = { evm: /^0x[0-9a-fA-F]{64}$/, svm: /^[1-9A-HJ-NP-Za-km-z]{64,90}$/ };

/** A transfer already sent that this browser doesn't know of: its transaction is enough to carry on. */
function Already({ source, disabled, onCarryOn }: { source: CctpSource; disabled: boolean; onCarryOn: (tx: string) => void }) {
  const id = useId();
  const [tx, setTx] = useState("");
  const good = TX[source.kind].test(tx);
  return (
    <details className="mt-3 text-[13px]">
      <summary className="flex min-h-11 cursor-pointer items-center text-soft">Sent it already and it isn&apos;t here?</summary>
      <label htmlFor={id} className="text-mute">
        Its transaction on {source.name}
      </label>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          value={tx}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setTx(e.target.value.trim())}
          placeholder={source.kind === "svm" ? "Signature" : "0x..."}
          className="tnum h-11 w-full min-w-0 sm:flex-1 rounded-[12px] border border-line bg-panel px-3 text-[14px] text-foreground outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-foreground/40"
        />
        <button type="button" className="btn btn-ghost h-11 shrink-0" disabled={!good || disabled} onClick={() => onCarryOn(tx)}>
          Carry on
        </button>
      </div>
    </details>
  );
}

/** Bring USDC in from an EVM network with the connected wallet. */
export function StellarBringIn({ source, onEnd }: { source: CctpSource; onEnd: (e: Ended) => void }) {
  const st = useStellar()!;
  const config = useConfig();
  const wallet = useAppAccount();
  const owner = wallet.isConnected && wallet.address ? (wallet.address as Address) : null;
  const canPay = Boolean(owner) && walletPaysAcrossChains(wallet.connector?.type);
  const usdc = `0x${source.usdc.slice(-40)}` as Address;
  const bal = useReadContract({
    address: usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner ?? "0x0000000000000000000000000000000000000000"],
    chainId: source.chainId as GloamChainId,
    query: { enabled: canPay, retry: 1, refetchInterval: 30_000 },
  });
  const balance = canPay && typeof bal.data === "bigint" ? bal.data : null;
  const a = useBringInAmount(source, balance);

  const plan = (): BringInPlan | null => {
    const { value, bps, amount } = a;
    if (!value || bps === null || !owner) return null;
    return {
      source,
      steps: [`Approving on ${source.name}`, `Sending from ${source.name}`],
      burn: async (step, to, keep) => {
        const [{ evmBurn, checkEvmBurn }, { WalletError }] = await Promise.all([import("@/lib/stellarPrivate/cctpIn"), import("@/lib/stellarWallet")]);
        const terms = { cctp: CCTP, source, to, amount: value, bps };
        const burn = evmBurn(terms);
        const act = wagmiPayActions(config);
        const messenger = evmMessenger(source) as Address;
        const allowed = await act.allowance(usdc, owner, messenger, source.chainId);
        const approve = { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [messenger, value] }), value: "0", chainId: source.chainId };
        const txs = allowed !== null && allowed >= value ? [burn] : [approve, burn];
        step(txs.length - 1 ? 0 : 1, "Confirm in your wallet");
        let wrong: unknown = null;
        const careful: typeof act = {
          ...act,
          send: async (tx) => {
            // The very bytes the wallet is asked for, read again.
            if (!approvalIn(tx.data)) {
              try {
                checkEvmBurn({ to: tx.to, data: tx.data as Hex, value: String(tx.value), chainId: tx.chainId }, terms);
              } catch (e) {
                wrong = e;
                throw e;
              }
            }
            return act.send(tx);
          },
        };
        const paid = await payRelayTxs(txs, { amount, symbol, chain: source.name, decimals: CIRCLE_USDC.decimals }, careful, (text) => {
          if (text && /bridge|Now confirm/i.test(text)) step(1, "Confirm in your wallet");
        });
        if (wrong) throw wrong;
        if (!paid.sent) throw new WalletError(paid.error);
        if (!paid.hash) throw new WalletError(`Your wallet may have sent it without saying so. If you see it on ${source.name}, paste its transaction below and it carries on.`);
        const drop = keep({ tx: paid.hash, amount: String(value) });
        step(1, `Waiting for ${source.name}`);
        // A receipt that can't be read isn't a no: Circle says whether it saw it.
        const rec = await act.receipt(paid.hash, source.chainId).catch(() => null);
        if (rec && rec.status !== "success") {
          drop();
          throw new WalletError(`It didn’t go through on ${source.name}. Nothing moved.`);
        }
        return paid.hash;
      },
    };
  };

  const connect = !canPay && (
    <div className="gl-inputcard p-5 sm:p-6">
      <p className="text-[14px] leading-relaxed text-foreground">
        Connect the wallet that holds your {symbol} on {source.name}.
      </p>
      {st.wallet?.freighter && (
        <p className="mt-1 text-[13px] leading-relaxed text-mute">It opens a private account of its own, apart from the one you opened with Freighter.</p>
      )}
      <div className="mt-4">
        <EvmWalletMenu />
      </div>
    </div>
  );

  return (
    <>
      {canPay && (
        <StarknetAmountCard
          id={`xlm-bring-${source.chainId}`}
          label="Bring in"
          balanceLabel={`In your wallet on ${source.name}`}
          balance={balance}
          token={CIRCLE_USDC}
          amount={a.amount}
          onAmount={a.setAmount}
          problem={a.problem}
          disabled={st.task?.kind === "bringin"}
        />
      )}
      <BringInRest
        source={source}
        stop={a.stop}
        connect={connect || undefined}
        fee={a.fee}
        lands={a.lands}
        network={`In your wallets, on ${source.name} and Stellar`}
        plan={plan}
        onEnd={onEnd}
        onSent={() => {
          a.setAmount("");
          void bal.refetch();
        }}
      />
    </>
  );
}
