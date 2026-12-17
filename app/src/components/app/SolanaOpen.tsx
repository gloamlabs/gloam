"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { SolanaVaultHome } from "./SolanaVault";
import { useNetwork } from "./NetworkProvider";

/** Select once for deep links. A later network change must respect the user's choice. */
export function SolanaOpen() {
  const { settled, solana, selectSolana } = useNetwork();
  const router = useRouter();
  const opened = useRef(false);
  useEffect(() => {
    if (!settled) return;
    if (solana) opened.current = true;
    else if (opened.current) router.replace("/app/vault");
    else selectSolana();
  }, [settled, solana, selectSolana, router]);
  if (settled && solana) return <SolanaVaultHome />;
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Opening Solana">
      <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      <div className="gl-card h-[190px] motion-safe:animate-pulse" />
    </div>
  );
}
