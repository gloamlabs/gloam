import type { ProofKind } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import type { LocalNote } from "@/lib/shield";

/**
 * What a proof is (its kinds, fields and size limits) lives in the SDK with the
 * text form (packages/sdk/src/proofEnvelope.ts), so the app and tools built on
 * the SDK share one definition. Here: that, and what the app's provers take and
 * its checkers return.
 */
export { PAYROLL_MAX_PARTS, PAYROLL_MAX_PAYMENTS_TOTAL } from "@gloamtrade/sdk";
export type {
  AnyProof,
  BalanceProof,
  FundsProof,
  PaymentProof,
  PayrollPayment,
  PayrollProof,
  PayrollProofPart,
  ProofKind,
} from "@gloamtrade/sdk";

/** Up to four notes can back one proof of funds (the circuit's fixed width). */
export const FUNDS_MAX_NOTES = 4;

/** Payments per payroll proof part (the payroll_total circuit's fixed width). */
export const PAYROLL_MAX_PAYMENTS = 32;

export type ProveFundsArgs = {
  chainId: number;
  pool: Address;
  asset: Address;
  threshold: bigint;
  /** 1 to 4 unspent, circuit-compatible notes of `asset`, with secrets. */
  notes: LocalNote[];
  verifier: string;
  /** Defaults to 7 days from now. */
  expiresAt?: number;
};

export type ProvePaymentArgs = {
  chainId: number;
  pool: Address;
  /** The received payment note (secret known), circuit-compatible. */
  note: LocalNote;
  reveal: boolean;
  /** Used when reveal is false; defaults to the note's amount. */
  minAmount?: bigint;
  verifier: string;
  expiresAt?: number;
};

export type ProveBalanceArgs = {
  chainId: number;
  pool: Address;
  /** The balance to show, secret known, circuit-compatible. */
  note: LocalNote;
  verifier: string;
  expiresAt?: number;
};

/** A payroll payment the prover made, with what opening it needs. */
export type PayrollNote = {
  /** The payee note: its secret and amount (the payer created it). */
  secret: Hex;
  amount: bigint;
  commitment: Hex;
  /** The payer's note the payment spent: its secret and amount, and its spend marker. */
  spendSecret: Hex;
  spendAmount: bigint;
  nullifier: Hex;
  txHash: Hex | null;
};

export type ProvePayrollArgs = {
  chainId: number;
  pool: Address;
  asset: Address;
  /** Every paid payment of the run, in order. */
  payments: PayrollNote[];
  verifier: string;
  expiresAt?: number;
  /** Called as each part finishes, for runs that need more than one. */
  onPart?: (done: number, of: number) => void;
};

export type CheckState = "pass" | "fail" | "unknown";

export type VerifyResult = {
  ok: boolean;
  kind: ProofKind;
  /** Each check the verifier ran, in order, for display. */
  checks: { label: string; state: CheckState; detail?: string }[];
  /** For payment proofs: when the payment landed on chain, if found. */
  paidAt?: number;
  /** For payroll proofs: when the first and last payment landed, if all were found. */
  paidBetween?: [number, number];
  expired: boolean;
};
