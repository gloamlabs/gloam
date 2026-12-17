import type { StellarSession } from "./stellarWallet";

// Keep the raw Turnkey client inside the auth provider. UI callers can only
// open the fixed account path or request the fixed testnet trustline.
export function stellarAccess(session: StellarSession) {
  return {
    id: session.id,
    async connect(signal: AbortSignal) {
      const { connectEmbedded } = await import("./stellarWallet");
      return connectEmbedded(session, signal);
    },
    async enable(address: string, signal: AbortSignal) {
      const { enableEmbedded } = await import("./stellarWallet");
      return enableEmbedded(session, address, signal);
    },
  };
}
export type StellarAccess = ReturnType<typeof stellarAccess>;
