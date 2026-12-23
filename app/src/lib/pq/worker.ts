/**
 * The post-quantum prover's worker. Proving takes seconds of CPU, so it runs
 * here instead of on the page. The prover's WebAssembly is loaded lazily, on
 * the first proof or warm-up, and kept for the next ones.
 *
 * In: { id, circuit, input, base }. Out: { id, proof, publicInputs, ms, proveMs } or { id, error };
 * ms is the whole job (files, module, proof), proveMs the witness and the proof alone.
 *
 * Or a warm-up, sent when a screen that proves opens: { id, warm: circuits, base }.
 * It fetches and checks the files those circuits prove with, starts the prover and
 * loads each circuit into it, so the first proof after it starts at once. It proves
 * nothing and takes no input. Out: { id, warmed: true } or { id, error }.
 */
import type { PqCircuit } from "@gloamtrade/sdk";
import { fetchPinned, pqFilesFor } from "./artifacts";
import { loadPqBackend } from "./backend";

type ProveAsk = { id: number; circuit: PqCircuit; input: Record<string, string | string[]>; base: string };
type WarmAsk = { id: number; warm: PqCircuit[]; base: string };
type Ask = ProveAsk | WarmAsk;

/**
 * The worker's own scope, typed here instead of through the "webworker" lib: that
 * lib's globals overlap the DOM's and would add about 13k lines to the whole app's
 * type check (and change its lib set, so a cached check starts over).
 */
type WorkerScope = {
  onmessage: ((ev: MessageEvent<Ask>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const scope = self as unknown as WorkerScope;

async function warm(circuits: readonly PqCircuit[], base: string) {
  await Promise.all(circuits.map(async (circuit) => {
    const { backend, blob } = await prepare(circuit, base);
    await backend.loadCircuit(circuit, blob);
  }));
}

/** Start the three independent downloads together. Compile the smaller
 * prover as soon as it arrives, while the witness generator is in flight.
 * Warm-up and real proofs share the pinned downloads and backend. */
async function prepare(circuit: PqCircuit, base: string) {
  const files = pqFilesFor(circuit, base);
  const [backend, blob, wasm] = await Promise.all([
    fetchPinned(files.prover.url, files.prover.sha256).then(loadPqBackend),
    fetchPinned(files.blob.url, files.blob.sha256),
    fetchPinned(files.wasm.url, files.wasm.sha256),
  ]);
  return { backend, blob, wasm };
}

scope.onmessage = async (ev: MessageEvent<Ask>) => {
  if ("warm" in ev.data) {
    const { id, warm: circuits, base } = ev.data;
    try {
      await warm(circuits, base);
      scope.postMessage({ id, warmed: true });
    } catch (e) {
      scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  const { id, circuit, input, base } = ev.data;
  const t0 = performance.now();
  try {
    const { backend, blob, wasm } = await prepare(circuit, base);
    const t1 = performance.now();
    const out = await backend.prove({ circuit, blob, wasm, input });
    const publicInputs = out.publicInputs.map((x) => BigInt(x).toString());
    const proof = typeof out.proof === "string" ? out.proof : out.proof.slice();
    const now = performance.now();
    const reply = { id, proof, publicInputs, ms: Math.round(now - t0), proveMs: Math.round(now - t1) };
    if (typeof proof === "string") scope.postMessage(reply);
    else scope.postMessage(reply, [proof.buffer]);
  } catch (e) {
    scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
