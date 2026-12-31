/**
 * What became of a private payment that may have been sent: a payroll batch
 * (lib/solanaRings/payroll) or one payment (lib/solanaRings/send) whose answer
 * was lost, or whose tab closed.
 *
 * Its notes being spent doesn't say it landed. The same notes can have paid for
 * something else since (another tab, the phone, a cash out after the notes were
 * freed), and then this one never went and never can. So the transaction that
 * spent them is read, and it is this payment only when everything it made is in
 * the message that was signed here: each output has a hash of its own, and the
 * signed message carries them.
 *
 * Pure rules, with the chain passed in (lib/solanaRings/client). Checked by
 * scripts/selftest-solana-payroll.mts.
 */
import type { InflightResult } from "./payroll";

/** What is kept of a payment before it goes out. */
export type Handed = {
  signature?: string;
  /** Hex nullifiers of the notes it spends. */
  nullifiers: readonly string[];
  blockhash: string;
  /** The message that was signed, base64. Missing on one saved before it was kept. */
  message?: string;
};

/** A transaction as the index lists it: which notes it spent, and the hashes of what it made. */
export type SpendingTx = {
  signature: string;
  events: readonly { nullifiers: readonly Uint8Array[]; outputSlots: readonly { outputContext: { hash: Uint8Array } }[] }[];
};

export type SettleDeps = {
  /** Where its signature stands on Solana. "unseen": Solana doesn't know it. */
  status(signature: string): Promise<{ state: "unseen" } | { state: "failed" } | { state: "waiting" } | { state: "landed"; slot: bigint }>;
  /** Read this account's history, at least up to `slot` when given. */
  sync(slot?: bigint): Promise<void>;
  /** This account's notes: hex nullifier, and whether it is spent. */
  notes(): ReadonlyMap<string, boolean>;
  /** The transactions that spent any of its notes, and the slot the index has read to. */
  spending(): Promise<{ slot: bigint; txs: readonly SpendingTx[] }>;
  blockhashValid(): Promise<boolean>;
  /** The current slot. */
  slot(): Promise<bigint>;
  /** Free its notes: it can never land. */
  release(): Promise<void>;
};

export const BATCH_FAILED = "That batch failed on Solana, so nobody in it was paid. Resume to try again.";

/** `needle` somewhere in `hay`, byte for byte. */
export function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  if (!needle.length) return false;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

export const bytesToBase64 = (b: Uint8Array): string => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));

function base64ToBytes(v: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Who spent its notes: `ours`, `other` (a note is spent once, so this payment
 * can never land), `unclear` when something did and it can't be told apart, or
 * null when nothing in the list did.
 */
export function whoSpent(txs: readonly SpendingTx[], f: Handed): { who: "ours"; signature: string } | { who: "other" } | { who: "unclear" } | null {
  const mine = new Set(f.nullifiers);
  const message = f.message ? base64ToBytes(f.message) : null;
  let seen: "other" | "unclear" | null = null;
  for (const t of txs) {
    for (const e of t.events) {
      if (!e.nullifiers.some((n) => mine.has(hex(n)))) continue;
      if (f.signature && t.signature === f.signature) return { who: "ours", signature: t.signature };
      const made = e.outputSlots.map((s) => s.outputContext.hash);
      if (message && made.length) {
        if (made.every((h) => containsBytes(message, h))) return { who: "ours", signature: t.signature };
        seen = "other";
      } else if (f.signature) {
        // Known by its signature alone: this one has another.
        seen = "other";
      } else seen ??= "unclear";
    }
  }
  return seen ? { who: seen } : null;
}

/**
 * Where a payment left in flight stands. By its signature when Solana knows it;
 * else by what spent its notes. It counts as dropped only once it can never
 * land: another payment spent one of its notes, or its blockhash has expired
 * and, read up to then, they are all still unspent.
 */
export async function settleInflight(f: Handed, deps: SettleDeps): Promise<InflightResult> {
  if (f.signature) {
    const st = await deps.status(f.signature);
    if (st.state === "failed") {
      await deps.release();
      return { state: "failed", message: BATCH_FAILED };
    }
    if (st.state === "waiting") return { state: "pending" };
    if (st.state === "landed") {
      await deps.sync(st.slot);
      return { state: "landed", signature: f.signature };
    }
  }
  await deps.sync();
  let expiredAt: bigint | null = null;
  if (!(await deps.blockhashValid())) {
    // Expired: from here it can never land. Read up to now before looking.
    expiredAt = await deps.slot();
    await deps.sync(expiredAt);
  }
  const notes = deps.notes();
  if (f.nullifiers.every((n) => notes.get(n) === false)) {
    if (expiredAt === null) return { state: "pending" };
    await deps.release();
    return { state: "dropped" };
  }
  // Spent, or not in this account's history any more: what spent them says which.
  const { slot, txs } = await deps.spending();
  const by = whoSpent(txs, f);
  if (by?.who === "ours") return { state: "landed", signature: by.signature };
  if (by?.who === "other") {
    await deps.release();
    return { state: "dropped" };
  }
  // The index may not have caught up yet; once it has read past the end, it can't say.
  if (expiredAt === null || slot < expiredAt) return { state: "pending" };
  return { state: "unknown" };
}
