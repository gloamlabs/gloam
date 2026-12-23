// Copied from app/src/lib/stellarPrivate/note.ts by scripts/vendor-stellar.mjs. Edit it there.
// A Gloam note, the same format on every chain:
//   commitment = Poseidon(secret, amount, asset)
//   nullifier  = Poseidon(secret, commitment)
// On Stellar `asset` is the asset contract's address input (field.ts: addressInput).
import { addressInput, isField, MAX_AMOUNT, randomSecret } from "./field.js";
import { poseidon2, poseidon3 } from "./poseidon.js";

export type Note = {
  /** The note's secret: whoever knows it can spend the note. */
  secret: bigint;
  amount: bigint;
  /** The asset contract (C... address). */
  asset: string;
  assetInput: bigint;
  commitment: bigint;
  nullifier: bigint;
  /** Leaf index in the vault's tree, once it is in. */
  index?: number;
};

export function makeNote(amount: bigint, asset: string, secret: bigint = randomSecret()): Note {
  if (amount <= 0n || amount > MAX_AMOUNT) throw new Error("A note's amount must be above 0 and fit an i128.");
  if (secret === 0n || !isField(secret)) throw new Error("A note's secret must be a nonzero field element.");
  const assetInput = addressInput(asset);
  const commitment = poseidon3(secret, amount, assetInput);
  return { secret, amount, asset, assetInput, commitment, nullifier: poseidon2(secret, commitment) };
}
