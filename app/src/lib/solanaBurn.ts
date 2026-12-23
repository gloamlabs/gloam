/**
 * A CCTP burn Gloam built on Solana, signed and sent from the person's Solana
 * wallet: the browser's part that is the same whichever network the money goes
 * to (components/app/StarknetBringInSolana, StellarBringInSolana).
 */
import { getBase58Decoder } from "@solana/kit";
import { signOrSendSolana, type SolanaAccount, type SolanaWallet } from "./solanaWallet";
import { solanaDeclined } from "./walletErrors";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The wallet signs `tx` and it goes out, by the wallet or by Gloam. Its signature; or why nothing moved. */
export async function sendSolanaBurn(conn: { wallet: SolanaWallet; account: SolanaAccount }, tx: Uint8Array): Promise<string> {
  try {
    const out = await signOrSendSolana(conn.wallet, conn.account, tx, "solana:mainnet");
    if ("sent" in out) return getBase58Decoder().decode(out.sent);
    const sent = await fetch("/api/bridge/solana-send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: b64(out.signed) }) });
    const s = (await sent.json().catch(() => null)) as { ok?: boolean; data?: { signature?: string }; error?: { message?: string } } | null;
    if (!sent.ok || !s?.ok || !s.data?.signature) throw new Error(s?.error?.message ?? "Couldn't send it to Solana. Try again.");
    return s.data.signature;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    throw new Error(solanaDeclined(m) ? "You cancelled it in your wallet. Nothing moved." : m);
  }
}

/** Until Solana took it, or its blockhash ran out unseen (then it never went), or 3 minutes: null. `statusUrl` answers `{ status }`. */
export async function solanaBurnLanded(statusUrl: string): Promise<"landed" | "failed" | "expired" | null> {
  for (let i = 0; i < 90; i++) {
    const st = (await fetch(statusUrl, { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null)) as { status?: string } | null;
    if (st?.status === "landed" || st?.status === "failed" || st?.status === "expired") return st.status;
    await new Promise<void>((r) => setTimeout(r, 2_000));
  }
  return null;
}
