// Copied from app/src/lib/stellarPrivate/proofEngine.ts by scripts/vendor-stellar.mjs. Edit it there.
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ARTIFACTS, type Circuit } from "./pins.js";
import type { Job } from "./prover.js";
import { stellarPqWasmBackend } from "../pqWasm.js";

type Files = { wasm: Uint8Array; blob: Uint8Array; witness: Uint8Array };
export async function loadFiles(circuit: Circuit, base: string) {
  const read = async (pin: typeof ARTIFACTS.prover) => {
    const response = await fetch(base + "/" + pin.file, { credentials: "omit" });
    if (!response.ok) throw new Error("Proof files unavailable.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytesToHex(sha256(bytes)) !== pin.sha256) throw new Error("Wrong proof files.");
    return bytes;
  };
  const [wasm, blob, witness] = await Promise.all([read(ARTIFACTS.prover), read(ARTIFACTS.blob[circuit]), read(ARTIFACTS.witness[circuit])]);
  return { wasm, blob, witness };
}
export async function proveLocal({ circuit, input }: Job, files: Files) {
  const pq = await stellarPqWasmBackend(files.wasm);
  const result = await pq.prove({ circuit, blob: files.blob, wasm: files.witness, input });
  if (!(await pq.verify(circuit, result.proof, result.publicInputs))) throw new Error("Invalid proof.");
  return { proof: result.proof, publicInputs: result.publicInputs.map(String) };
}
