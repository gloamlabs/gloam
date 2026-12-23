// Copied from app/src/lib/stellarPrivate/ops.ts by scripts/vendor-stellar.mjs. Edit it there.
// One private move as the vault takes it: a payment from one note, a payment from two, a payroll
// or a cash out. The proof fixes everything in it (which notes, how much, the encrypted message and, for a
// cash out, who is paid), so whoever sends it can't change it. That is what lets Gloam's relay
// send it (relayServer.ts) instead of the person's own Stellar account.
//
// Shared by the app, which builds one, and the relay, which reads one off the wire.
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { base64 } from "@scure/base";
import { addressInput, FIELD_ORDER, MAX_AMOUNT, toWord } from "./field.js";
import type { Circuit } from "./pins.js";
import { MAX_LINES } from "./payrollMessage.js";
import { memoInput } from "./prover.js";
import type { StellarNet } from "./stellarNet.js";

type Spend = { proof: Uint8Array; root: bigint };
export type VaultOp =
  | (Spend & { kind: "transfer"; nullifiers: [bigint]; payment: bigint; change: bigint; memo: Uint8Array })
  | (Spend & { kind: "transfer2"; nullifiers: [bigint, bigint]; payment: bigint; change: bigint; memo: Uint8Array })
  /** One note into up to 25 payments and the change: everyone is paid or nobody is. */
  | (Spend & { kind: "payroll"; nullifiers: [bigint]; payments: bigint[]; change: bigint; memo: Uint8Array })
  | (Spend & { kind: "unshield"; nullifiers: [bigint]; asset: string; to: string; amount: bigint });

/** Vault limits (gloam-vault MAX_PROOF, MAX_MEMO, MAX_PAYROLL_MEMO) and the sizes a transaction can carry. */
export const MAX_PROOF = 300_000;
/** The message of a private payment, as keys.ts seals it: how it starts, and its length whatever it says. */
export const PAYMENT_MEMO = { start: "gloam2t.", length: 2268 } as const;
export const MAX_MEMO = 8_192;
export const MAX_PAYROLL_MEMO = 32_768;
const TAIL = 120_000;
const PART = 64_000;

const addr = (a: string) => Address.fromString(a).toScVal();
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);
const word = (n: bigint) => bytes(toWord(n));

export type VaultMethod = "stage" | "transfer" | "prepare2" | "settle2" | "prepare_many" | "settle_many" | "unshield";
export type VaultCall = { method: VaultMethod; args: xdr.ScVal[]; /** Moves money. The calls before it only bring the proof. */ final: boolean };

/** The notes `op` adds to the vault, in order. */
export const outputs = (op: VaultOp): bigint[] =>
  op.kind === "unshield" ? [] : [...(op.kind === "payroll" ? op.payments : [op.payment]), op.change];

/** Which of a network's fee limits a vault call falls under. Rent on the new notes and their messages is most of a payment's fee. */
export function feeKind(method: "shield" | VaultMethod): keyof StellarNet["maxFee"] {
  if (method === "settle_many") return "payroll";
  if (method === "transfer" || method === "settle2") return "settle";
  return method === "shield" || method === "unshield" ? "move" : "stage";
}

/** The vault calls that make `op`, in order, all sent by `sender` (the vault keeps proof parts per sender). */
export function vaultCalls(op: VaultOp, sender: string): VaultCall[] {
  const who = addr(sender);
  const hash = bytes(keccak_256(op.proof));
  const end = Math.max(0, op.proof.length - TAIL);
  const calls: VaultCall[] = [];
  for (let i = 0; i < end; i += PART)
    calls.push({ method: "stage", final: false, args: [who, hash, xdr.ScVal.scvU32(calls.length), bytes(op.proof.slice(i, Math.min(i + PART, end)))] });
  const proof = [who, hash, xdr.ScVal.scvU32(calls.length), bytes(op.proof.slice(end))];
  if (op.kind === "unshield") {
    calls.push({ method: "unshield", final: true, args: [...proof, word(op.root), word(op.nullifiers[0]), addr(op.asset), addr(op.to), nativeToScVal(op.amount, { type: "i128" })] });
    return calls;
  }
  if (op.kind === "payroll") {
    // As with two notes: checking the proof pays nobody, and settling pays everyone at once.
    const statement = [word(op.root), word(op.nullifiers[0]), xdr.ScVal.scvVec(op.payments.map(word)), word(op.change)];
    calls.push({ method: "prepare_many", final: false, args: [...proof, ...statement, bytes(keccak_256(op.memo))] });
    calls.push({ method: "settle_many", final: true, args: [who, ...statement, bytes(op.memo)] });
    return calls;
  }
  const statement = [word(op.root), ...op.nullifiers.map(word), word(op.payment), word(op.change), bytes(op.memo)];
  if (op.kind === "transfer") calls.push({ method: "transfer", final: true, args: [...proof, ...statement] });
  else {
    // No note is spent by staging or preparing. Only settling moves money.
    calls.push({ method: "prepare2", final: false, args: [...proof, ...statement] });
    calls.push({ method: "settle2", final: true, args: [who, ...statement] });
  }
  return calls;
}

/** The circuit `op`'s proof is for, and the public inputs it must be a proof of. */
export function opStatement(op: VaultOp): { circuit: Circuit; publicInputs: bigint[] } {
  if (op.kind === "payroll") {
    const slots = Array.from({ length: MAX_LINES }, (_, i) => op.payments[i] ?? 0n);
    return { circuit: "payroll", publicInputs: [op.root, op.nullifiers[0], ...slots, op.change, memoInput(op.memo)] };
  }
  return op.kind === "unshield"
    ? { circuit: "unshield", publicInputs: [op.root, op.nullifiers[0], addressInput(op.asset), op.amount, addressInput(op.to)] }
    : { circuit: op.kind, publicInputs: [op.root, ...op.nullifiers, op.payment, op.change, memoInput(op.memo)] };
}

// ------------------------------------------------------------------ on the wire

/** An op as JSON: numbers in decimal, bytes in base64. */
export function encodeOp(op: VaultOp): Record<string, unknown> {
  const base = { kind: op.kind, proof: base64.encode(op.proof), root: String(op.root), nullifiers: op.nullifiers.map(String) };
  if (op.kind === "payroll") return { ...base, payments: op.payments.map(String), change: String(op.change), memo: base64.encode(op.memo) };
  return op.kind === "unshield"
    ? { ...base, asset: op.asset, to: op.to, amount: String(op.amount) }
    : { ...base, payment: String(op.payment), change: String(op.change), memo: base64.encode(op.memo) };
}

function field(x: unknown): bigint | null {
  if (typeof x !== "string" || !/^(0|[1-9][0-9]{0,77})$/.test(x)) return null;
  const n = BigInt(x);
  return n > 0n && n < FIELD_ORDER ? n : null;
}
function blob(x: unknown, max: number): Uint8Array | null {
  if (typeof x !== "string" || !x || x.length > Math.ceil(max / 3) * 4) return null;
  try {
    const b = base64.decode(x);
    return b.length && b.length <= max ? b : null;
  } catch { return null; }
}

/** Read an op off the wire, or null when anything about it is malformed. Shapes only: relayPolicy.ts decides what is sent. */
export function parseOp(value: unknown): VaultOp | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const proof = blob(o.proof, MAX_PROOF);
  const root = field(o.root);
  if (!proof || root === null || !Array.isArray(o.nullifiers)) return null;
  const nullifiers = o.nullifiers.map(field);
  if (nullifiers.length !== (o.kind === "transfer2" ? 2 : 1) || nullifiers.some(n => n === null) || new Set(nullifiers).size !== nullifiers.length) return null;
  if (o.kind === "unshield") {
    const { asset, to, amount } = o;
    if (typeof asset !== "string" || typeof to !== "string" || typeof amount !== "string" || !/^[1-9][0-9]{0,38}$/.test(amount)) return null;
    if (BigInt(amount) > MAX_AMOUNT) return null;
    try { Address.fromString(asset); Address.fromString(to); } catch { return null; }
    return { kind: "unshield", proof, root, nullifiers: [nullifiers[0]!], asset, to, amount: BigInt(amount) };
  }
  if (o.kind === "payroll") {
    if (!Array.isArray(o.payments) || !o.payments.length || o.payments.length > MAX_LINES) return null;
    const payments = o.payments.map(field), change = field(o.change), memo = blob(o.memo, MAX_PAYROLL_MEMO);
    if (change === null || !memo || payments.some(p => p === null) || new Set([...payments, change]).size !== payments.length + 1) return null;
    return { kind: "payroll", proof, root, nullifiers: [nullifiers[0]!], payments: payments as bigint[], change, memo };
  }
  if (o.kind !== "transfer" && o.kind !== "transfer2") return null;
  const payment = field(o.payment), change = field(o.change), memo = blob(o.memo, MAX_MEMO);
  if (payment === null || change === null || payment === change || !memo) return null;
  const rest = { proof, root, payment, change, memo };
  return o.kind === "transfer"
    ? { kind: "transfer", ...rest, nullifiers: [nullifiers[0]!] }
    : { kind: "transfer2", ...rest, nullifiers: [nullifiers[0]!, nullifiers[1]!] };
}
