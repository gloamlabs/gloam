/**
 * Post-quantum proofs in the browser: the vault circuits (shield, transfer,
 * unshield) proved with the hash-based prover in a worker (lib/pq/worker), with
 * the same inputs and public inputs as Groth16. The SDK's pqProver checks that
 * the proof's public inputs are the witness's before it is used.
 *
 * Recording demo: the SDK's stub (tagged bytes the size of a real proof, no
 * vault accepts them), after the time a real proof takes.
 */
import type { Hex } from "viem";
import { pqProver, stubPqBackend, type PqBackend, type PqCircuit } from "@gloamtrade/sdk";
import { readDemo } from "@/lib/demoFlag";
import { DEMO_MS, jitter, sleep } from "@/lib/demo/store";

type Reply = { id: number; proof?: Uint8Array | Hex; publicInputs?: string[]; ms?: number; error?: string; warmed?: boolean };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();

/**
 * Longest a post-quantum proof is waited on, from when it is asked: 3 minutes.
 * A proof takes under 5 seconds in Node (transfer, the largest:
 * selftest-pq-prove), a phone some times that, and a first proof also fetches
 * about 3 MB of files. Past it the worker is stopped, so the next try starts a
 * fresh one, and nothing that waited on the proof was sent (15 Dec 2026: a
 * deposit sat on "Adding privately…" with its proof never answered). Self-tests
 * shorten it.
 */
export const PQ_PROVE_TIMEOUT = { ms: 180_000 };

/** A post-quantum proof that didn't come back in time. Nothing waiting on it was sent; the prover was restarted. */
export class PqProveTimeoutError extends Error {
  constructor() {
    super("Making the private proof took too long, so nothing was sent and nothing moved. Try again.");
    this.name = "PqProveTimeoutError";
  }
}

/** Stop the worker `w` (when it is still the one in use) and fail everything waiting on it; the next proof starts a new one. */
function stopWorker(w: Worker, err: Error): void {
  if (worker !== w) return;
  worker = null;
  warmed.clear(); // completed warm-ups belonged to the worker we just lost
  const jobs = [...waiting.values()];
  waiting.clear();
  w.terminate();
  for (const job of jobs) job.reject(err);
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<Reply>) => {
    const job = waiting.get(ev.data.id);
    if (!job) return;
    waiting.delete(ev.data.id);
    if (ev.data.error) job.reject(new Error(ev.data.error));
    else job.resolve(ev.data);
  };
  // A worker that fails to start fails every proof waiting on it; the next proof starts a new one.
  w.onerror = (ev) => stopWorker(w, new Error(ev.message || "The prover stopped. Refresh and try again."));
  worker = w;
  return w;
}

/** The last post-quantum proof's time in ms, per circuit (for the timing line in dev tools and the browser check). */
export const lastPqProveMs: Partial<Record<PqCircuit, number>> = {};

/** The worker as a PqBackend: the page sends the circuit and input, the worker loads and checks its own files. */
const workerBackend: PqBackend = {
  kind: "pq",
  prove: ({ circuit, input }) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      let w: Worker;
      try {
        w = getWorker();
      } catch (e) {
        reject(e instanceof Error ? e : new Error("The prover couldn't start. Refresh and try again."));
        return;
      }
      // No answer in time: this worker is stopped (and whatever else waited on it fails too).
      const timer = setTimeout(() => {
        if (waiting.has(id)) stopWorker(w, new PqProveTimeoutError());
      }, PQ_PROVE_TIMEOUT.ms);
      waiting.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          if (typeof r.ms === "number") lastPqProveMs[circuit] = r.ms;
          resolve({ proof: r.proof!, publicInputs: r.publicInputs ?? [] });
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        w.postMessage({ id, circuit, input, base: `${self.location.origin}/circuits` });
      } catch (e) {
        waiting.delete(id);
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error("The prover couldn't start. Refresh and try again."));
      }
    }),
  verify: async () => {
    throw new Error("Post-quantum proofs are checked by the vault.");
  },
};

const NO_FILES = async () => ({ blob: new Uint8Array(0), wasm: new Uint8Array(0) });

/** Circuits warmed (or warming) in this tab; one that failed is dropped, so the next warm-up tries it again. */
const warmed = new Map<PqCircuit, Promise<void>>();

/**
 * Gets the worker ready to prove `circuits` before anyone asks for a proof: it
 * fetches and checks their files (about 2 MB each, the prover 512 KB, kept by
 * the browser for a day) and starts the prover, so a flow's first proof starts
 * at once instead of after the downloads. Called when a screen that proves
 * opens. Nothing is proved and no input goes to the worker. Best effort: a
 * warm-up that fails changes nothing, and the proof fetches what it needs as
 * before. Skipped in the recording demo and when the browser asks to save data.
 */
export function warmPqProver(circuits: readonly PqCircuit[]): void {
  if (typeof window === "undefined" || typeof Worker === "undefined" || readDemo()) return;
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const todo = circuits.filter((c, i) => circuits.indexOf(c) === i && !warmed.has(c));
  if (!todo.length) return;
  const id = nextId++;
  const done = new Promise<void>((resolve, reject) => {
    waiting.set(id, { resolve: () => resolve(), reject });
  });
  for (const c of todo) warmed.set(c, done);
  done.catch(() => {
    for (const c of todo) if (warmed.get(c) === done) warmed.delete(c);
  });
  try {
    getWorker().postMessage({ id, warm: todo, base: `${self.location.origin}/circuits` });
  } catch {
    waiting.delete(id);
    for (const c of todo) if (warmed.get(c) === done) warmed.delete(c);
  }
}

let proving = 0;

/** A post-quantum proof is being made in this tab right now. */
export function provingPqNow(): boolean {
  return proving > 0;
}

/** Prove one vault circuit post-quantum: { proofBytes, publicSignals } like the Groth16 path. */
export async function provePqInBrowser(
  circuit: PqCircuit,
  input: Record<string, string | string[]>
): Promise<{ proofBytes: Hex; publicSignals: string[] }> {
  proving++;
  try {
    if (readDemo()) {
      await sleep(jitter(DEMO_MS.proof));
      return await pqProver({ backend: stubPqBackend(), circuit, load: NO_FILES })(input);
    }
    return await pqProver({ backend: workerBackend, circuit, load: NO_FILES })(input);
  } finally {
    proving--;
  }
}
