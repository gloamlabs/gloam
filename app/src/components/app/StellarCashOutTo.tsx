"use client";

/**
 * Cash out on Stellar, to another network: the private balance pays a contract
 * that can only send the money to that one address (lib/stellarPrivate/cctp),
 * and Circle delivers it there. Nothing is needed on that network. What arrives
 * and what it costs are shown before anything is proved, and the engine stops
 * if less would arrive.
 */
import { useEffect, useId, useState } from "react";
import { isAddress } from "viem";
import type { CctpSource } from "@/lib/cctp";
import { forwardFeeOf, outCosts } from "@/lib/stellarPrivate/cctp";
import { useAppAccount } from "@/lib/demo";
import { CashOutAddresses } from "./CashOutAddresses";
import { StarknetAmountCard, starkAmountProblem } from "./StarknetParts";
import { parseStarkAmount } from "./StarknetAccount";
import { STELLAR_TOKEN, useStellar } from "./StellarAccount";
import { CCTP, Row, cashedOutEnd, type Ended } from "./StellarBridgeParts";
import { StellarActionButton, StellarError, StellarPaused, StellarSteps, relayStop, stellarAmount } from "./StellarParts";

const { symbol, decimals } = STELLAR_TOKEN;

/** The address, checked a moment after typing stops: whether it can be paid, and whether Circle opens its USDC account. */
function useRecipient(dest: CctpSource, to: string) {
  const [read, setRead] = useState<{ to: string; problem: string | null; setup: boolean }>({ to: "", problem: null, setup: false });
  useEffect(() => {
    if (!to) return;
    let live = true;
    const t = window.setTimeout(() => {
      void Promise.all([import("@/lib/stellarPrivate/cctpClient"), import("@/lib/stellarWallet")])
        .then(([c, { WalletError }]) =>
          c.exitTo(CCTP, dest, to).then(
            ({ setup }) => ({ problem: null, setup }),
            (e: unknown) => ({ problem: e instanceof WalletError ? e.message : "Couldn't check that address. Check your connection.", setup: false }),
          ),
        )
        .catch(() => ({ problem: "Couldn't check that address. Check your connection.", setup: false }))
        .then((r) => live && setRead({ to, ...r }));
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [dest, to]);
  const known = read.to === to;
  return { ok: Boolean(to) && known && !read.problem, problem: to && known ? read.problem : null, checking: Boolean(to) && !known, setup: known && read.setup };
}

/** Cash out from the private balance to an address on `dest`. `min`: the relay's smallest cash out. */
export function StellarCashOutTo({ dest, min, onEnd }: { dest: CctpSource; min: bigint; onEnd: (e: Ended) => void }) {
  const st = useStellar()!;
  const { price, recipients, cashOutTo, info } = st.bridge;
  const id = useId();
  const wallet = useAppAccount();
  const svm = dest.kind === "svm";
  // To an EVM network it starts on the connected wallet, filled in once: typing over it or clearing it is kept.
  const mine = !svm && wallet.isConnected && wallet.address && isAddress(wallet.address) ? wallet.address : null;
  const [to, setTo] = useState(() => mine ?? "");
  const [filled, setFilled] = useState(Boolean(mine));
  if (!filled && mine && to === "") {
    setFilled(true);
    setTo(mine);
  }
  const type = (v: string) => {
    setFilled(true);
    setTo(v.trim());
  };
  const [amount, setAmount] = useState("");
  const recipient = useRecipient(dest, to);
  // Circle's price moves with the network it delivers on.
  useEffect(() => {
    const t = window.setInterval(() => void price().catch(() => {}), 20_000);
    return () => window.clearInterval(t);
  }, [price]);

  const value = parseStarkAmount(amount, decimals);
  const forward = info ? forwardFeeOf(info, dest.domain, recipient.setup) : null;
  const costs = value !== null && forward && st.feeBps !== null ? outCosts(value, st.feeBps, forward) : null;
  const working = st.task?.kind === "cashout";
  const problem = starkAmountProblem(amount, STELLAR_TOKEN, st.privateBalance) ?? (value !== null && value < min ? `Cash out at least 0.1 ${symbol}` : null);
  let stop = relayStop(st.relay);
  if (!stop) {
    if (!forward || st.feeBps === null) stop = info ? "The transfer fee isn't available right now" : "One moment";
    else if (!to) stop = `Enter an address on ${dest.name}`;
    else if (recipient.checking) stop = "Checking the address";
    else if (!recipient.ok) stop = "Check the address";
    else if (!amount.trim() || !value) stop = "Enter an amount";
    else stop = problem ?? (costs ? null : "That is less than the transfer fee");
  }
  const isMine = mine !== null && to.toLowerCase() === mine.toLowerCase();

  return (
    <>
      <div className="gl-inputcard p-5 sm:p-6" data-invalid={Boolean(recipient.problem) || undefined}>
        <label htmlFor={id} className="text-[13px] text-mute">
          To (an address on {dest.name})
        </label>
        <input
          id={id}
          value={to}
          disabled={working}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => type(e.target.value)}
          placeholder={svm ? "Solana address" : "0x..."}
          className="tnum mt-2 w-full min-w-0 truncate bg-transparent text-[16px] text-foreground outline-none! placeholder:text-faint"
        />
        <p className={`mt-1 min-h-5 text-[13px] ${recipient.problem ? "text-danger" : "text-mute"}`} role={recipient.problem ? "alert" : undefined}>
          {recipient.problem ?? (isMine ? "Your wallet. Another address works too; a fresh one is best." : " ")}
        </p>
      </div>
      <CashOutAddresses key={dest.kind} kind={svm ? "solana" : "evm"} own={mine ?? ""} value={to} load={recipients} disabled={working} onSelect={type} />
      <div className="mt-3">
        <StarknetAmountCard
          id={`xlm-cashout-${dest.chainId}`}
          plain
          label="Cash out"
          balanceLabel="Private balance"
          balance={st.privateBalance}
          token={STELLAR_TOKEN}
          amount={amount}
          onAmount={setAmount}
          problem={problem}
          disabled={working}
        />
      </div>
      <dl className="mt-3 divide-y divide-line text-[13.5px]">
        <Row name={`They get on ${dest.name}`}>{costs ? `${stellarAmount(costs.arrives)} ${symbol}` : value !== null && forward ? "Less than the transfer fee" : `0.00 ${symbol}`}</Row>
        <Row name="Transfer fee">
          {costs ? `${stellarAmount(costs.maxFee)} ${symbol}${recipient.setup ? ", with a new USDC account there" : ""}` : forward ? `About ${stellarAmount(forward.high * 10n)} ${symbol}` : info ? "Not available right now" : "..."}
        </Row>
        {st.feeBps !== null && <Row name={`Gloam's fee (${st.feeBps / 100}%)`}>{`${costs ? (costs.vaultFee > 0n && costs.vaultFee < 100_000n ? "Under 0.01" : stellarAmount(costs.vaultFee)) : "0.00"} ${symbol}`}</Row>}
        <Row name="Arrives">In a few minutes</Row>
      </dl>
      <StellarPaused />
      <div className="mt-5">
        <StellarActionButton
          kind="cashout"
          label={`Cash out to ${dest.name}`}
          stop={stop}
          onClick={() =>
            void cashOutTo(dest, to, value!, costs!.arrives).then((r) => {
              if (!r) return;
              setAmount("");
              onEnd(cashedOutEnd(r));
            })
          }
        />
      </div>
      <StellarSteps task={working ? st.task : null} amount={costs ? `${stellarAmount(costs.arrives)} ${symbol}` : undefined} className="mt-4" />
      <StellarError kind="cashout" className="mt-4" />
      <p className="mt-4 text-[12.5px] leading-relaxed text-mute">
        The amount and the address on {dest.name} are public, never which private account it came from.
      </p>
    </>
  );
}
