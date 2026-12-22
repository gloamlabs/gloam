/**
 * The words for a claim link's status (lib/claimStatus), shared by the /claim
 * page and the claim screen in the app. Apart from the reading of it, so the
 * /claim page shows its first words without loading any of the vault code.
 */
import type { ClaimState } from "./claimStatus";

/** The line above the amount. "unknown" makes no promise either way. */
export const CLAIM_STATE_TITLE: Record<ClaimState, string> = {
  checking: "Checking the link",
  ready: "Ready to claim",
  claimed: "Already claimed",
  empty: "Nothing in this link yet",
  locked: "Locked with a phrase",
  unknown: "A private payment for you",
};

/** Under the amount, only when there is nothing to claim: why, and what to do about it. */
export const CLAIM_STATE_HELP: Partial<Record<ClaimState, string>> = {
  claimed: "Someone claimed it, or the sender took it back. If it was you, it's in your Gloam balance.",
  empty: "A payment can take a minute to arrive. Check again, or ask the person who sent it.",
};

/** Whether the Claim button stands: everything except a link known to hold nothing. */
export function claimable(state: ClaimState): boolean {
  return state !== "claimed" && state !== "empty";
}
