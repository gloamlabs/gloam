"use client";

import dynamic from "next/dynamic";
import { hasPhone } from "@/lib/phoneGate";
import { useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { boundAccount } from "@/lib/accountSlot";
import { useAppAccount } from "@/lib/demo";
import { EMBEDDED_CONNECTOR_ID } from "@/lib/embeddedWallet";
import { sealMobileView, viewMessage } from "@/lib/mobileBalanceView";
import type { UnifiedTotals } from "@/lib/unifiedBalance";

const PhonePairing = dynamic(() => import("./PhonePairing").then(m => m.PhonePairing), { ssr:false });
function currentRequest() {
  return /^#gloam-view=([0-9a-f]{64})$/.exec(window.location.hash)?.[1] ?? "";
}

export function MobileBalanceView({ totals, loading }: { totals: UnifiedTotals | null; loading: boolean }) {
  const [pair,setPair] = useState("");
  const [request, setRequest] = useState("");
  const [retry, setRetry] = useState<{ request: string; owner: string; url: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { address, connector, demo, isConnected } = useAppAccount();
  const { signMessageAsync } = useSignMessage();
  useEffect(() => {
    const read = () => { setPair(/^#gloam-pair=(\d{13}\.[a-f0-9]{64})$/.exec(window.location.hash)?.[1] ?? ""); setRequest(currentRequest()); setError(""); setRetry(undefined); };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  if (demo) return null;
  const signedIn = isConnected && connector?.id === EMBEDDED_CONNECTOR_ID;
  if (!request && (pair || hasPhone())) {
    if (!signedIn || !address) return pair ? <p>Sign in with the same Gloam wallet to pair.</p> : null;
    return <PhonePairing key={address+pair} owner={address.toLowerCase()} request={pair} totals={loading ? null : totals} />;
  }
  if (!request) return null;
  const ready = signedIn && !loading && !!totals?.assetCount && !totals.pending;

  async function send() {
    if (!address || !ready || !totals || busy || currentRequest() !== request) return;
    const owner = address.toLowerCase();
    setBusy(true);
    setError("");
    try {
      if (boundAccount() !== owner) throw Error();
      const signature = await signMessageAsync({ account: address, message: viewMessage(owner, request) });
      const url = await sealMobileView(owner, request, signature, totals);
      if (currentRequest() !== request || boundAccount() !== owner) return;
      setRetry({ request, owner, url });
      window.location.assign(url);
    } catch {
      setError("Couldn’t return the balance. Start a new sync from the Gloam app.");
    } finally { setBusy(false); }
  }

  return (
    <section className="space-y-3 rounded-[18px] border border-line bg-panel p-5">
      <h2 className="font-medium">Sync with Gloam on this phone</h2>
      <p className="text-sm text-soft">
        {!signedIn ? "Sign in with the same Gloam wallet as the app."
          : loading || totals?.pending ? "Waiting for balances to load…"
          : !totals?.assetCount ? "Open the wallet that shows your private balance."
          : "Check the balance below. This signs a one-time message to encrypt the amounts for your app. Your backup stays here. No funds move."}
      </p>
      {ready && retry && retry.request === request && retry.owner === address?.toLowerCase() ? (
        <a href={retry.url} className="flex min-h-12 items-center justify-center rounded-full bg-foreground px-4 text-sm font-medium text-background">Return to Gloam app</a>
      ) : ready && <button type="button" onClick={send} disabled={busy} className="min-h-12 w-full rounded-full bg-foreground px-4 text-sm font-medium text-background">
        {busy ? "Encrypting…" : "Send balance to my app"}
      </button>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}
