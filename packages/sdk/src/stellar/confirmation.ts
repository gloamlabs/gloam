// Copied from app/src/lib/stellarPrivate/confirmation.ts by scripts/vendor-stellar.mjs. Edit it there.
import { WalletError } from "./stellarWallet.js";

type Submission = { hash: string; status: string };
type Receipt = { txHash: string; status: string };

/** This move moved nothing and never will: the network ran it and it failed, or its money went elsewhere first. */
export class ChainRejected extends WalletError {}

// A lost network response does not mean the signed transaction was rejected.
// Submit once, and only poll the hash we verified locally. Never re-sign here.
export async function confirmOnce(
  hash: string, method: string, signal: AbortSignal,
  send: () => Promise<Submission>, read: (hash: string) => Promise<Receipt>,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
) {
  function connected() {
    if (signal.aborted) throw new WalletError("Wallet disconnected.");
  }
  connected();
  const reply = await send().catch(() => null);
  connected();
  if (reply && (reply.hash !== hash || !["PENDING", "DUPLICATE"].includes(reply.status)))
    throw new WalletError("Submission wasn’t confirmed. Check the transaction and refresh before retrying.");
  const until = Date.now() + 120000;
  for (let i = 0; i < 62 && Date.now() < until; i++) {
    connected();
    const tx = await read(hash).catch(() => null);
    connected();
    if (tx) {
      if (tx.txHash !== hash) throw new WalletError("Unexpected Stellar receipt. Refresh before retrying.");
      if (tx.status === "SUCCESS") return hash;
      if (tx.status === "FAILED") throw new ChainRejected("Stellar rejected " + method + ". Refresh before trying again.");
    }
    // Keep the original 90-second sleep budget for slow ledgers.
    await wait(i < 3 ? 500 : 1500);
  }
  throw new WalletError("Outcome unknown. Check the transaction and refresh before retrying.");
}
