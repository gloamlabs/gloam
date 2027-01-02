"use client";

/**
 * Add money > "Send ZEC, BTC or NEAR": a coin on its own chain, through NEAR
 * Intents (lib/nearIntents), into the person's own wallet as the stablecoin
 * this vault lists. They add it privately from there, a second step this says
 * up front. Shown only where 1Click reaches the chain and the flag is on;
 * Relay's panel (BridgeIn) stays next to it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { formatUnits } from "viem";
import { BRIDGE_DESTINATIONS, type BridgeStage } from "@/lib/bridge";
import { shortAddress } from "@/lib/chain";
import { amountChars, amountTextError, readAmountText } from "@/lib/amountText";
import { typedAmount } from "@/lib/amountShort";
import {
  NEAR_ADDRESS_HINT,
  NEAR_COINS,
  NEAR_IN_ENABLED,
  NEAR_PUBLIC_NOTE,
  loadNearTransfer,
  nearAddressProblem,
  nearAmount,
  nearArrives,
  nearCoin,
  nearInProblem,
  nearOrderUrl,
  nearPaymentText,
  nearTransferKey,
  nearUnits,
  nearVaultAsset,
  saveNearTransfer,
  type NearCoin,
  type NearInQuote,
  type NearKind,
} from "@/lib/nearIntents";
import { useModalFocus } from "@/hooks/useModalFocus";
import { track } from "@/lib/track";
import { Select } from "@/components/ui/Select";
import { ChainLogo, CostWarning, TokenMark, feeRows } from "./BridgeIn";
import { ByNearIntents, useNearStatus } from "./NearRoute";
import { useNetwork } from "./NetworkProvider";

const store = () => (typeof window === "undefined" ? null : window.localStorage);
/** Down to two places, as the amount field takes it. */
const down2 = (raw: string, decimals: number) => (Math.floor(Number(formatUnits(BigInt(raw), decimals)) * 100) / 100).toFixed(2);
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const refundKind = (c: NearCoin) => c.kind as Exclude<NearKind, "evm">;

/** The button on the add-money card, and the sheet it opens. Nothing where this route doesn't reach. */
export function NearBridgeIn({ recipient, onArrived }: { recipient: string; onArrived?: (amount: string) => void }) {
  const { network } = useNetwork();
  const [open, setOpen] = useState(false);
  const token = BRIDGE_DESTINATIONS[network.family]?.token;
  if (!NEAR_IN_ENABLED || network.chain.testnet || !token || !nearVaultAsset(network.chainId, token.address)) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost btn-sm">
        Send ZEC, BTC or NEAR
      </button>
      {open && (
        <NearSheet
          key={`${network.chainId}:${recipient}`}
          recipient={recipient}
          onClose={() => setOpen(false)}
          onArrived={(amount) => {
            setOpen(false);
            onArrived?.(amount);
          }}
        />
      )}
    </>
  );
}

function NearSheet({ recipient, onClose, onArrived }: { recipient: string; onClose: () => void; onArrived: (amount: string) => void }) {
  const { network } = useNetwork();
  const reduce = useReducedMotion();
  const dest = BRIDGE_DESTINATIONS[network.family]!;
  const saveKey = nearTransferKey(network.chainId, recipient);
  const [coinId, setCoinId] = useState(NEAR_COINS[0]!.id);
  const [amount, setAmount] = useState("");
  const [refundTo, setRefundTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // A transfer this browser was following is picked up where it was.
  const [quote, setQuote] = useState<NearInQuote | null>(() => loadNearTransfer(store(), saveKey));
  const dialog = useRef<HTMLDivElement>(null);
  const asked = useRef<AbortController | null>(null);
  useModalFocus(dialog, onClose);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
      asked.current?.abort();
    };
  }, []);

  const coin = nearCoin(coinId)!;
  const hint = NEAR_ADDRESS_HINT[refundKind(coin)];
  const amountError = amountTextError(amount, coin.decimals);
  const typed = readAmountText(amount, coin.decimals);
  const units = typed.ok ? nearUnits(typed.text, coin.decimals) : null;
  const refundProblem = refundTo ? nearAddressProblem(refundKind(coin), refundTo) : null;

  async function getAddress(e: React.FormEvent) {
    e.preventDefault();
    if (units === null || !typed.ok || !refundTo || refundProblem || loading) return;
    const ctrl = new AbortController();
    asked.current = ctrl;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/near-intents/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ network: network.key, coin: coin.id, amount: typed.text, recipient, refundTo }),
        signal: ctrl.signal,
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: NearInQuote; error?: { message?: string } } | null;
      if (ctrl.signal.aborted) return;
      if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? "Couldn't get an address right now. Try again.");
      const problem = nearInProblem(json.data, { coin: coin.id, amount: units, chainId: network.chainId, recipient, refundTo });
      if (problem) throw new Error(problem);
      saveNearTransfer(store(), saveKey, json.data);
      setQuote(json.data);
      track("bridge_address_created");
    } catch (err) {
      if (!ctrl.signal.aborted) setError(err instanceof Error && err.name !== "TypeError" ? err.message : "Couldn't reach Gloam. Check your connection and try again.");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }

  return createPortal(
    <div ref={dialog} tabIndex={-1} className="fixed inset-0 z-[210] flex items-end justify-center outline-none sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby="near-title">
      <motion.button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
      />
      <motion.div
        className="relative z-[1] max-h-[92dvh] w-full max-w-[440px] overflow-y-auto rounded-t-[24px] bg-panel px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-6 shadow-pop sm:rounded-[24px] sm:px-7 sm:pb-7"
        initial={reduce ? false : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="near-title" className="text-[20px] font-medium tracking-[-0.01em] text-foreground">
              Send from its own chain
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-mute">
              {`Two steps: it lands as ${dest.token.symbol} in your wallet on ${dest.chain}, then you add it privately.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {quote ? (
          <NearTransfer
            quote={quote}
            onArrived={() => {
              saveNearTransfer(store(), saveKey, null);
              track("bridge_arrived");
              onArrived(down2(quote.minOut, quote.decimals));
            }}
            onReset={() => {
              saveNearTransfer(store(), saveKey, null);
              setQuote(null);
              setError(null);
            }}
          />
        ) : (
          <form onSubmit={getAddress} className="mt-5 grid gap-4">
            <div>
              <p className="text-[13px] text-mute">Send</p>
              <Select
                className="mt-1.5 w-full"
                label="What to send"
                value={coinId}
                onChange={(id) => {
                  setCoinId(id);
                  setRefundTo("");
                  setError(null);
                }}
                options={NEAR_COINS.map((c) => ({
                  value: c.id,
                  label: c.symbol === c.chain ? c.symbol : `${c.symbol} on ${c.chain}`,
                  icon: <TokenMark src={c.logo} size={20} />,
                }))}
              />
            </div>

            <div>
              <label htmlFor="near-amount" className="text-[13px] text-mute">
                Amount
              </label>
              <div className="gl-inputwrap mt-1.5 flex h-12 items-center gap-2 px-3.5">
                <input
                  id="near-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0"
                  value={amount}
                  aria-invalid={amountError ? true : undefined}
                  onChange={(e) => setAmount(amountChars(e.target.value))}
                  className="tnum min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none! placeholder:text-faint"
                />
                <TokenMark src={coin.logo} size={20} />
                <span className="text-[14px] text-mute">{coin.symbol}</span>
              </div>
              {amountError && <p className="mt-1.5 text-[12.5px] text-warn">{amountError}</p>}
            </div>

            <div>
              <label htmlFor="near-refund" className="text-[13px] text-mute">
                {`Your ${hint.name}`}
              </label>
              <input
                id="near-refund"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={hint.example}
                value={refundTo}
                aria-invalid={refundProblem ? true : undefined}
                onChange={(e) => setRefundTo(e.target.value.trim())}
                className="gl-input tnum mt-1.5 h-12 px-3.5 text-[16px] sm:text-[14px]"
              />
              <p className={`mt-1.5 text-[12px] leading-relaxed ${refundProblem ? "text-warn" : "text-mute"}`}>
                {refundProblem ?? "If the transfer fails, the money goes back here. Use your own wallet, not an exchange."}
              </p>
            </div>

            {error && (
              <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] leading-relaxed text-danger">
                {error}
              </p>
            )}

            <button type="submit" disabled={units === null || !refundTo || refundProblem !== null || loading} className="btn btn-ink btn-lg btn-block">
              {loading ? "Getting an address…" : "Get a deposit address"}
            </button>
            <p className="text-center text-[12px] leading-relaxed text-mute">
              {NEAR_PUBLIC_NOTE} <ByNearIntents />
            </p>
          </form>
        )}
      </motion.div>
    </div>,
    document.body
  );
}

function NearTransfer({ quote, onArrived, onReset }: { quote: NearInQuote; onArrived: () => void; onReset: () => void }) {
  const coin = nearCoin(quote.coin)!;
  const status = useNearStatus(quote.depositAddress);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState<"address" | "amount" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const sendAmount = formatUnits(BigInt(quote.amountIn), coin.decimals);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    let live = true;
    import("qrcode")
      .then((m) => m.toDataURL(nearPaymentText(coin, quote.depositAddress, quote.amountIn), { margin: 1, width: 400 }))
      .then((url) => live && setQr(url))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [coin, quote.depositAddress, quote.amountIn]);

  const copy = useCallback(async (what: "address" | "amount", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      /* both are selectable text */
    }
  }, []);

  const stage = status?.stage ?? "waiting";
  const waiting = stage === "waiting";
  // Past its time and nothing seen: the address must not be paid any more.
  const expired = waiting && !status?.short && now > quote.sendBy;
  const rows: [string, React.ReactNode][] = [
    ["You get about", `${nearAmount(quote.amountOut, { decimals: quote.decimals, stable: true })} ${quote.symbol}`],
    ["At least", `${nearAmount(quote.minOut, { decimals: quote.decimals, stable: true })} ${quote.symbol}`],
    ...feeRows(quote, "Bridge fee"),
    ["Arrives", nearArrives(quote.timeSec, coin.chain)],
    ...(waiting ? ([["Send before", clock(quote.sendBy)]] as [string, React.ReactNode][]) : []),
    ["Refunds go to", shortAddress(quote.refundTo, 4)],
  ];

  return (
    <div className="mt-5" aria-live="polite">
      {expired ? (
        <p className="rounded-xl bg-warn-soft px-4 py-3 text-[13px] leading-relaxed text-warn">
          {`Time's up on this address. Don't send to it now, get a new one. If you already sent it, keep this open: it lands in your wallet or goes back to ${shortAddress(quote.refundTo, 4)}.`}
        </p>
      ) : (
        waiting && (
          <>
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[14px] leading-relaxed text-foreground">
              Send exactly
              <TokenMark src={coin.logo} size={18} />
              <button type="button" onClick={() => void copy("amount", sendAmount)} className="tnum min-h-10 font-medium underline decoration-line-strong underline-offset-4">
                {typedAmount(sendAmount)} {coin.symbol}
              </button>
              {`on ${coin.chain}`}
              {!coin.stable && <span className="tnum text-mute">{`(about $${quote.usdIn.toFixed(2)})`}</span>}
              {copied === "amount" && <span className="text-[12.5px] text-mute">Copied</span>}
            </p>
            {qr && (
              // eslint-disable-next-line @next/next/no-img-element -- a local data URL
              <img src={qr} alt={`Deposit address on ${coin.chain}`} width={200} height={200} className="mx-auto mt-3 aspect-square w-full max-w-[200px] rounded-2xl bg-white p-2" />
            )}
            <button
              type="button"
              onClick={() => void copy("address", quote.depositAddress)}
              className="mt-4 flex w-full items-center gap-3 rounded-xl border border-line px-3.5 py-3 text-left transition-colors hover:bg-surface"
            >
              <span className="tnum min-w-0 flex-1 break-all text-[13.5px] text-foreground">{quote.depositAddress}</span>
              <span className="shrink-0 text-[13px] font-medium text-foreground">{copied === "address" ? "Copied" : "Copy"}</span>
            </button>
          </>
        )
      )}

      <dl className="mt-4 divide-y divide-line text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex min-h-11 items-center justify-between gap-3">
            <dt className="text-mute">{k}</dt>
            <dd className="tnum text-right text-foreground">{v}</dd>
          </div>
        ))}
      </dl>

      {waiting && !expired && (
        <>
          <CostWarning
            quote={{
              send: { usd: quote.usdIn },
              receive: { amount: formatUnits(BigInt(quote.amountOut), quote.decimals), symbol: quote.symbol },
              feeUsd: quote.feeUsd,
            }}
          />
          <p className="mt-3 text-[12.5px] leading-relaxed text-mute">
            {`Send only ${coin.symbol} on ${coin.chain}, once, and the exact amount: an exchange that takes its fee out of it sends too little. Less than this is refunded, less the network fee.`}
          </p>
        </>
      )}

      <p
        className={`mt-4 flex items-center gap-2.5 rounded-2xl bg-surface px-4 py-3 text-[13.5px] ${
          stage === "done" ? "text-sealed" : stage === "refunded" || stage === "failed" ? "text-danger" : "text-foreground"
        }`}
      >
        <span
          aria-hidden
          className={`h-2 w-2 shrink-0 rounded-full ${
            stage === "done" ? "bg-sealed" : stage === "refunded" || stage === "failed" ? "bg-danger" : "animate-pulse bg-foreground/50 motion-reduce:animate-none"
          }`}
        />
        {statusLine(stage, status?.short ?? null, quote, coin)}
      </p>

      {stage === "done" ? (
        <button type="button" onClick={onArrived} className="btn btn-ink btn-lg btn-block mt-4">
          Add it privately
        </button>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" onClick={onReset} className="btn btn-ghost btn-sm">
            {expired ? "Get a new address" : "Start over"}
          </button>
          <a href={nearOrderUrl(quote.depositAddress)} target="_blank" rel="noopener noreferrer" className="text-[13px] text-mute underline underline-offset-4 hover:text-foreground">
            Follow it
          </a>
        </div>
      )}
      {stage === "moving" && (
        <p className="mt-3 flex items-center gap-1.5 text-[12px] leading-relaxed text-mute">
          <ChainLogo id={quote.chainId} size={16} />
          {`You can close this. It lands in your wallet on ${quote.chain} by itself.`}
        </p>
      )}
    </div>
  );
}

function statusLine(stage: BridgeStage, short: string | null, quote: NearInQuote, coin: NearCoin): string {
  if (short) return `Only ${short} ${coin.symbol} arrived, less than needed. It goes back to ${shortAddress(quote.refundTo, 4)}.`;
  switch (stage) {
    case "moving":
      return `Received. Sending it to ${quote.chain}…`;
    case "done":
      return `Arrived in your wallet on ${quote.chain}.`;
    case "refunded":
      return `Sent back to ${shortAddress(quote.refundTo, 4)}.`;
    case "failed":
      return "The transfer didn't go through. Follow it below to see where the money is.";
    default:
      return `Waiting for your ${coin.symbol}…`;
  }
}
