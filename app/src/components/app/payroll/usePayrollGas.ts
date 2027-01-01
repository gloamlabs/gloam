"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import type { PayrollGasQuote } from "@/lib/payrollGas";
import { fetchPayrollGas } from "@/lib/payrollGasRun";

/** What the list on screen would pay for its gas: nothing to pay, still reading, unreadable, or the relay's answer. */
export type PayrollGasView =
  | { state: "none" }
  | { state: "loading" }
  | { state: "failed"; why: string }
  | { state: "ready"; amount: bigint | null; most: number | null };

/** A list being typed asks once it rests. */
const REST_MS = 400;
/** The network's price moves: read again while the page is open, sooner after a miss. */
const AGAIN_MS = 60_000;
const AGAIN_AFTER_MISS_MS = 10_000;

/** The network cost of a run the relay sends (lib/payrollGas). `on` is false when the company's own wallet sends it. */
export function usePayrollGas(p: { chainId: number; asset: Address; people: number; on: boolean }): PayrollGasView {
  const { chainId, asset, people, on } = p;
  const key = on && people > 0 ? `${chainId}:${asset.toLowerCase()}:${people}` : null;
  const [answer, setAnswer] = useState<{ key: string; quote: PayrollGasQuote | null; why: string } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    let timer = window.setTimeout(read, REST_MS);
    async function read() {
      let next = AGAIN_MS;
      try {
        const quote = await fetchPayrollGas({ chainId, asset, people });
        if (live) setAnswer({ key: key!, quote, why: "" });
      } catch (e) {
        next = AGAIN_AFTER_MISS_MS;
        // a price already on screen stays: the run reads it again before anything is paid
        const why = e instanceof Error ? e.message : "Couldn't read the network cost right now.";
        if (live) setAnswer((was) => (was?.key === key && was.quote ? was : { key: key!, quote: null, why }));
      }
      if (live) timer = window.setTimeout(read, next);
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, chainId, asset, people]);
  if (!key) return { state: "none" };
  if (answer?.key !== key) return { state: "loading" };
  if (!answer.quote) return { state: "failed", why: answer.why };
  return { state: "ready", amount: answer.quote.amount === null ? null : BigInt(answer.quote.amount), most: answer.quote.most };
}
