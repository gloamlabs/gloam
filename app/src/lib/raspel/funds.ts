import { FIELD_PRIME, proofContext, readFundsSignals } from "@gloamtrade/sdk";
import { isDemoProof } from "../demo/proof";
import type { FundsProof } from "../proofs/types";
import { Raspel, type Predicate } from "./browser";
import { admitWitnessedPredicate } from "./witness";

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
  const domain = isDemoProof(p.proof) ? "gloam.funds.demo.v1" : "gloam.funds.v1";
  return {
    subjects: await Promise.all(used.map((n) => digest([domain, "marker", n.toString()]))),
    predicate: await digest([domain, "minimum", p.chainId, p.pool.toLowerCase(), signals.asset.toString(), threshold]),
  };
}

export async function admitFunds(p: FundsProof): Promise<boolean> {
  const request = await fundsPredicate(p);
  const local = new Raspel("/raspel/v1/worker.js");
  if (process.env.NEXT_PUBLIC_RASPEL_FUNDS === "witnessed") {
    return admitWitnessedPredicate(local, request, process.env.NEXT_PUBLIC_RASPEL_EXTENSION_ID ?? "");
  }
  return local.admitPredicate(request);
}
