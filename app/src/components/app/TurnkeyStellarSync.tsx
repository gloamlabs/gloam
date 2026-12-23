"use client";

import { useEffect } from "react";
import { AuthState, useTurnkey } from "@turnkey/react-wallet-kit";
import { pickEmbeddedWallet } from "@/lib/embeddedWallet";
import { stellarAccess } from "@/lib/stellarAccess";
import { setStellarSession } from "@/lib/stellarSession";

// Only expose the existing Gloam wallet. Opening the app never creates an XLM key.
export function TurnkeyStellarSync() {
  const { authState, wallets, session, httpClient, refreshWallets } = useTurnkey();
  const organizationId = session?.organizationId;
  useEffect(() => {
    const picked = pickEmbeddedWallet(wallets);
    const wallet = picked && wallets.find(w => w.walletId === picked.walletId);
    if (authState !== AuthState.Authenticated || !wallet || !organizationId || !httpClient) {
      setStellarSession(null);
      return;
    }
    setStellarSession(stellarAccess({
      id: organizationId + "/" + wallet.walletId, wallet, organizationId,
      client: httpClient, refresh: refreshWallets,
    }));
  }, [authState, wallets, organizationId, httpClient, refreshWallets]);
  useEffect(() => () => setStellarSession(null), []);
  return null;
}
