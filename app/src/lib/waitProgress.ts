/**
 * How a wait reads on Solana and Starknet screens (components/app/SolanaParts
 * SolanaSteps and the action buttons): a word or two for where it is, never a
 * sentence, and how far along it is, from real steps and blocks. Pure, so
 * scripts/selftest-solana-public-send.mts checks it.
 */

/** The part of a wait these read: its steps, the one under way, its words, and whether it was sent. */
export type WaitShape = { steps: string[]; at: number; detail?: string; sent?: boolean };

/**
 * The short word for where a wait is, for the button and the line under it:
 * never a sentence. "Sent" only once Solana (or Gloam's relay) has taken it
 * (WaitShape.sent); an ask in the wallet keeps its wallet's name.
 */
export function shortStep(task: WaitShape): string {
  const step = task.steps[task.at] ?? "";
  // Taking a payment in is never "Sent", though the relay sends it.
  const taking = /^(Accepting|Claiming|Taking it back)/.exec(step);
  if (taking) return taking[1]!;
  if (task.sent) return "Sent";
  // Handed to Stellar by the person's own wallet: past getting ready.
  if (/^Waiting for Stellar/.test(step)) return "Confirming";
  const detail = task.detail ?? "";
  if (/^It didn't reach/.test(detail)) return "Confirm again";
  if (/^(Confirm|Sign)\b/.test(step)) return step.length <= 32 ? step : "Confirm in your wallet";
  if (/^(Confirm|Sign)\b/.test(detail)) return detail.length <= 32 ? detail : "Confirm in your wallet";
  if (/^Checking/.test(detail)) return "Checking";
  // The first leg of a move that isn't over when it lands: the person's wallet still has to add it.
  const away = /^(On its way|Arriving)\b/.exec(step);
  if (away) return away[1]!;
  if (/^Sending/.test(step) || /^Sending|dropped/i.test(detail)) return "Sending";
  return "Preparing";
}

/** Blocks still to wait, from a wait's words ("3 more blocks", "One more block"), or null. */
export function blocksLeft(detail: string | undefined): number | null {
  if (!detail) return null;
  if (/^One more block$/.test(detail)) return 1;
  const m = /^(\d+) more blocks$/.exec(detail);
  return m ? Number(m[1]) : null;
}

/**
 * How far a wait is, 0 to 1, from what is known: the steps done, the blocks
 * counted down within the step under way (`first`: the most it counted), and
 * Sent, after which most of the way is done. Never full: the done screen is.
 */
export function waitProgress(task: Pick<WaitShape, "steps" | "at" | "sent">, blocks?: { left: number; first: number } | null): number {
  const n = Math.max(1, task.steps.length);
  const within = blocks && blocks.first > 0 ? Math.min(0.9, Math.max(0.05, 1 - blocks.left / (blocks.first + 1))) : 0.4;
  let p = (Math.min(task.at, n - 1) + within) / n;
  if (task.sent) p = Math.max(p, 0.7);
  return Math.min(0.96, Math.max(0.06, p));
}
