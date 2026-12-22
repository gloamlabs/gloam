import type { ReactNode } from "react";
import type { ClaimState } from "@/lib/claimStatus";
import { CLAIM_STATE_HELP, claimable } from "@/lib/claimStatusCopy";
import { logoImg } from "@/lib/logoImage";
import { ClaimStateLine } from "./ClaimStateLine";

/**
 * The top of the claim screen a claim link opens in the app: whether it can be
 * claimed, the amount, the network and the sender's note. The same words and
 * look as the /claim page it follows, so the two read as one step each, with no
 * code to look at and nothing to find on the page.
 */
export function ClaimHead({
  state,
  logo,
  amount,
  network,
  note,
}: {
  state: ClaimState;
  logo?: ReactNode;
  /** "5.00 USDC", or null while the link is being read or is locked with a phrase. */
  amount: string | null;
  /** `logo` is the network's mark, a local file. */
  network: { label: string; logo: string };
  note?: string;
}) {
  const help = CLAIM_STATE_HELP[state];
  return (
    <div>
      <ClaimStateLine state={state} />
      {amount ? (
        <div className="mt-4 flex min-w-0 items-center gap-3">
          {logo}
          <h3 className={`tnum min-w-0 break-words text-[36px] font-light leading-none tracking-[-0.025em] transition-colors duration-300 sm:text-[44px] ${claimable(state) ? "text-foreground" : "text-mute"}`}>{amount}</h3>
        </div>
      ) : (
        <h3 className="mt-4 text-[28px] font-light leading-[1.1] tracking-[-0.02em] text-foreground">
          {state === "locked" ? "Enter the phrase the sender gave you" : "Someone sent you money"}
        </h3>
      )}
      <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-surface py-1.5 pl-1.5 pr-3.5 text-[14px] text-soft">
        {/* eslint-disable-next-line @next/next/no-img-element -- small local logo */}
        <img {...logoImg(network.logo, 22)} alt="" width={22} height={22} className="h-[22px] w-[22px] rounded-full object-cover" />
        On {network.label}
      </p>
      {note && (
        <p className="mt-4 break-words rounded-xl bg-surface px-4 py-3 text-[14px] leading-relaxed text-soft">
          <span className="text-mute">Their note: </span>
          {note}
        </p>
      )}
      {help && <p className="mt-5 text-[14.5px] leading-relaxed text-soft">{help}</p>}
    </div>
  );
}
