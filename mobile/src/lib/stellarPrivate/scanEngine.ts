// CPU-only jobs, run in a packaged local engine. No RPC, signing or storage.
import { p256 } from "@noble/curves/nist.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { base64 } from "@scure/base";
import { NoteTree } from "./tree";

export type ScanJob =
  | { kind: "tree"; events: string[][] }
  | { kind: "points"; scalar: string; points: string[] }
  | { kind: "kem"; key: string; ciphertexts: string[] };
export type Accelerate = (job: ScanJob, signal?: AbortSignal) => Promise<string[]>;

export function computeScan(job: ScanJob): string[] {
  if (job.kind === "tree") {
    const tree = new NoteTree();
    for (const [root, ...leaves] of job.events) {
      if (!root || !leaves.length || leaves.length > 2) throw Error("Malformed history");
      if (leaves.length === 2) tree.insertPair(BigInt(leaves[0]!), BigInt(leaves[1]!));
      else tree.insert(BigInt(leaves[0]!));
      if (tree.root() !== BigInt(root)) throw Error("Incorrect intermediate root");
    }
    return tree.parents();
  }

  // A fresh local instance processes exactly one half of receive-only
  // agreement. Authentication and decryption remain in the native wallet.
  if (job.kind === "kem") {
    const key = base64.decode(job.key);
    try {
      return job.ciphertexts.map(ct => base64.encode(ml_kem768.decapsulate(base64.decode(ct), key)));
    } finally {
      key.fill(0);
    }
  }
  const sk = base64.decode(job.scalar);
  try {
    return job.points.map(encoded => {
      try {
        return base64.encode(p256.getSharedSecret(sk, base64.decode(encoded), false));
      } catch { return ""; } // Malformed public memo. Native replay retries it.
    });
  } finally {
    sk.fill(0);
  }
}
