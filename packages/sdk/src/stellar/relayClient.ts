// Copied from app/src/lib/stellarPrivate/relayClient.ts by scripts/vendor-stellar.mjs. Edit it there.
// Asking Gloam's relay to send a private move (api/stellar/relay). The move is already proven, so
// the relay can send it or not, and nothing else.
import { WalletError } from "./stellarWallet.js";
import type { StellarVault } from "./deployment.js";
import { encodeOp, type VaultOp } from "./ops.js";

/** Sends one proven move and gives the hash of the transaction that moves the money. */
export type StellarRelay = { send(vault: StellarVault, op: VaultOp, signal: AbortSignal): Promise<string> };

/** The relay said no before anything that moves money went out. Any other failure may have been sent. */
export class RelayRefused extends WalletError {
  /** `code`: the relay's own word for why (relayPolicy, relayServer). */
  constructor(message: string, readonly code = "refused") { super(message); }
}

/** The answers after which the move may still land (relayServer.ts). */
const MAYBE_SENT = new Set(["maybe_sent", "in_flight"]);

/** A relay call runs up to three network confirmations before it can answer. */
const ANSWER_MS = 110_000;

/** `extra`: what a route wants beside the move (a cash out to another network's terms, cctpClient.ts). */
export function httpRelay(url = "/api/stellar/relay", fetcher: typeof fetch = (...a) => fetch(...a), extra: Record<string, unknown> = {}): StellarRelay {
  return {
    async send(vault, op, signal) {
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, ANSWER_MS);
      try {
        const res = await fetcher(url, {
          method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit",
          referrerPolicy: "no-referrer", signal: controller.signal,
          body: JSON.stringify({ ...extra, vault: vault.contract, op: encodeOp(op) }),
        });
        const body = await res.json().catch(() => null) as { ok?: boolean; hash?: unknown; error?: { code?: unknown; message?: unknown } } | null;
        if (res.ok && body?.ok === true && typeof body.hash === "string" && /^[0-9a-f]{64}$/.test(body.hash)) return body.hash;
        const { code, message } = body?.error ?? {};
        if (typeof code === "string" && typeof message === "string")
          throw MAYBE_SENT.has(code) ? new WalletError(message) : new RelayRefused(message, code);
        // Vercel answers these itself, before or while the relay runs: only the first two are surely unsent.
        if (res.status === 413 || res.status === 429) throw new RelayRefused("Gloam’s relay is busy. Nothing was sent. Try again in a minute.", "busy");
        throw new WalletError("Gloam’s relay didn’t answer. The payment may still go through, so refresh before you try again.");
      } catch (err) {
        if (err instanceof WalletError) throw err;
        throw new WalletError("Gloam’s relay didn’t answer. The payment may still go through, so refresh before you try again.");
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      }
    },
  };
}
