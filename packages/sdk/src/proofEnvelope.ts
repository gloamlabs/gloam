/**
 * The shareable text of a Gloam proof: what gloam.trade/verify, the partner API
 * (GloamApiClient.verifyProof) and the hosted MCP read. The app imports this
 * file, so a token made with the SDK is the token the app makes.
 *
 *   gloamfunds1:  proof of funds     "I hold at least X"
 *   gloampay1:    proof of payment   "a private payment of X (or at least X) was made"
 *   gloamroll1:   payroll total      "N payments adding up to exactly X"
 *   gloambal1:    exact balance      "one note of exactly X, whose key I hold"
 *
 * The text is the prefix and the base64 of the proof's JSON (`v: 1`), in the
 * order its fields were written. Nothing here proves or checks a proof: the
 * witnesses are in ./proofs.ts, and decodeProof only says the text has the
 * right shape.
 */

import type { Address, Hex } from "viem";
import { PAYROLL_PROOF_SLOTS } from "./proofs.js";

/**
 * What a holder can show someone without opening their wallet.
 *
 * - "funds": I hold at least `threshold` of `asset` across up to four of my
 *   unspent notes. The balance itself stays hidden.
 * - "payment": a private payment of `asset` (the amount shown, or only that it
 *   was at least `minAmount`) was made through the vault, into a note whose key
 *   I hold. The payer picks that key, so the payer can make the same proof, and
 *   a payment to yourself looks the same: it does not show who paid whom.
 * - "payroll": a run of `count` private payments adding up to exactly `total`
 *   of `asset`, each funded from a note I spent. No single payment's amount is
 *   shown, nor who received them (payments, not people).
 * - "balance": one private balance (note) of exactly `amount` of `asset` is in
 *   the vault, and I hold its key. Same receipt circuit as "payment" with the
 *   amount shown, sealed for a different kind. It does not show the note is
 *   still unspent (a proof of funds does). Replaces the older gloamdisc1
 *   disclosure, which anyone could copy from a public deposit.
 *
 * Every proof is made for one named verifier: the label is bound into the proof
 * (proofContext), so forwarding it to someone else shows who it was really for.
 */
export type ProofKind = "funds" | "payment" | "payroll" | "balance";

/** A payroll proof carries every payment; past this it stops being a thing to paste. */
export const PAYROLL_MAX_PAYMENTS_TOTAL = 256;

/** Parts of a payroll proof at most: 256 payments in parts of up to 32. */
export const PAYROLL_MAX_PARTS = PAYROLL_MAX_PAYMENTS_TOTAL / PAYROLL_PROOF_SLOTS;

type ProofBase = {
  v: 1;
  chainId: number;
  pool: Address;
  /** Who the proof is for, in plain words ("Acme Bank", "my landlord"). */
  verifier: string;
  /** Unix seconds; the verify page flags proofs older than this. */
  expiresAt: number;
  /** Raw snarkjs Groth16 proof and its public signals (decimal strings). */
  proof: unknown;
  publicSignals: string[];
};

export type FundsProof = ProofBase & {
  kind: "funds";
  asset: Address;
  /** Smallest-unit amount the holder proves they hold at least. */
  threshold: string;
  /** The tree root the notes were proven against. */
  root: Hex;
  /** One per backing note, so the verifier can confirm none are spent. */
  nullifiers: Hex[];
};

export type PaymentProof = ProofBase & {
  kind: "payment";
  asset: Address;
  /** The payment note's commitment, the on-chain anchor of the receipt. */
  commitment: Hex;
  /** Shown amount (smallest unit) when the holder chose to reveal it, else null. */
  amount: string | null;
  /** When the amount is hidden: the payment was at least this much. */
  minAmount: string;
  /** Transaction that created the payment note, when the holder knows it. */
  txHash: Hex | null;
};

export type BalanceProof = ProofBase & {
  kind: "balance";
  asset: Address;
  /** The note's commitment, its anchor in the vault. */
  commitment: Hex;
  /** The exact amount (smallest unit). */
  amount: string;
};

/** One payroll payment as the verifier sees it. Its amount never leaves the prover. */
export type PayrollPayment = {
  /** The payee's note, created by the payment (Transferred newCommitments[0]). */
  commitment: Hex;
  /** The spend marker of the payer's note that funded it (Transferred nullifier). */
  nullifier: Hex;
  /** The transaction that made the payment, when known. */
  txHash: Hex | null;
};

/** One Groth16 proof over up to PAYROLL_PROOF_SLOTS payments. */
export type PayrollProofPart = {
  proof: unknown;
  /** [asset, total, count, paymentsHash, context] */
  publicSignals: string[];
};

export type PayrollProof = Omit<ProofBase, "proof" | "publicSignals"> & {
  kind: "payroll";
  asset: Address;
  /** Smallest-unit sum of every payment, across all parts. */
  total: string;
  /** Number of payments, across all parts. */
  count: number;
  /** Every payment in order; each part covers the next `count` of them (its signal). */
  payments: PayrollPayment[];
  /** Most runs fit one part; larger ones are split evenly (payrollParts). */
  parts: PayrollProofPart[];
};

export type AnyProof = FundsProof | PaymentProof | PayrollProof | BalanceProof;

export const FUNDS_PROOF_PREFIX = "gloamfunds1:";
export const PAYMENT_PROOF_PREFIX = "gloampay1:";
export const PAYROLL_PROOF_PREFIX = "gloamroll1:";
export const BALANCE_PROOF_PREFIX = "gloambal1:";

const PREFIXES: Record<ProofKind, string> = {
  funds: FUNDS_PROOF_PREFIX,
  payment: PAYMENT_PROOF_PREFIX,
  payroll: PAYROLL_PROOF_PREFIX,
  balance: BALANCE_PROOF_PREFIX,
};

function prefixOf(text: string): ProofKind | null {
  for (const kind of Object.keys(PREFIXES) as ProofKind[]) {
    if (text.startsWith(PREFIXES[kind])) return kind;
  }
  return null;
}

// base64 of the UTF-8 bytes, so any verifier label survives (plain btoa throws
// past Latin-1). Identical to btoa(json) for ASCII. Not ./b64.ts: its fromB64
// throws on bytes that are not UTF-8, and tokens already shared must keep
// decoding exactly as they did.
function toBase64(text: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** The proof as text to share. Fields are written in the order the object has them. */
export function encodeProof(p: AnyProof): string {
  return PREFIXES[p.kind] + toBase64(JSON.stringify(p));
}

/** True when the text looks like one of these proofs (not the older gloamdisc1 disclosure). */
export function isGloamProof(text: string): boolean {
  return prefixOf(text.trim()) !== null;
}

const isStr = (v: unknown): v is string => typeof v === "string";

/** A snark proof and its signals, as carried in a proof or a payroll part. */
function snarkShaped(proof: unknown, publicSignals: unknown): boolean {
  return (
    typeof proof === "object" &&
    proof !== null &&
    Array.isArray(publicSignals) &&
    publicSignals.every(isStr)
  );
}

/** Shape check only; whether the contents hold is the verifier's work. */
function wellFormed(p: AnyProof): boolean {
  const base =
    Number.isSafeInteger(p.chainId) &&
    isStr(p.pool) &&
    isStr(p.verifier) &&
    Number.isSafeInteger(p.expiresAt) &&
    isStr(p.asset);
  if (!base) return false;
  if (p.kind === "payroll") {
    return (
      isStr(p.total) &&
      Number.isSafeInteger(p.count) &&
      Array.isArray(p.payments) &&
      p.payments.length <= PAYROLL_MAX_PAYMENTS_TOTAL &&
      p.payments.every(
        (x) => x && isStr(x.commitment) && isStr(x.nullifier) && (x.txHash === null || isStr(x.txHash))
      ) &&
      Array.isArray(p.parts) &&
      p.parts.length > 0 &&
      p.parts.length <= PAYROLL_MAX_PARTS &&
      p.parts.every((x) => x && snarkShaped(x.proof, x.publicSignals))
    );
  }
  if (!snarkShaped(p.proof, p.publicSignals)) return false;
  if (p.kind === "funds") {
    return isStr(p.threshold) && isStr(p.root) && Array.isArray(p.nullifiers) && p.nullifiers.every(isStr);
  }
  if (p.kind === "balance") return isStr(p.commitment) && isStr(p.amount);
  return (
    isStr(p.commitment) &&
    isStr(p.minAmount) &&
    (p.amount === null || isStr(p.amount)) &&
    (p.txHash === null || isStr(p.txHash))
  );
}

/**
 * Read a proof's text back. Throws when it is not one of these proofs or is
 * damaged. A proof that decodes is not a proof that holds: every field is text
 * the sender chose until it is checked (gloam.trade/verify, or
 * GloamApiClient.verifyProof).
 */
export function decodeProof(text: string): AnyProof {
  const t = text.trim();
  const kind = prefixOf(t);
  if (kind == null) throw new Error("Not a Gloam proof.");
  let p: AnyProof;
  try {
    p = JSON.parse(fromBase64(t.slice(PREFIXES[kind].length))) as AnyProof;
  } catch {
    throw new Error("This proof is damaged. Ask for it again.");
  }
  if (!p || p.v !== 1 || !Object.keys(PREFIXES).includes(String(p.kind))) {
    throw new Error("Not a Gloam proof.");
  }
  if (p.kind !== kind || !wellFormed(p)) {
    throw new Error("This proof is damaged. Ask for it again.");
  }
  return p;
}
