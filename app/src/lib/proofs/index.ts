/**
 * Gloam proofs: proof of funds ("I hold at least X"), proof of payment ("a
 * private payment of at least X was made, into a note I hold the key to"), and
 * the payroll total ("a run of N payments adding up to X, funded by me"), and
 * an exact balance ("one note of exactly X, whose key I hold").
 *
 *   proveFunds / provePayment / provePayrollTotal / proveBalance
 *                                                   browser provers (./prove), dev Groth16 keys
 *   verifyProof                                     snark + context + on-chain checks (./verify)
 *   encodeProof / decodeProof                       the shareable text form (prefix + base64 JSON),
 *                                                   from the SDK (packages/sdk/src/proofEnvelope.ts)
 *
 * Circuits: contracts/circuits/solvency (funds), contracts/circuits/receipt
 * (payment, and balance with the amount shown) and contracts/circuits/payroll_total
 * (payroll). Witnesses:
 * buildFundsWitness / buildReceiptWitness / buildPayrollWitness in @gloamtrade/sdk.
 * Demo mode (lib/demoFlag) returns pretend proofs that only a demo tab accepts.
 */
export * from "./types";
export { decodeProof, encodeProof, isGloamProof } from "@gloamtrade/sdk";
export { proveBalance, proveFunds, provePayment, provePayrollTotal, cleanVerifierLabel } from "./prove";
export { verifyProof } from "./verify";
