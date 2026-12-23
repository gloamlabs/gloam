/**
 * Browser proving for the vault circuits (shield, unshield, transfer).
 *
 * Two proof systems, picked per vault (lib/pqVaults): the old vaults check
 * Groth16 (snarkjs fullProve, artifacts under /public/circuits, with the trusted
 * setup's final keys under /public/circuits/final for mainnet); a new vault
 * checks the hash-based post-quantum proof (lib/pq/client, in a worker). The
 * inputs and public inputs are the same for both. By default a proof is made
 * for the vault of the network the app is on; `{ system }` names it, for a
 * note of the old vault (a move across, a cash out) on a network that moved.
 * Proof packing and field helpers come from @gloamtrade/sdk; this file is the
 * browser-specific proving glue.
 */

import type { Hex } from "viem";
import { packGroth16Proof, type Groth16Proof, type ProofSystem } from "@gloamtrade/sdk";
import { getActiveNetwork } from "./networks";
import { provePqInBrowser, provingPqNow } from "./pq/client";
import { activeCircuitArtifacts } from "./circuitArtifacts";
import { fetchPinned } from "./pq/artifacts";
import { readDemo } from "./demoFlag";
import { demoProve } from "./demo/proof";

export { fieldToBytes32 } from "@gloamtrade/sdk";
export type { Groth16Proof };

let proving = 0;

/** A proof is being made in this tab right now: background work (lib/cashOutReprove) waits its turn. */
export function provingNow(): boolean {
  return proving > 0 || provingPqNow();
}

/** Which proof system a proof is for: `opts.system`, else the vault of the network the app is on. */
export type ProveOpts = { system?: ProofSystem };

export function proofSystemNow(opts?: ProveOpts): ProofSystem {
  return opts?.system ?? getActiveNetwork().proofSystem ?? "groth16";
}

/** A vault proof: packed bytes and public signals; `proof` is the Groth16 proof object (null for a post-quantum proof). */
export type VaultProof = { proofBytes: Hex; publicSignals: string[]; proof: Groth16Proof | null };

async function pq(circuit: "shield" | "transfer" | "unshield", circomInput: Record<string, string | string[]>): Promise<VaultProof> {
  const { proofBytes, publicSignals } = await provePqInBrowser(circuit, circomInput);
  return { proofBytes, publicSignals, proof: null };
}

async function fullProve(
  circomInput: Record<string, string | string[]>,
  circuit: "shield" | "transfer" | "unshield"
): Promise<VaultProof> {
  // Snapshot the key set once. Load both files and the library concurrently,
  // then give snarkjs the exact bytes checked against the pins, never URLs.
  const files = activeCircuitArtifacts();
  const wasm = files[`${circuit}Wasm`];
  const zkey = files[`${circuit}Zkey`];
  proving++;
  let made: Awaited<ReturnType<typeof import("snarkjs").groth16.fullProve>>;
  try {
    const [snarkjs, witness, key] = await Promise.all([
      import("snarkjs"),
      fetchPinned(wasm.path, wasm.sha256),
      fetchPinned(zkey.path, zkey.sha256),
    ]);
    made = await snarkjs.groth16.fullProve(circomInput, witness, key);
  } finally {
    proving--;
  }
  const { proof, publicSignals } = made;
  return {
    proofBytes: packGroth16Proof(proof as Groth16Proof),
    publicSignals: publicSignals as string[],
    proof: proof as Groth16Proof,
  };
}

export async function proveUnshieldInBrowser(
  circomInput: Record<string, string | string[]>,
  opts?: ProveOpts
): Promise<VaultProof> {
  if (proofSystemNow(opts) === "pq") return pq("unshield", circomInput);
  // Recording demo: no proof is built, it only takes as long as one.
  if (readDemo()) return demoProve(circomInput);
  return fullProve(circomInput, "unshield");
}

export async function proveTransferInBrowser(
  circomInput: Record<string, string | string[]>,
  opts?: ProveOpts
): Promise<VaultProof> {
  if (proofSystemNow(opts) === "pq") return pq("transfer", circomInput);
  if (readDemo()) return demoProve(circomInput);
  return fullProve(circomInput, "transfer");
}

/**
 * Prove shield (C1): binds commitment == Poseidon(secret, amount, asset) at
 * deposit. Public [commitment, amount, asset], order matches shield.circom and
 * ShieldPoolPoseidon.shieldBound. Only needed when the pool has a shieldVerifier.
 */
export async function proveShieldInBrowser(
  circomInput: Record<string, string | string[]>,
  opts?: ProveOpts
): Promise<VaultProof> {
  if (proofSystemNow(opts) === "pq") return pq("shield", circomInput);
  if (readDemo()) return demoProve(circomInput, ["commitment", "amount", "asset"]);
  return fullProve(circomInput, "shield");
}
