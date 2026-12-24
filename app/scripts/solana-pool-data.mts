/**
 * Pool instruction data for the Solana self-tests, tag byte first, written by
 * the SDK's own encoders (@heliuslabs/spr): what a payment or a merge looks
 * like to Gloam's relay and to a proof of payment. `attested` adds the prover's
 * attestation as 0.10 does; without it the bytes are what 0.9 writes. The
 * proofs are zeros, so none of it could land.
 */
import { MergeEncryptionScheme } from "@heliuslabs/spr";
import { encodeMergeTransactInstructionData, encodeTransactInstructionData } from "@heliuslabs/spr/internal";

const fill = (n: number, v = 0) => new Uint8Array(n).fill(v);
const proof = { a: fill(32), b: fill(128), c: fill(32) };

/** A secp256k1 attestation as the SDK writes it: the scheme tag, then r, s and the recovery id. */
export const ATTESTATION = Uint8Array.from([0, ...fill(65, 0xa7)]);
const attestation = { kind: "secp256k1", signature: ATTESTATION.slice(1) };

/** A payment from two notes to one person, with change. `salt` tells two apart. */
export function transactData(o: { attested?: boolean; salt?: Uint8Array } = {}): Uint8Array {
  const body = encodeTransactInstructionData({
    expiryUnixTs: 0xffffffffffffffffn,
    txViewingPk: fill(33, 2),
    salt: o.salt ?? fill(16, 3),
    interfaceTransfers: [],
    outputs: [8, 9].map((v) => ({ utxoHash: fill(32, v), ownerTag: { kind: "account", index: 0 }, data: fill(89, 7) })),
    messages: [],
    privateTxHash: fill(32, 4),
    circuit: { kind: "confidentialSigner", inputs: 2, outputs: 2, publicAssetSlots: 3 },
    proof,
    inputs: [5, 6].map((v) => ({ nullifierHash: fill(32, v), treeIndex: 0 })),
    treeContexts: [{ utxoTreeRootIndex: 1, nullifierTreeRootIndex: 2 }],
    ...(o.attested ? { attestation } : {}),
  } as never);
  return Uint8Array.from([16, ...body]);
}

/** A merge of `notes` notes into one. */
export function mergeData(o: { attested?: boolean; notes?: number; cacheSlot?: number } = {}): Uint8Array {
  const body = encodeMergeTransactInstructionData({
    expiryUnixTs: 0xffffffffffffffffn,
    proof,
    outputUtxoHash: fill(32, 8),
    outputEncryption: { scheme: MergeEncryptionScheme.PoseidonCtrV1, salt: fill(16, 3), ciphertext: [fill(32, 1), fill(32, 2), fill(32, 3)] },
    privateTxHash: fill(32, 4),
    nullifiers: Array.from({ length: o.notes ?? 3 }, (_, i) => fill(32, i + 1)),
    utxoTreeRootIndex: 1,
    nullifierTreeRootIndex: 2,
    ...(o.cacheSlot === undefined ? {} : { cacheSlot: o.cacheSlot }),
    ...(o.attested ? { attestation } : {}),
  } as never);
  return Uint8Array.from([17, ...body]);
}
