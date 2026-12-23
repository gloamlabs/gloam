import type { StellarNetwork } from "./stellarNet";
import type { StellarSession } from "./stellarWallet";

// Keep the raw Turnkey client inside the auth provider. UI callers can only
// open the fixed account path or request an app-built testnet operation.
export function stellarAccess(session: StellarSession) {
  return {
    id: session.id,
    /** The wallet's Stellar account if it already has one. Never makes one. */
    async existing() {
      const { embeddedAccount } = await import("./stellarWallet");
      return embeddedAccount(session);
    },
    async connect(signal: AbortSignal) {
      const { connectEmbedded } = await import("./stellarWallet");
      return connectEmbedded(session, signal);
    },
    async pay(request: import("./stellarPrivate/flow").Request) {
      const { privateEmbedded } = await import("./stellarWallet");
      return privateEmbedded(session, request);
    },
    async enable(address: string, signal: AbortSignal, network: StellarNetwork = "testnet") {
      const [{ enableEmbedded }, { stellarNet }] = await Promise.all([import("./stellarWallet"), import("./stellarNet")]);
      return enableEmbedded(session, address, signal, stellarNet(network));
    },
  };
}
export type StellarAccess = ReturnType<typeof stellarAccess>;
