import type { RunProof } from "@/lib/stellarPrivate/prover";
import { WalletError } from "@/lib/stellarWallet";

export function webProof(signal: AbortSignal): RunProof {
  return async job => new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./proof.worker.ts", import.meta.url), { type: "module" });
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      worker.terminate();
    }
    function fail() {
      stop();
      reject(new WalletError("The local proof couldn’t be verified. Check your connection and try again."));
    }
    const timer = setTimeout(fail, 120000);
    if (signal.aborted) return fail();
    signal.addEventListener("abort", fail, { once: true });
    worker.onerror = fail;
    worker.onmessage = event => {
      if (event.data.error) return fail();
      stop();
      resolve(event.data);
    };
    worker.postMessage(job);
  });
}
