import type { Circuit } from "./pins";
import type { Note } from "./note";
import type { MerklePath } from "./tree";
import { addressInput } from "./field";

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
    if (!out.proof.length || out.proof.length > (circuit === "transfer2" ? 300000 : 200000) || out.publicInputs.length !== expected.length ||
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
   * amounts adding up. Public inputs [root, nullifier, payment, change].
   */
  transfer(args: { root: bigint; input: Note; path: MerklePath; payment: Note; change: Pick<Note, "asset" | "amount" | "secret" | "commitment"> }): Promise<Proof> {
    const { root, input, path, payment, change } = args;
    if (payment.asset !== input.asset || change.asset !== input.asset) throw new Error("A private send keeps the asset.");
    if (payment.amount + change.amount !== input.amount) throw new Error("Payment and change must add up to the note spent.");
    return this.prove(
      "transfer",
      {
        root: s(root),
        nullifier: s(input.nullifier),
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
      [root, input.nullifier, payment.commitment, change.commitment]
    );
  }

  transfer2(root: bigint, inputs: { note: Note; path: MerklePath }[], payment: Note,
    change: Pick<Note, "asset" | "amount" | "secret" | "commitment">): Promise<Proof> {
    if (inputs.length !== 2 || inputs[0]!.note.nullifier === inputs[1]!.note.nullifier ||
      inputs.some(({ note }) => note.asset !== payment.asset) || change.asset !== payment.asset ||
      inputs[0]!.note.amount + inputs[1]!.note.amount !== payment.amount + change.amount)
      throw new Error("Expected two distinct notes of one asset covering the payment and change.");
    const nullifiers = inputs.map(({ note }) => note.nullifier);
    return this.prove("transfer2", {
      root: s(root), nullifiers: nullifiers.map(s), newCommitment0: s(payment.commitment), newCommitment1: s(change.commitment),
      secretIn: inputs.map(({ note }) => s(note.secret)), amountIn: inputs.map(({ note }) => s(note.amount)),
      asset: s(payment.assetInput), pathElements: inputs.flatMap(({ path }) => path.pathElements.map(s)),
      pathIndices: inputs.flatMap(({ path }) => path.pathIndices.map(s)),
      secretPay: s(payment.secret), amountPay: s(payment.amount),
      secretChange: s(change.secret), amountChange: s(change.amount),
    }, [root, ...nullifiers, payment.commitment, change.commitment]);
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
