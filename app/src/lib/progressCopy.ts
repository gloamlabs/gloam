/**
 * The lines a flow shows while it runs: which step it is on, when it has more
 * than one, and how long a proof takes on this vault. A post-quantum proof is
 * made in about a second once the prover's files are on hand; a Groth16 proof
 * (a note in a network's old vault) takes 10 to 30 seconds.
 */
import type { ProofSystem } from "@gloamtrade/sdk";

/** `text` as step `at` of `of` ("Step 1 of 2: setting the amount aside…"), or as it is for a one-step flow. */
export function withStep(text: string, at: number, of: number): string {
  if (of <= 1) return text;
  return `Step ${at} of ${of}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** An onStatus that shows every line as step `at` of `of`. */
export function stepStatus(onStatus: (s: string) => void, at: number, of: number): (s: string) => void {
  return (s) => onStatus(withStep(s, at, of));
}

/** The line shown while a proof is made: `text`, with how long it takes where that is long. */
export function provingLine(text: string, system: ProofSystem | undefined): string {
  return system === "pq" ? `${text}…` : `${text}, this takes 10 to 30 seconds…`;
}

/**
 * What a flow is doing, from its progress line: making its proof and the like,
 * waiting on the wallet, sending, or waiting for what was sent to land. The
 * lines stay as they are for the record; the button shows a short word
 * (shortStatus) and the bar the step (flowShare).
 */
export type FlowPhase = "prepare" | "wallet" | "send" | "landing";

/** "Step 2 of 2: …": the step and the count; a line with no count is step 1 of 1. */
export function stepOf(text: string | null | undefined): { at: number; of: number } {
  const m = /^Step (\d+) of (\d+)/.exec(text ?? "");
  if (!m) return { at: 1, of: 1 };
  const of = Math.max(1, Number(m[2]));
  return { at: Math.min(of, Math.max(1, Number(m[1]))), of };
}

/** The line without its "Step 2 of 2: " lead. */
function bare(text: string): string {
  return text.replace(/^Step \d+ of \d+:\s*/, "");
}

export function phaseOf(text: string | null | undefined): FlowPhase {
  const t = bare(text ?? "").toLowerCase();
  if (/in your wallet/.test(t)) return "wallet";
  if (/(waiting for .* to (land|be set aside)|is landing)/.test(t)) return "landing";
  if (/(sending|through the gloam relay|swapping|scheduling|launching|buying|claiming|letting them know|posting)/.test(t)) return "send";
  return "prepare";
}

/**
 * The last step was accepted (by the relay, or by the network from the wallet)
 * and is waiting to land: the moment a flow can say "Sent". Never before.
 */
export function sentLine(text: string | null | undefined): boolean {
  const { at, of } = stepOf(text);
  return at === of && phaseOf(text) === "landing" && !/^step \d+ of \d+ is landing/i.test(text ?? "");
}

/**
 * The button's word for a progress line (founder review, 22 Dec 2026: the
 * sentences read as slow): Preparing, Sending or Scheduling, and what the wallet
 * asks for, the one thing the person has to do.
 */
export function shortStatus(text: string | null | undefined): string {
  const t = bare(text ?? "");
  const lower = t.toLowerCase();
  const phase = phaseOf(t);
  if (phase === "wallet") return /^(approve|clear)/.test(lower) ? "Approve in your wallet" : "Confirm in your wallet";
  if (phase === "send" || phase === "landing") return /scheduling/.test(lower) ? "Scheduling" : "Sending";
  return t ? "Preparing" : "Working";
}

/**
 * How far along a flow is, 0 to 1, for a determinate bar: within each step,
 * preparing, then the wallet or the send, then landing; then sent (the caller
 * knows the last step was accepted, waiting to be confirmed), then done. Only
 * ever what has happened: no clock moves it. A partner's fee is paid before a
 * cash out's own steps, so it counts as getting ready.
 */
export function flowShare(p: { status?: string | null; sent?: boolean; done?: boolean }): number {
  if (p.done) return 1;
  const { at, of } = stepOf(p.status);
  if (p.sent) return (of - 1 + 0.85) / of;
  const phase = /partner fee/i.test(p.status ?? "") ? "prepare" : phaseOf(p.status);
  const within = { prepare: 0.2, wallet: 0.45, send: 0.6, landing: 0.8 }[phase];
  return (at - 1 + within) / of;
}
