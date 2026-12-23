"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Networks } from "@stellar/stellar-sdk/base";
import { WatchWalletChanges } from "@stellar/freighter-api";
import { EMBEDDED_WALLETS } from "@/lib/embeddedWallet";
import { TurnkeyHeaderSignIn } from "@/components/app/TurnkeyHeaderSignIn";
import { useStellarSession } from "@/lib/stellarSession";
import type { StellarAccess } from "@/lib/stellarAccess";
import { useStellarWallet } from "@/lib/useStellarWallet";
import { connectFreighter } from "./freighter";

const PrivatePanel = dynamic(() => import("./PrivatePanel"), { ssr: false });

const button = "min-h-12 rounded-full bg-surface px-5 py-3 text-sm font-medium disabled:opacity-50";
const primary = button + " !bg-foreground !text-background";

export default function StellarWallet() {
  const session = useStellarSession();
  return <Wallet key={session?.id ?? "signed-out"} session={session} />;
}

function Wallet({ session }: { session: StellarAccess | null }) {
  const { view, busy, error, connect, embedded, watch, disconnect, refresh, fund, trust } = useStellarWallet(session);
  const [copied, setCopied] = useState("");
  const external = view?.kind === "Freighter" ? view.address : null;
  useEffect(() => {
    if (!external) return;
    let closed = false;
    const watcher = new WatchWalletChanges();
    watcher.watch(({ address, networkPassphrase, error }) => {
      if (!closed && (error || address !== external || networkPassphrase !== Networks.TESTNET)) {
        disconnect("Freighter changed. Reconnect on Testnet.");
      }
    });
    return () => { closed = true; watcher.stop(); };
  }, [external, disconnect]);

  return (
    <main className="stellar-wallet gloam-app min-h-dvh bg-background px-4 py-3 text-foreground sm:py-16">
      <div className="mx-auto max-w-lg">
        <Link className="inline-block py-2 text-sm text-mute" href="/app">← Back to Gloam</Link>
        <div className="mb-4 mt-3 sm:mb-6 sm:mt-7 flex items-center justify-between gap-2">
          <h1 className="text-3xl font-light tracking-tight sm:text-4xl">Stellar wallet</h1>
          <span className="rounded-full border border-line px-3 py-1 text-sm">Testnet</span>
        </div>
        <section className="space-y-4 sm:space-y-5 rounded-3xl border border-line bg-panel p-4 sm:p-7">
          {!view ? (
            <>
              <div>
                <h2 className="text-xl font-medium">Connect a public account</h2>
                <p className="mt-2 text-sm text-mute">Use test XLM and USDC here. These funds stay separate from your private balance.</p>
              </div>
              <div className="grid gap-3">
                {EMBEDDED_WALLETS && (session ? (
                  <button className={primary} disabled={!!busy} onClick={embedded}>Open with Gloam</button>
                ) : (
                  <TurnkeyHeaderSignIn className={primary} signInLabel="Sign in with Gloam"
                    fallback={<p className="text-sm text-mute">Gloam sign-in is unavailable. Reload to try again.</p>} />
                ))}
                <button className={EMBEDDED_WALLETS ? button : primary} disabled={!!busy} onClick={() => connect(connectFreighter)}>
                  Connect Freighter
                </button>
                {session && <p className="text-sm text-mute">Opening with Gloam adds a Stellar account to your wallet if needed.</p>}
              </div>
              <form className="space-y-3 border-t border-line pt-5" onSubmit={e => {
                e.preventDefault();
                const field = e.currentTarget.elements.namedItem("address") as HTMLInputElement;
                void watch(field.value);
                field.value = "";
              }}>
                <label htmlFor="address" className="text-sm font-medium">View a public address</label>
                <input className="block min-h-12 w-full rounded-xl border border-line px-3 text-base" name="address" id="address" autoComplete="off" spellCheck={false} autoCapitalize="none" placeholder="G… public address only" required />
                <button className={button + " w-full"} disabled={!!busy}>View balances</button>
              </form>
            </>
          ) : (
            <>
              <div>
                <div className="flex items-center justify-between gap-2 text-sm">
                  <h2>{view.kind} · Public address</h2>
                  <button className="min-h-11 font-medium underline" onClick={async () => {
                    try { await navigator.clipboard.writeText(view.address); setCopied("Copied"); }
                    catch { setCopied("Select to copy"); }
                  }}>{copied || "Copy"}</button>
                </div>
                <p className="select-all break-all font-mono text-sm text-mute">{view.address}</p>
              </div>
              {view.funds && (
                <dl className="divide-y divide-line border-y border-line">
                  {(["xlm", "usdc"] as const).map(symbol => (
                    <div key={symbol} className="flex flex-wrap items-center justify-between gap-2 py-4">
                      <dt>{symbol.toUpperCase()}</dt><dd className="break-all text-xl tabular-nums">{view.funds?.[symbol] ?? "Not enabled"}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {view.funds === null && (
                <div className="space-y-3">
                  <p className="text-sm text-mute">This account hasn’t been activated on testnet.</p>
                  {view.kind !== "View only" && <button className={primary + " w-full"} disabled={!!busy} onClick={fund}>Get test XLM from Friendbot</button>}
                </div>
              )}
              {view.kind !== "View only" && view.funds?.usdc === null && (
                <div className="space-y-3">
                  <p className="text-sm text-mute">Add a USDC trustline to this public account. Signing reserves 0.5 test XLM and pays a 0.00001 test XLM network fee.</p>
                  <button className={primary + " w-full"} disabled={!!busy} onClick={trust}>Sign to enable test USDC</button>
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <button className={button} onClick={refresh} disabled={!!busy}>Refresh</button>
                <button className={button} onClick={() => { disconnect(); setCopied(""); }}>Disconnect</button>
              </div>
            </>
          )}
          {busy && <p role="status" className="text-sm text-mute">{busy}</p>}
          {error && <p role="alert" className="text-sm">{error}</p>}
        </section>
        {view?.funds && view.kind !== "View only" && (
          <PrivatePanel key={view.address} address={view.address} funds={view.funds}
            session={view.kind === "Gloam" ? session : null} sign={view.sign} refresh={refresh} />
        )}
        <p className="mt-4 px-2 text-sm text-mute">Test funds only. Never enter your Stellar secret key or wallet seed phrase.</p>
      </div>
    </main>
  );
}
