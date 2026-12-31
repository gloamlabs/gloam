/**
 * What became of a payroll proof handed (or about to be handed) to the relay,
 * when nothing answered for it: closed tab, lost answer, no receipt yet.
 *
 * Paying again is right only when it never landed and never can, and "paid" is
 * right only when these people were paid. So:
 *  - Its own transaction's receipt settles it when there is one.
 *  - Notes are read at a block by its number. An index that hasn't got there
 *    says so, where its "latest" would quietly be an older block and notes
 *    already spent would look unspent.
 *  - A change note's name comes from its place, not from what is in it: another
 *    payment from the same balance (another tab, another device) leaves change
 *    of the same name. So its change being there is no proof that it landed.
 *    With another amount in it, that place is taken, and this one never can.
 *  - Its notes spent: the account's own history says whether these people were
 *    paid, by whichever transaction.
 *
 * Pure but for the history reader passed in. Held by
 * scripts/selftest-starknet-payroll.mts.
 */
import type { HistoryTx } from "./activity";
import type { StarknetHistoryReader } from "./activityHistory";
import type { Inflight, InflightResult } from "./payroll";

/** Blocks behind the head the notes are read at, so the index has got there. */
export const READ_BEHIND = 2;
/** Blocks past the last one it could land in before it is said that it never did. */
export const WINDOW_MARGIN = 5;
/** History pages read for one look. */
export const PAID_PAGES = 5;

/** Who got what, by account: the same account on two lines is one total, as the history gives it. */
function totals(pays: Iterable<readonly [string | bigint, string | bigint]>): Map<bigint, bigint> {
  const out = new Map<bigint, bigint>();
  for (const [to, amount] of pays) out.set(BigInt(to), (out.get(BigInt(to)) ?? 0n) + BigInt(amount));
  return out;
}

/** Whether one transaction of the account's history pays exactly these people these amounts of `token`, and nobody else anything. */
export function paysThese(t: HistoryTx, token: string, pays: readonly (readonly [string, string])[]): boolean {
  const sent = t.actions.filter((a) => a.type === "transferSent");
  if (!pays.length || !sent.length || sent.some((a) => a.token !== BigInt(token))) return false;
  const got = totals(sent.map((a) => [a.toAddress, a.amount] as const));
  const want = totals(pays);
  return got.size === want.size && [...want].every(([to, amount]) => got.get(to) === amount);
}

/** `null`: the history was read back past `after` and nothing in it paid them. `unread`: it goes on further than one look reads. */
export type Paid = { txHash: string } | null | "unread";

/** The transaction after block `after` that paid these people, from the account's own history (newest first). */
export async function findPaid(h: StarknetHistoryReader, q: { token: string; pays: readonly (readonly [string, string])[]; after: number }): Promise<Paid> {
  for (let page = 1; ; page++) {
    const t = h.txs.find((x) => x.blockNumber > q.after && paysThese(x, q.token, q.pays));
    if (t) return { txHash: `0x${t.transactionHash.toString(16)}` };
    if (h.done || h.txs.some((x) => x.blockNumber <= q.after)) return null;
    if (page >= PAID_PAGES) return "unread";
    await h.more();
  }
}

/** Whether its money was spent, by it or by something else. A proof that never said what it spends can't be cleared by its notes. */
export function wasSpent(f: Pick<Inflight, "spends">, unspent: ReadonlyMap<string, string>): boolean {
  return f.spends.length === 0 || f.spends.some((id) => !unspent.has(id));
}

/**
 * Where a proof in flight stands, from what Starknet says now. Pure, so the
 * self-test holds every case. `unknown` is never sent again.
 */
export function settleInflight(
  f: Pick<Inflight, "txHash" | "spends" | "change" | "changeAmounts" | "provedAt">,
  now: {
    /** Its transaction's receipt: null when the node doesn't know it (yet), or its hash was never heard. */
    receipt: { status: "succeeded" | "reverted"; reason?: string } | null;
    /** This account's unspent notes of the token at block `at`: name to amount. */
    unspent: ReadonlyMap<string, string>;
    at: number;
    /** The pool's proof_validity_blocks. */
    validity: number;
    /** What the history says, asked only once its notes are spent. `none`: this network has no history to ask (devnet, Sepolia). */
    paid: Paid | "none";
  }
): InflightResult {
  if (now.receipt?.status === "succeeded") return { state: "landed", ...(f.txHash ? { txHash: f.txHash } : {}) };
  if (now.receipt?.status === "reverted") return { state: "failed", message: `Starknet reverted it${now.receipt.reason ? `: ${now.receipt.reason.slice(0, 120)}` : "."}` };
  const closed = now.at > f.provedAt + now.validity + WINDOW_MARGIN;
  // Nothing spent: it can still land until the pool's window closes.
  if (!wasSpent(f, now.unspent)) return { state: closed ? "dropped" : "pending" };
  // Spent, and these people were paid.
  if (typeof now.paid === "object" && now.paid) return { state: "landed", txHash: now.paid.txHash };
  if (now.paid === "unread") return { state: "pending" };
  // Spent by another payment, which took the place this one's change goes in.
  const holds = (id: string, i: number) => {
    const there = now.unspent.get(id);
    const ours = f.changeAmounts?.[i];
    return there === undefined ? "gone" : ours === undefined || there === ours ? "same" : "other";
  };
  const change = f.change.map(holds);
  if (change.includes("other")) return { state: "dropped" };
  if (now.paid === "none") {
    // A test network: its change is the best there is to go by.
    if (change.includes("same")) return { state: "landed" };
    return { state: f.txHash && !closed ? "pending" : "unknown" };
  }
  // Too soon to say: a block may be on its way to the history. After the window, nobody can.
  return { state: closed ? "unknown" : "pending" };
}
