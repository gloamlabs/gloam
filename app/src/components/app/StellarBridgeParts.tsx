"use client";

/**
 * What Add privately and Cash out on Stellar share for other networks: the
 * network picker, the rows of what it costs, how each one ends in words, and
 * the cards for what is still on its way, each with its way to carry on.
 */
import { useId, useMemo, useState, type ReactNode } from "react";
import { useConfig } from "wagmi";
import { ARC_ENABLED } from "@/lib/arc";
import { ARC_TESTNET_DOMAIN, type CctpSource } from "@/lib/cctp";
import { chainByDomain, stellarCctp } from "@/lib/stellarPrivate/cctp";
import type { WaitingExit } from "@/lib/stellarPrivate/cctpClient";
import { STELLAR_APP } from "@/lib/stellarPrivate/deployment";
import { Select, type SelectOption } from "@/components/ui/Select";
import { BringInQuickPick, ChainMark } from "./NetPickerParts";
import { STELLAR_TOKEN, shortStellar, useStellar } from "./StellarAccount";
import { StellarActionButton, StellarError, StellarSteps, stellarAmount } from "./StellarParts";
import type { BroughtIn, CashedOutTo } from "./useStellarBridge";

const { symbol } = STELLAR_TOKEN;
export const CCTP = stellarCctp(STELLAR_APP ?? "testnet");

/** How a move ended, as the success sheet says it. */
export type Ended = { title: string; body: string; amount: bigint; hash: string | null };

export function cashedOutEnd(r: CashedOutTo): Ended {
  const where = `${shortStellar(r.to)} on ${r.dest.name}`;
  return {
    amount: r.amount,
    hash: r.hash,
    ...(r.delivered
      ? { title: "Cashed out", body: `It arrived at ${where}, public there like any transfer.` }
      : { title: "On its way", body: `It is on its way to ${where}. Cash out shows it until it lands.` }),
  };
}

export function broughtInEnd(r: BroughtIn, source: CctpSource): Ended {
  return {
    amount: r.amount,
    hash: r.hash,
    ...(r.added
      ? { title: "Added privately", body: `It came in from ${source.name} and is in your private balance now.` }
      : { title: "In your Stellar wallet", body: `It came in from ${source.name} to ${shortStellar(r.to)}. Connect that wallet here to add it privately.` }),
  };
}

/** Every list here: Arc's testnet moves test USDC, and is named to nobody before Arc is on. */
const SHOWN: CctpSource[] = CCTP.chains.filter((c) => ARC_ENABLED || c.domain !== ARC_TESTNET_DOMAIN);

/** The networks USDC can come in from: the ones Circle prices whose wallets this app can ask. */
export function useBringInSources(): CctpSource[] {
  const info = useStellar()?.bridge.info;
  const { chains } = useConfig();
  return useMemo(() => {
    const ours = SHOWN.filter((c) => c.kind === "svm" || chains.some((x) => (x.id as number) === c.chainId));
    // Shown while Gloam's answer is on its way, so nothing on the page moves when it comes.
    if (!info) return ours;
    if (!info.on) return [];
    return ours.filter((c) => {
      const s = info.sources.find((x) => x.domain === c.domain);
      return s && (c.kind !== "svm" || s.fastBps !== null);
    });
  }, [info, chains]);
}

/** The networks a cash out can go to: the ones Circle prices delivery to. None while the contract it goes through isn't there. */
export function useCashOutNets(): CctpSource[] {
  const info = useStellar()?.bridge.info;
  return useMemo(() => {
    if (!CCTP.exitFactory) return [];
    if (!info) return SHOWN;
    if (!info.on) return [];
    return SHOWN.filter((c) => info.destinations.some((d) => d.domain === c.domain && d.forward && (c.kind !== "svm" || d.forwardSetup)));
  }, [info]);
}

/** Which network: Stellar itself (null), or another. */
export function StellarNetPicker({ title, label, home, line, nets, value, onChange, quick, disabled }: {
  title: string;
  label: string;
  home: { label: string; description: string };
  line: (n: CctpSource) => string;
  nets: readonly CctpSource[];
  value: number | null;
  onChange: (chainId: number | null) => void;
  /** Show the first few as buttons too. */
  quick?: boolean;
  disabled?: boolean;
}) {
  const options: SelectOption<string>[] = [
    { value: "", ...home },
    ...nets.map((n) => ({ value: String(n.chainId), label: n.name, icon: <ChainMark id={n.chainId} />, description: line(n) })),
  ];
  return (
    <div className="gl-inputcard p-5 sm:p-6">
      <p className="text-[13px] text-mute">{title}</p>
      <Select label={label} value={value === null ? "" : String(value)} onChange={(v) => onChange(v ? Number(v) : null)} options={options} disabled={disabled} className="mt-2 w-full" />
      {quick && value === null && <BringInQuickPick sources={[...nets]} onPick={onChange} disabled={disabled} />}
    </div>
  );
}

export function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <dt className="text-mute">{name}</dt>
      <dd className="tnum text-right text-foreground">{children}</dd>
    </div>
  );
}

const CARD = "flex flex-col gap-3 rounded-[16px] bg-surface px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between";
const SAID = "tnum min-w-0 text-[14px] leading-relaxed text-foreground";
const DAY = 86_400_000;

/** Everything on its way between Stellar and another network. Nothing when there is nothing. */
export function StellarOnTheWay({ onEnd, className = "" }: { onEnd: (e: Ended) => void; className?: string }) {
  const st = useStellar();
  const [opened] = useState(() => Date.now());
  if (!st) return null;
  const { arriving, stopped, leaving, bringIn, sendOn, forget } = st.bridge;
  const working = st.task?.kind === "onway";
  const some = arriving.length + stopped.length + leaving.length > 0;
  // Another move has the page: its own wait says where that one is.
  const elsewhere = Boolean(st.task) && !working && st.task?.kind !== "refresh";
  if (elsewhere || (!working && !some && st.error?.kind !== "onway")) return null;
  const waiting = Boolean(st.task);
  return (
    <div className={`space-y-2 ${className}`}>
      {!working && (
        <>
          {arriving.map((p) => {
            const source = chainByDomain(CCTP, p.domain)!;
            return (
              <div key={p.tx} role="status" className={CARD}>
                <p className={SAID}>
                  {stellarAmount(BigInt(p.amount) * 10n)} {symbol} from {source.name} is on its way to your Stellar wallet.
                </p>
                <span className="flex shrink-0 gap-2">
                  {opened - p.at > DAY && (
                    <button type="button" className="btn btn-quiet h-10" onClick={() => void forget(p)}>
                      Hide
                    </button>
                  )}
                  <button type="button" className="btn btn-ink h-10" disabled={waiting} onClick={() => void bringIn({ source, tx: p.tx }).then((r) => r && onEnd(broughtInEnd(r, source)))}>
                    Finish adding it
                  </button>
                </span>
              </div>
            );
          })}
          {stopped.map((w) =>
            w.terms && w.dest && w.to ? (
              <div key={w.exit} role="status" className={CARD}>
                <p className={SAID}>
                  {stellarAmount(w.amount)} {symbol} left your private balance and is waiting to go to {shortStellar(w.to)} on {w.dest.name}.
                </p>
                <button type="button" className="btn btn-ink h-10 shrink-0" disabled={waiting} onClick={() => void sendOn(w).then((r) => r && onEnd(cashedOutEnd(r)))}>
                  Send it on
                </button>
              </div>
            ) : (
              <FindIt key={w.exit} w={w} />
            ),
          )}
          {leaving.map(({ saved, dest }) => (
            <div key={saved.id} role="status" className={CARD}>
              <p className={SAID}>
                {stellarAmount(BigInt(saved.net) - BigInt(saved.exit.maxFee))} {symbol} is on its way to {shortStellar(saved.to)} on {dest.name}.
              </p>
              <StellarActionButton kind="refresh" label="Check again" onClick={() => void st.refresh()} className="btn btn-ghost h-10 shrink-0" />
            </div>
          ))}
        </>
      )}
      <StellarSteps task={working ? st.task : null} />
      <StellarError kind="onway" />
    </div>
  );
}

/** A cash out this browser and Gloam both lost the address of: the person says it, and it is found. */
function FindIt({ w }: { w: WaitingExit }) {
  const st = useStellar()!;
  const id = useId();
  const [net, setNet] = useState(String(SHOWN[0]!.chainId));
  const [to, setTo] = useState("");
  const options = SHOWN.map((n) => ({ value: String(n.chainId), label: n.name, icon: <ChainMark id={n.chainId} /> }));
  const dest = SHOWN.find((n) => String(n.chainId) === net)!;
  return (
    <div role="status" className="rounded-[16px] bg-surface px-4 py-3.5">
      <p className={SAID}>
        {stellarAmount(w.amount)} {symbol} left your private balance for another network and is waiting. Where was it going?
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select label="Network it was going to" value={net} onChange={setNet} options={options} className="sm:w-[200px]" />
        <label htmlFor={id} className="sr-only">
          Address on {dest.name}
        </label>
        <input
          id={id}
          value={to}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setTo(e.target.value.trim())}
          placeholder={dest.kind === "svm" ? "Solana address" : "0x..."}
          className="tnum h-11 w-full min-w-0 sm:flex-1 rounded-[12px] border border-line bg-panel px-3 text-[14px] text-foreground outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-foreground/40"
        />
        <button type="button" className="btn btn-ink h-11 shrink-0" disabled={!to || Boolean(st.task)} onClick={() => void st.bridge.find(w, dest, to)}>
          Find it
        </button>
      </div>
    </div>
  );
}
