"use client";

import { Spinner } from "@/components/ui/Spinner";
import { STELLAR_TOKEN, useStellar } from "./StellarAccount";
import { stellarAmount } from "./StellarParts";

/**
 * An add sent before this page opened, or whose answer never came
 * (lib/stellarPrivate/pendingAdd): looked for until the vault says it landed or
 * that it can't any more, then what happened. Nothing while an add runs here.
 */
export function StellarLastAdd({ className = "" }: { className?: string }) {
  const st = useStellar();
  if (!st || st.task?.kind === "add") return null;
  const { adds, lastAdd } = st;
  if (!adds.length && !lastAdd) return null;
  const amount = (v: bigint) => `${stellarAmount(v)} ${STELLAR_TOKEN.symbol}`;
  return (
    <section role="status" aria-live="polite" className={`gl-card flex items-center gap-4 p-5 ${className}`}>
      {adds.length ? (
        <>
          <Spinner />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] text-foreground">Checking your last add</p>
            <p className="tnum mt-0.5 text-[13px] leading-relaxed text-mute">{amount(BigInt(adds[0]!.amount))}. Stellar hasn&apos;t shown yet whether it landed.</p>
          </div>
        </>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] text-foreground">{lastAdd!.landed ? "Your last add landed" : "Your last add didn't go through"}</p>
            <p className="tnum mt-0.5 text-[13px] leading-relaxed text-mute">
              {amount(lastAdd!.amount)} {lastAdd!.landed ? "is in your private balance." : "stayed in your Stellar wallet."}
            </p>
          </div>
          <button type="button" onClick={st.dismissAdd} className="btn btn-ghost btn-sm h-10 shrink-0">
            Done
          </button>
        </>
      )}
    </section>
  );
}
