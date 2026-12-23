// Copied from app/src/lib/stellarPrivate/rpcRead.ts by scripts/vendor-stellar.mjs. Edit it there.
import { ensureActive } from "./scanBudget.js";

// For RPC reads and unsigned simulation only. Never wrap signing, sending
// or a parsed simulation error. An empty RPC body can throw inside the SDK.
export async function rpcRead<T>(
  read: () => Promise<T>, signal?: AbortSignal,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    ensureActive(signal);
    try {
      const result = await read();
      ensureActive(signal);
      return result;
    } catch (error) {
      ensureActive(signal);
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      const transient = error instanceof TypeError || status === 429 || (status !== undefined && status >= 500)
        || (error instanceof Error && /preflight queue|network error|timed? ?out|ECONNRESET/i.test(error.message));
      if (!transient || attempt >= 2) throw error;
      await wait(750 * (attempt + 1));
    }
  }
}
