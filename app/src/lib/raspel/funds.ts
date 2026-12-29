import { FIELD_PRIME, hexToField, noteNullifierPoseidon, proofContext, readFundsSignals, readReceiptSignals } from "@gloamtrade/sdk";
import { isDemoProof } from "../demo/proof";
import { FUNDS_MAX_NOTES, type FundsProof, type ProveFundsArgs, type PaymentProof, type ProvePaymentArgs } from "../proofs/types";
import { Raspel, type Predicate } from "./browser";

async function digest(parts: (string | number)[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Only for the local prover result. The existing Gloam verifier still checks
 * the cryptographic proof, reader, expiry, root and unspent status.
 * Derive the question from its public signals using exact integer strings.
 * No note secret, note amount, reader, proof or wallet address reaches Raspel.
 */
export async function fundsPredicate(p: FundsProof): Promise<Predicate> {
  const signals = readFundsSignals(p.publicSignals);
  const used = signals.nullifiers.filter((n) => n !== 0n);
  const threshold = signals.threshold.toString();
  if (
    p.kind !== "funds" || p.v !== 1 ||
    p.publicSignals.some((s) => !/^(0|[1-9][0-9]*)$/.test(s) || BigInt(s) >= FIELD_PRIME) ||
    BigInt(p.root) !== signals.root || signals.threshold >= (1n << 128n) ||
    !/^0x[0-9a-f]{40}$/i.test(p.pool) || !/^0x[0-9a-f]{40}$/i.test(p.asset) ||
    proofContext(p) !== signals.context || BigInt(p.asset) !== signals.asset || signals.threshold <= 0n || p.threshold !== threshold ||
    used.length === 0 || new Set(used).size !== used.length || used.length !== p.nullifiers.length ||
    used.some((value, i) => value < 0n || BigInt(p.nullifiers[i]!) !== value)
  ) throw new Error("Inconsistent proof of funds");

  // A different verifier, root, context or expiry does not replenish the budget.
  // The SDK also binds the complete, order-independent set of spend markers.
  return question(p, used, isDemoProof(p.proof));
}

async function question(
  p: Pick<FundsProof, "pool" | "chainId" | "asset" | "threshold">,
  used: bigint[],
  demo: boolean,
): Promise<Predicate> {
  const domain = demo ? "gloam.funds.demo.v1" : "gloam.funds.v1";
  return {
    subjects: await Promise.all(used.map((n) => digest([domain, "marker", n.toString()]))),
    predicate: await digest([domain, "minimum", p.chainId, p.pool.toLowerCase(), BigInt(p.asset).toString(), p.threshold]),
  };
}

type Reviewed = Required<ProveFundsArgs>;

// Choose the complete snapshot independently of the minimum. Do not inspect
// note amounts or build a witness while constructing the history request.
export function plannedFunds(args: Reviewed, demo: boolean): Promise<Predicate> {
  return plannedMinimum(args, demo, false);
}

async function plannedMinimum(args: Reviewed, demo: boolean, receipt: boolean): Promise<Predicate> {
  const { chainId, pool, asset, threshold, notes } = args;
  if (!Number.isSafeInteger(chainId) || chainId < 1 ||
      !/^0x[0-9a-f]{40}$/i.test(pool) || !/^0x[0-9a-f]{40}$/i.test(asset) ||
      threshold <= 0n || threshold >= (1n << 128n) ||
      !notes.length || notes.length > FUNDS_MAX_NOTES ||
      notes.some(n => n.chainId !== chainId || n.pool.toLowerCase() !== pool.toLowerCase() ||
        n.asset.toLowerCase() !== asset.toLowerCase() || !n.bound || n.scheme === "keccak" ||
        (!receipt && n.status === "recovered") || n.unfunded || !/^0x[0-9a-f]{64}$/i.test(n.secret) ||
        !/^0x[0-9a-f]{64}$/i.test(n.commitment))) throw new Error("Invalid snapshot");
  const markers = await Promise.all(notes.map(n =>
    noteNullifierPoseidon(hexToField(n.secret), hexToField(n.commitment))));
  if (markers.includes(0n) || new Set(markers).size !== markers.length) throw new Error("Invalid markers");
  const planned = await question({ chainId, pool, asset, threshold: threshold.toString() }, markers, demo);
  // Bind the receipt to the same marker namespace as the aggregate. Different
  // statements must conflict even for equal minimums on a single note.
  return receipt ? { ...planned, predicate: await digest(["receipt-minimum", planned.predicate]) } : planned;
}

export type ReviewResult =
  | { kind: "blocked" | "short" }
  | { kind: "ready"; proof: FundsProof };

// A durable admission always comes first, even for a negative answer.
// On any later failure the reservation remains. Never auto-send a result.
export async function reviewFunds(
  args: Reviewed, demo: boolean,
  save: (request: Predicate) => Promise<boolean>,
  make: (args: Reviewed) => Promise<FundsProof>,
): Promise<ReviewResult> {
  const planned = await plannedFunds(args, demo);
  if (await save(planned) !== true) return { kind: "blocked" };
  const total = args.notes.reduce((sum, n) => sum + BigInt(n.amountWei), 0n);
  if (total < args.threshold) return { kind: "short" };
  const proof = await make(args);
  const actual = await fundsPredicate(proof);
  if (proof.verifier !== args.verifier || proof.expiresAt !== args.expiresAt ||
      planned.predicate !== actual.predicate ||
      planned.subjects.length !== actual.subjects.length ||
      planned.subjects.some((id, i) => id !== actual.subjects[i])) {
    throw new Error("Proof differs from reviewed question");
  }
  return { kind: "ready", proof };
}

export function saveQuestion(request: Predicate) {
  return new Raspel("/raspel/v1/worker.js").admitPredicate(request);
}

type MinimumReceipt = Required<ProvePaymentArgs> & { reveal: false };

export function plannedReceipt(args: MinimumReceipt, demo: boolean): Promise<Predicate> {
  const { chainId, pool, note, minAmount, verifier, expiresAt } = args;
  if (args.reveal !== false) throw new Error("Expected a minimum payment receipt");
  return plannedMinimum({
    chainId, pool, asset: note.asset, notes: [note], threshold: minAmount, verifier, expiresAt,
  }, demo, true);
}

export async function reviewReceipt(
  args: MinimumReceipt, demo: boolean,
  save: (request: Predicate) => Promise<boolean>,
  make: (args: MinimumReceipt) => Promise<PaymentProof>,
): Promise<{ kind: "blocked" | "short" } | { kind: "ready"; proof: PaymentProof }> {
  const planned = await plannedReceipt(args, demo);
  if (await save(planned) !== true) return { kind: "blocked" };
  if (BigInt(args.note.amountWei) < args.minAmount) return { kind: "short" };
  const p = await make(args);
  const fields = readReceiptSignals(p.publicSignals);
  if (p.kind !== "payment" || p.v !== 1 || p.amount !== null || p.minAmount !== args.minAmount.toString() ||
      p.pool.toLowerCase() !== args.pool.toLowerCase() || p.chainId !== args.chainId ||
      p.asset.toLowerCase() !== args.note.asset.toLowerCase() || BigInt(p.commitment) !== BigInt(args.note.commitment) ||
      p.verifier !== args.verifier || p.expiresAt !== args.expiresAt || isDemoProof(p.proof) !== demo ||
      p.publicSignals.some(s => !/^(0|[1-9][0-9]*)$/.test(s) || BigInt(s) >= FIELD_PRIME) ||
      fields.context !== proofContext(p) || fields.commitment !== BigInt(p.commitment) ||
      fields.asset !== BigInt(p.asset) || fields.minAmount !== args.minAmount ||
      fields.reveal !== 0n || fields.shownAmount !== 0n) {
    throw new Error("Receipt differs from reviewed question");
  }
  return { kind: "ready", proof: p };
}
