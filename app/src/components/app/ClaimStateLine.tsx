import { CLAIM_STATE_TITLE } from "@/lib/claimStatusCopy";
import type { ClaimState } from "@/lib/claimStatus";

/** The line above a claim link's amount: whether it can be claimed, said before anyone taps. */
export function ClaimStateLine({ state }: { state: ClaimState }) {
  const dot = state === "ready" || state === "unknown" || state === "locked" ? "bg-sealed" : state === "checking" ? "bg-line-strong" : "bg-warn";
  return (
    <p role="status" data-claim-state={state} className="t-eyebrow inline-flex items-center gap-2">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-300 ${dot}`} aria-hidden />
      {CLAIM_STATE_TITLE[state]}
    </p>
  );
}
