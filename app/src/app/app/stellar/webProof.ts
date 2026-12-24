import { circuitForIntent, type Intent } from "@/lib/stellarPrivate/flow";
import type { RunProof } from "@/lib/stellarPrivate/prover";
import { WalletError } from "@/lib/stellarWallet";

function createWorker() {
  return new Worker(new URL("./proof.worker.ts", import.meta.url), { type: "module" });
}

export function webProof(signal: AbortSignal, intent?: Intent): RunProof {
  // A history check can fail before there is a job. Bound that worker's
  // lifetime too. Only a circuit name goes to it until the real job arrives.
  let idle: Worker | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function release() {
    clearTimeout(expiry);
    signal.removeEventListener("abort", release);
    idle?.terminate();
    idle = undefined;
  }
  if (intent && !signal.aborted) {
    try {
      idle = createWorker();
      idle.onerror = release;
      expiry = setTimeout(release, 30_000);
      signal.addEventListener("abort", release, { once: true });
      idle.postMessage({ warm: circuitForIntent(intent) });
    } catch { release(); }
  }
  return async job => new Promise((resolve, reject) => {
    const worker = idle ?? createWorker();
    idle = undefined;
    release();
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
