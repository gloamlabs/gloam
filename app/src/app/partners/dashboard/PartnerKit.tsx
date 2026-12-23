"use client";

import { useEffect } from "react";
import { AuthState, ClientState, useTurnkey } from "@turnkey/react-wallet-kit";
import TurnkeyKitProvider from "@/components/app/TurnkeyKit";
import { PARTNER_KIT_UNLOADED, setPartnerKit } from "./kitState";

/**
 * Publishes the kit's state for the sign-in card (PartnerEmailSignIn), which sits
 * outside the kit (kitState). Renders nothing.
 */
function PartnerKitSync() {
  const { authState, clientState, session, wallets, refreshWallets, createWallet } = useTurnkey();
  const organizationId = session?.organizationId ?? null;
  useEffect(() => {
    setPartnerKit({
      mounted: true,
      client: clientState === ClientState.Error ? "error" : clientState === ClientState.Ready ? "ready" : "starting",
      signedIn: authState === AuthState.Authenticated,
      organizationId,
      wallets,
      refreshWallets,
      createWallet,
    });
  }, [authState, clientState, organizationId, wallets, refreshWallets, createWallet]);
  useEffect(() => () => setPartnerKit(PARTNER_KIT_UNLOADED), []);
  return null;
}

/**
 * The partner portal's Turnkey kit (Gloam wallets: email sign-in), in one
 * download: the kit's provider with the sign-in sheet and the wallet sync it
 * carries (TurnkeyKit), and what the sign-in card reads. PartnerKitGate loads it
 * beside the page only when it is needed.
 */
export default function PartnerKit() {
  return (
    <TurnkeyKitProvider>
      <PartnerKitSync />
    </TurnkeyKitProvider>
  );
}
