// Copied from app/src/lib/stellarPrivate/prover.ts by scripts/vendor-stellar.mjs. Edit it there.
import type { Circuit } from "./pins.js";
import type { Note } from "./note.js";
import type { MerklePath } from "./tree.js";
import { addressInput, fromWord } from "./field.js";
import { MAX_LINES, MAX_LINE_AMOUNT } from "./payrollMessage.js";
import { keccak_256 } from "@noble/hashes/sha3.js";

// Matches the vault's 253-bit public input over the exact encrypted bytes.
export function memoInput(memo: Uint8Array) {
  if (!(memo instanceof Uint8Array) || !memo.length) throw new Error("Seal the payment before proving.");
  const digest = keccak_256(memo);
  digest[0] = digest[0]! & 0x1f;
  return fromWord(digest);
}

/** A note a move makes, which may be worth nothing. */
export type Output = Pick<Note, "asset" | "amount" | "secret" | "commitment">;
export type Proof = { circuit: Circuit; proof: Uint8Array; publicInputs: bigint[] };

export type Input = Record<string, string | string[]>;

const s = (x: bigint | number): string => x.toString();

export type Job = { circuit: Circuit; input: Input };
export type RunProof = (job: Job) => Promise<{ proof: Uint8Array; publicInputs: string[] }>;

export class Prover {
  private readonly run: RunProof;
  constructor(run: RunProof) { this.run = run; }
  private async prove(circuit: Circuit, input: Input, expected: bigint[]): Promise<Proof> {
    const out = await this.run({ circuit, input });
    if (!out.proof.length || out.proof.length > (circuit === "transfer2" || circuit === "payroll" ? 300000 : 200000) || out.publicInputs.length !== expected.length ||
      out.publicInputs.some((x, i) => x !== String(expected[i]))) throw new Error("Unexpected proof statement.");
    return { circuit, proof: out.proof, publicInputs: expected };
  }
  /** Deposit: the note commits to exactly (amount, asset). Public inputs [commitment, amount, asset]. */
  shield(note: Note): Promise<Proof> {
    return this.prove(
      "shield",
      { commitment: s(note.commitment), amount: s(note.amount), asset: s(note.assetInput), secret: s(note.secret) },
      [note.commitment, note.amount, note.assetInput]
    );
  }

  /**
   * Private send: spend `input` (at `path` under `root`) into `payment` and `change`, same asset,
   * amounts adding up. Public inputs [root, nullifier, payment, change, memo digest].
   */
  transfer(args: { memo: Uint8Array; root: bigint; input: Note; path: MerklePath; payment: Note; change: Pick<Note, "asset" | "amount" | "secret" | "commitment"> }): Promise<Proof> {
    const { root, input, path, payment, change } = args;
    const m = memoInput(args.memo);
    if (payment.asset !== input.asset || change.asset !== input.asset) throw new Error("A private send keeps the asset.");
    if (payment.amount + change.amount !== input.amount) throw new Error("Payment and change must add up to the note spent.");
    return this.prove(
      "transfer",
      {
        root: s(root),
        nullifier: s(input.nullifier),
        memo: s(m),
        newCommitment0: s(payment.commitment),
        newCommitment1: s(change.commitment),
        secretIn: s(input.secret),
        amountIn: s(input.amount),
        asset: s(input.assetInput),
        pathElements: path.pathElements.map(s),
        pathIndices: path.pathIndices.map(s),
        secretPay: s(payment.secret),
        amountPay: s(payment.amount),
        secretChange: s(change.secret),
        amountChange: s(change.amount),
      },
      [root, input.nullifier, payment.commitment, change.commitment, m]
    );
  }

  transfer2(root: bigint, inputs: { note: Note; path: MerklePath }[], payment: Note,
    change: Pick<Note, "asset" | "amount" | "secret" | "commitment">, memo: Uint8Array): Promise<Proof> {
    const m = memoInput(memo);
    if (inputs.length !== 2 || inputs[0]!.note.nullifier === inputs[1]!.note.nullifier ||
      inputs.some(({ note }) => note.asset !== payment.asset) || change.asset !== payment.asset ||
      inputs[0]!.note.amount + inputs[1]!.note.amount !== payment.amount + change.amount)
      throw new Error("Expected two distinct notes of one asset covering the payment and change.");
    const nullifiers = inputs.map(({ note }) => note.nullifier);
    return this.prove("transfer2", {
      root: s(root), memo: s(m), nullifiers: nullifiers.map(s), newCommitment0: s(payment.commitment), newCommitment1: s(change.commitment),
      secretIn: inputs.map(({ note }) => s(note.secret)), amountIn: inputs.map(({ note }) => s(note.amount)),
      asset: s(payment.assetInput), pathElements: inputs.flatMap(({ path }) => path.pathElements.map(s)),
      pathIndices: inputs.flatMap(({ path }) => path.pathIndices.map(s)),
      secretPay: s(payment.secret), amountPay: s(payment.amount),
      secretChange: s(change.secret), amountChange: s(change.amount),
    }, [root, ...nullifiers, payment.commitment, change.commitment, m]);
  }

  /**
   * Payroll: spend `input` into up to 25 payments and the change, all in one asset. A payment may
   * be of nothing (it hides how many people there are). Public inputs [root, nullifier, the 25
   * payments with 0 where there is none, change, memo digest].
   */
  payroll(args: { memo: Uint8Array; root: bigint; input: Note; path: MerklePath; payments: readonly Output[]; change: Output }): Promise<Proof> {
    const { root, input, path, payments, change } = args;
    const m = memoInput(args.memo);
    if (!payments.length || payments.length > MAX_LINES) throw new Error(`A payroll pays 1 to ${MAX_LINES} people.`);
    if (payments.some((p) => p.asset !== input.asset || p.amount < 0n || p.amount > MAX_LINE_AMOUNT) || change.asset !== input.asset || change.amount < 0n)
      throw new Error("A payroll keeps the asset, and its amounts in range.");
    if (payments.reduce((sum, p) => sum + p.amount, change.amount) !== input.amount) throw new Error("The payments and the change must add up to the note spent.");
    const slots = (f: (p: Output) => bigint) => Array.from({ length: MAX_LINES }, (_, i) => (i < payments.length ? f(payments[i]!) : 0n));
    const commitments = slots((p) => p.commitment);
    return this.prove(
      "payroll",
      {
        root: s(root),
        nullifier: s(input.nullifier),
        payments: commitments.map(s),
        change: s(change.commitment),
        memo: s(m),
        secretIn: s(input.secret),
        amountIn: s(input.amount),
        asset: s(input.assetInput),
        pathElements: path.pathElements.map(s),
        pathIndices: path.pathIndices.map(s),
        used: slots(() => 1n).map(s),
        secretPay: slots((p) => p.secret).map(s),
        amountPay: slots((p) => p.amount).map(s),
        secretChange: s(change.secret),
        amountChange: s(change.amount),
      },
      [root, input.nullifier, ...commitments, change.commitment, m]
    );
  }

  /** Cash out the whole note to `recipient`. Public inputs [root, nullifier, asset, amount, recipient]. */
  unshield(args: { root: bigint; note: Note; path: MerklePath; recipient: string }): Promise<Proof> {
    const { root, note, path, recipient } = args;
    const to = addressInput(recipient);
    return this.prove(
      "unshield",
      {
        root: s(root),
        nullifier: s(note.nullifier),
        asset: s(note.assetInput),
        amount: s(note.amount),
        recipient: s(to),
        secret: s(note.secret),
        pathElements: path.pathElements.map(s),
        pathIndices: path.pathIndices.map(s),
      },
      [root, note.nullifier, note.assetInput, note.amount, to]
    );
  }
}
