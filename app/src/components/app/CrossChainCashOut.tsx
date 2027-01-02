"use client";

/**
 * Pay > Cash out, "Lands on" (lib/cashOutCrossChain): the same token on this
 * chain (the default, today's cash out), a stablecoin on another chain through
 * Relay, or a coin such as ZEC or BTC through NEAR Intents while that is on
 * (lib/nearIntents). This draws the picker, the address field for a chain
 * without 0x addresses, the price, and where an order stands after it is sent.
 * MoveView owns the cash out.
 */
import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { chainLogo } from "@/lib/bridge";
import { TokenLogo } from "./TokenLogo";
import type { BridgeStage } from "@/lib/bridge";
import { shortAddress } from "@/lib/chain";
import { displayAmountText } from "@/lib/amountShort";
import {
  crossChainAmountProblem,
  crossChainContractProblem,
  crossChainSource,
  relayOrderUrl,
  requestCrossChainQuote,
  validCrossChainRecipient,
  type CrossChainDestination,
  type CrossChainQuote,
} from "@/lib/cashOutCrossChain";
import { signInTo } from "@/lib/embeddedWallet";
import { NEAR_ADDRESS_HINT, NEAR_CASH_OUT_PUBLIC_NOTE, nearAddressProblem, nearAmount, nearArrives, nearExchangeNote, nearOrderUrl } from "@/lib/nearIntents";
import { FitText } from "@/components/ui/FitText";
import { logoImg } from "@/lib/logoImage";
import { ByNearIntents, useNearStatus } from "./NearRoute";

/** `src` is the mark of a chain Relay has no id for (a NEAR Intents destination). */
function ChainLogo({ id, src, size = 18 }: { id: number; src?: string; size?: number }) {
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- small local logos
      <img {...logoImg(src, size)} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
    );
  }
  return (
    <span className="relative inline-block shrink-0 overflow-hidden rounded-full" style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
      <img {...logoImg(chainLogo(id), size)} alt="" width={size} height={size} className="h-full w-full object-cover dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
      <img {...logoImg(chainLogo(id, true), size)} alt="" width={size} height={size} className="hidden h-full w-full object-cover dark:block" />
    </span>
  );
}

/** An amount from Relay, two places and cut down: "At least" never reads more than the order's minimum. */
const money = (v: string) => displayAmountText(v);

/** What a quote pays, its amount or its minimum: a coin such as BTC keeps six places. */
function landing(q: CrossChainQuote, which: "amount" | "minimum"): string {
  if (q.via !== "near") return money(q.receive[which]);
  const raw = which === "amount" ? q.receive.amountRaw : q.receive.minimumRaw;
  return nearAmount(raw, { decimals: q.destination.decimals, stable: q.destination.symbol.startsWith("USD") });
}

/** "Lands on": this chain as today, or another chain, in one dropdown. */
export function CrossChainPicker({
  chainId,
  chainLabel,
  symbol,
  destinations,
  value,
  onChange,
  disabled,
}: {
  chainId: number;
  chainLabel: string;
  symbol: string;
  destinations: CrossChainDestination[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
  const options: { id: string | null; chainId: number; logo?: string; label: string; hint: string }[] = [
    { id: null, chainId, label: chainLabel, hint: symbol },
    ...destinations.map((d) => ({ id: d.id, chainId: d.chainId, logo: d.chainLogo, label: d.chain, hint: d.token.symbol })),
  ];
  const current = options.find((o) => o.id === value) ?? options[0];
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // Close on a click outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);

  const pick = (i: number) => {
    onChange(options[i].id);
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div ref={wrap} className="relative">
      <p id="cashout-lands" className="text-[13px] text-mute">Lands on</p>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="cashout-lands cashout-lands-value"
        onClick={() => {
          setFocus(Math.max(0, options.indexOf(current)));
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setFocus(Math.max(0, options.indexOf(current)));
            setOpen(true);
          }
        }}
        className="mt-2 flex min-h-[52px] w-full items-center gap-3 rounded-[14px] border border-line bg-panel px-3.5 py-2.5 text-left transition-colors hover:border-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50 disabled:opacity-50"
      >
        <ChainLogo id={current.chainId} src={current.logo} size={22} />
        <span id="cashout-lands-value" className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] leading-snug text-foreground">{current.label}</span>
          <span className="block text-[12px] leading-snug text-mute">{current.hint}</span>
        </span>
        <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" className={`shrink-0 text-mute transition-transform ${open ? "rotate-180" : ""}`}>
          <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul
          ref={list}
          role="listbox"
          tabIndex={-1}
          aria-labelledby="cashout-lands"
          aria-activedescendant={`cashout-lands-${focus}`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
              button.current?.focus();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setFocus((i) => Math.min(options.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setFocus((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              pick(focus);
            } else if (e.key === "Tab") {
              setOpen(false);
            }
          }}
          className="absolute left-0 right-0 top-full z-40 mt-2 max-h-[320px] overflow-auto rounded-[16px] border border-line bg-panel p-1.5 shadow-pop outline-none"
        >
          {options.map((o, i) => {
            const active = o.id === current.id;
            return (
              <li
                key={o.id ?? "same"}
                id={`cashout-lands-${i}`}
                role="option"
                aria-selected={active}
                onPointerEnter={() => setFocus(i)}
                onClick={() => pick(i)}
                className={`flex min-h-[48px] cursor-pointer items-center gap-3 rounded-[12px] px-2.5 py-2 ${focus === i ? "bg-surface" : ""}`}
              >
                <ChainLogo id={o.chainId} src={o.logo} size={22} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] leading-snug text-foreground">{o.label}</span>
                  <span className="block text-[12px] leading-snug text-mute">{o.hint}</span>
                </span>
                {active && (
                  <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0 text-foreground">
                    <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {value !== null && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
          It moves to the other chain in the same step. It goes out now, all at once.
        </p>
      )}
    </div>
  );
}

/**
 * The address on the other chain and the live price. A Solana, Zcash or other
 * non-EVM address is typed here; an EVM one comes from MoveView's To. The price
 * is asked for again as the amount, the address or the fee changes. MoveView
 * keys this by destination, so a typed address never carries to another chain.
 */
export function CrossChainQuoteCard({
  networkKey,
  chainId,
  asset,
  destination,
  netAmount,
  evmRecipient,
  refundTo,
  ready,
  quote,
  onQuote,
  disabled,
}: {
  networkKey: string;
  chainId: number;
  asset: string;
  destination: CrossChainDestination;
  /** What the vault pays out after its fee, raw units. */
  netAmount: bigint;
  evmRecipient: Address | null;
  refundTo: Address | null;
  /** The amount and fee are known. */
  ready: boolean;
  /** The price for exactly these inputs, or null (MoveView drops one that no longer fits). */
  quote: CrossChainQuote | null;
  onQuote: (q: CrossChainQuote | null) => void;
  disabled?: boolean;
}) {
  const [typedTo, setTypedTo] = useState("");
  /** The last answer, for the inputs it was asked with. */
  const [result, setResult] = useState<{ key: string; error?: string } | null>(null);
  const source = crossChainSource(chainId, asset);
  const typed = destination.kind === "evm" ? null : NEAR_ADDRESS_HINT[destination.kind];
  const near = destination.via === "near";
  const recipient = typed ? typedTo : (evmRecipient ?? "");
  const recipientOk = recipient !== "" && validCrossChainRecipient(destination, recipient);
  /** One of Gloam's own contracts there (or a token it lists): the money could never come back. */
  const contractProblem = recipient !== "" ? crossChainContractProblem(destination, recipient) : null;
  const amountProblem = source ? crossChainAmountProblem(netAmount, source.decimals) : "This can't go to another chain.";
  const key = ready && recipientOk && refundTo && !amountProblem ? `${destination.id}:${recipient}:${refundTo}:${netAmount}` : null;
  const loading = key !== null && result?.key !== key;
  const error = key !== null && result?.key === key ? (result.error ?? null) : null;

  useEffect(() => {
    if (!key || !refundTo) return;
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      requestCrossChainQuote({ network: networkKey, asset, amount: netAmount, destination: destination.id, recipient, refundTo, signal: ctrl.signal })
        .then((q) => {
          if (ctrl.signal.aborted) return;
          setResult({ key });
          onQuote(q);
        })
        .catch((e: unknown) => {
          if (ctrl.signal.aborted) return;
          setResult({ key, error: e instanceof Error ? e.message : "Couldn't get a price right now. Try again." });
        });
    }, 600);
    return () => {
      ctrl.abort();
      window.clearTimeout(t);
    };
    // the key holds everything the price depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, networkKey]);

  return (
    <div className="space-y-3">
      {typed && destination.kind !== "evm" && (
        <div>
          <label htmlFor="cashout-far" className="text-[13px] text-mute">
            {typed.name}
          </label>
          <input
            id="cashout-far"
            value={typedTo}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => {
              setTypedTo(e.target.value.trim());
              onQuote(null);
            }}
            placeholder={near ? typed.example : "The Solana wallet that gets the USDC"}
            className="gl-input tnum mt-2"
          />
          {typedTo && !recipientOk && (
            <p className="mt-2 text-[12.5px] text-warn">
              {near
                ? nearAddressProblem(destination.kind, typedTo)
                : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(typedTo)
                  ? "That's a token or a program, not a wallet. Enter the wallet's own address."
                  : "That isn't a Solana address. Check it and paste it again."}
            </p>
          )}
          {near && nearExchangeNote(destination.kind) && (!typedTo || recipientOk) && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-mute">{nearExchangeNote(destination.kind)}</p>
          )}
        </div>
      )}

      <div className="rounded-[16px] bg-surface p-[16px] sm:p-5">
        <p className="text-[13px] text-mute">{`You get on ${destination.chain}`}</p>
        {quote ? (
          <>
            <FitText min={16} className="tnum mt-1.5 flex items-center gap-2 text-[22px] font-light leading-tight text-foreground">
              <ChainLogo id={destination.chainId} src={destination.chainLogo} size={20} />
              {landing(quote, "amount")} <span className="text-[14px] text-mute">{quote.destination.symbol}</span>
            </FitText>
            <p className="tnum mt-1 text-[12.5px] leading-relaxed text-mute">
              {`At least ${landing(quote, "minimum")} ${quote.destination.symbol}. Bridge fee about $${quote.feeUsd.toFixed(2)}. ${near ? `${nearArrives(quote.timeSec, quote.sourceChain)}.` : quote.timeSec > 0 && quote.timeSec < 120 ? "Usually under a minute." : "Usually a few minutes."}`}
            </p>
          </>
        ) : (
          <p className={`mt-1.5 text-[13px] leading-relaxed ${error || contractProblem || (amountProblem && ready) ? "text-warn" : "text-mute"}`}>
            {loading
              ? "Getting a price…"
              : error
                ? error
                : contractProblem
                  ? contractProblem
                  : amountProblem && ready
                    ? amountProblem
                    : !recipientOk
                      ? typed
                        ? `Paste the ${typed.name} to see the price.`
                        : `Pick the address on ${destination.chain} to see the price.`
                      : !refundTo
                        ? signInTo("see the price")
                        : "Getting a price…"}
          </p>
        )}
      </div>

      {refundTo && source && (
        <p className="text-[12.5px] leading-relaxed text-mute">
          {`If it can't land, the ${source.symbol} comes back to your wallet ${shortAddress(refundTo, 4)} on this chain${near ? ", less the network fee" : ""}. That refund would be public.`}
        </p>
      )}
      {near && (
        <p className="text-[12.5px] leading-relaxed text-mute">
          {NEAR_CASH_OUT_PUBLIC_NOTE} <ByNearIntents />
        </p>
      )}
    </div>
  );
}

type StatusProps = { quote: CrossChainQuote; fromChain: string; fromChainId: number };

/** Where a cash out to another chain stands, read from the route that carries it until it ends. */
export function CrossChainCashOutStatus(props: StatusProps) {
  return props.quote.via === "near" ? <NearCashOutStatus {...props} /> : <RelayCashOutStatus {...props} />;
}

function NearCashOutStatus(props: StatusProps) {
  const status = useNearStatus(props.quote.depositAddress);
  return <CashOutRoute {...props} stage={status?.stage ?? "waiting"} followHref={nearOrderUrl(props.quote.depositAddress)} />;
}

function RelayCashOutStatus(props: StatusProps) {
  const { quote } = props;
  const [stage, setStage] = useState<BridgeStage>("waiting");

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const started = Date.now();
    async function check() {
      try {
        const res = await fetch(
          `/api/bridge/status?requestId=${encodeURIComponent(quote.requestId)}&depositAddress=${encodeURIComponent(quote.depositAddress)}`,
          { cache: "no-store" }
        );
        const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: { stage: BridgeStage; outTx: string | null } } | null;
        if (!stopped && json?.ok && json.data) {
          setStage(json.data.stage);
          if (json.data.stage === "done" || json.data.stage === "refunded" || json.data.stage === "failed") return;
        }
      } catch {
        /* tried again below */
      }
      // stop asking after an hour; the Relay link still follows it
      if (!stopped && Date.now() - started < 60 * 60 * 1000) timer = window.setTimeout(() => void check(), 5_000);
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [quote.requestId, quote.depositAddress]);

  return <CashOutRoute {...props} stage={stage} followHref={relayOrderUrl(quote.requestId)} />;
}

function CashOutRoute({ quote, fromChain, fromChainId, stage, followHref }: StatusProps & { stage: BridgeStage; followHref: string }) {
  const near = quote.via === "near";
  const d = quote.destination;
  const trouble = stage === "refunded" || stage === "failed";
  const state = stage === "done" ? "Arrived" : trouble ? (stage === "refunded" ? "Refunded" : "Not delivered") : "On its way";

  return (
    <div className="space-y-3">
      <div className="rounded-[18px] bg-surface px-5 py-4 text-left">
        {/* What arrives: the token's own mark and the amount, its status at the right */}
        <div className="flex items-center gap-3">
          {near ? <ChainLogo id={d.chainId} src={d.logo} size={36} /> : <TokenLogo id={d.symbol.toLowerCase()} symbol={d.symbol} size={36} />}
          <FitText min={16} className="tnum min-w-0 flex-1 text-[22px] font-light leading-none tracking-[-0.02em] text-foreground">
            {landing(quote, "amount")} <span className="text-[14px] tracking-normal text-mute">{d.symbol}</span>
          </FitText>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-[12.5px] ${
              trouble ? "text-warn" : stage === "done" ? "font-medium text-sealed" : "text-mute"
            }`}
          >
            {stage === "done" && (
              <span aria-hidden className="grid h-5 w-5 place-items-center rounded-full bg-sealed text-panel">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                  <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            )}
            {state}
          </span>
        </div>

        {/* The route: from chain to chain, a dot travelling the line until it lands */}
        <div className="mt-4 flex items-center gap-2.5 border-t border-line pt-4" aria-label={`${fromChain} to ${d.chain}`}>
          <span className="inline-flex min-w-0 items-center gap-2">
            <ChainLogo id={fromChainId} size={20} />
            <span className="truncate text-[13px] text-soft">{fromChain}</span>
          </span>
          <span aria-hidden className={`relative mx-1 h-[2px] min-w-8 flex-1 rounded-full ${stage === "done" ? "bg-sealed" : "bg-line"}`}>
            {!trouble && stage !== "done" && (
              <span className="gl-route-dot absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-foreground motion-reduce:hidden" />
            )}
          </span>
          <span className="inline-flex min-w-0 items-center gap-2">
            <ChainLogo id={d.chainId} src={d.chainLogo} size={20} />
            <span className="truncate text-[13px] text-soft">{d.chain}</span>
          </span>
        </div>
      </div>
      {trouble && (
        <p className="text-[12.5px] leading-relaxed text-warn">
          {`It couldn't land, so the ${quote.sourceSymbol} goes back to your wallet ${shortAddress(quote.refundTo, 4)}. `}
          <a href={followHref} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">
            Follow it
          </a>
        </p>
      )}
      {near && !trouble && (
        <a href={followHref} target="_blank" rel="noopener noreferrer" className="text-[12.5px] text-mute underline underline-offset-4 hover:text-foreground">
          Follow it on NEAR Intents
        </a>
      )}
      {!near && (
      <a
        href="https://relay.link"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-2 text-[12px] text-mute opacity-80 transition-opacity hover:opacity-100"
      >
        Powered by
        {/* eslint-disable-next-line @next/next/no-img-element -- small local logo */}
        <img src="/brand/partners/relay.svg" alt="Relay" width={62} height={14} className="inline-block h-[14px] w-auto dark:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element -- small local logo */}
        <img src="/brand/partners/relay-white.svg" alt="Relay" width={62} height={14} className="hidden h-[14px] w-auto dark:inline-block" />
      </a>
      )}
    </div>
  );
}
