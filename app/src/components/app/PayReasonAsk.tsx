"use client";

import { useEffect, useState } from "react";
import { PAY_REASONS, answerPayReason, sawPayReason, shouldAskPayReason, skipPayReason, type PayReason } from "@/lib/payReason";

/**
 * "What was this for?" under a finished private payment (lib/payReason). One
 * tap answers it. Mount it only once the payment is done; it decides itself
 * whether it is time to ask.
 */
export function PayReasonAsk({ testnet }: { testnet: boolean }) {
  const [state, setState] = useState<"ask" | "thanks" | "gone">(() => (shouldAskPayReason() ? "ask" : "gone"));
  const asking = state === "ask";
  useEffect(() => {
    if (asking) sawPayReason();
  }, [asking]);
  if (state === "gone") return null;
  if (state === "thanks") {
    return (
      <p role="status" className="mt-5 text-[13px] text-mute">
        Thanks. That helps.
      </p>
    );
  }
  const pick = (a: PayReason) => {
    answerPayReason(a, testnet);
    setState("thanks");
  };
  return (
    <div role="group" aria-label="What was this for? Optional" className="mt-6 border-t border-line pt-5">
      <p className="text-[13.5px] text-foreground">What was this for?</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {PAY_REASONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => pick(id)}
            className="gl-chip"
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-[12px] leading-relaxed text-mute">
        Optional. We only count the answer.{" "}
        <button
          type="button"
          onClick={() => {
            skipPayReason();
            setState("gone");
          }}
          className="underline underline-offset-4 hover:text-foreground"
        >
          No thanks
        </button>
      </p>
    </div>
  );
}
