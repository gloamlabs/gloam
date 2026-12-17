import type { StellarSession } from "./stellarWallet";

// Keep the raw Turnkey client inside the auth provider. UI callers can only
// open the fixed account path or request an app-built testnet operation.
export function stellarAccess(session: StellarSession) {
  return {
    id: session.id,
    async connect(signal: AbortSignal) {
      const { connectEmbedded } = await import("./stellarWallet");
      return connectEmbedded(session, signal);
    },
    async pay(request: import("./stellarPrivate/flow").Request) {
      const { privateEmbedded } = await import("./stellarWallet");
      return privateEmbedded(session, request);
    },
    async enable(address: string, signal: AbortSignal) {
      const { enableEmbedded } = await import("./stellarWallet");
      return enableEmbedded(session, address, signal);
    },
  };
}
export type StellarAccess = ReturnType<typeof stellarAccess>;
