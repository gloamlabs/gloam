// Copied from app/src/lib/stellarPrivate/scanBudget.ts by scripts/vendor-stellar.mjs. Edit it there.
import { WalletError } from "./stellarWallet.js";

export function ensureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new WalletError("Wallet disconnected.");
}

// Long CPU scans share the JS thread with the wallet UI, especially on Hermes.
// Return synchronously inside a slice. A timer gives lock/disconnect a turn.
export function scanBudget(signal?: AbortSignal) {
  let next = performance.now() + 32;
  return () => {
    ensureActive(signal);
    if (performance.now() < next) return;
    return new Promise<void>(resolve => setTimeout(resolve, 0)).then(() => {
      ensureActive(signal);
      next = performance.now() + 32;
    });
  };
}
