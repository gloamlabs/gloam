import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AppShell } from "@/components/app/AppShell";
import { DiscloseView } from "@/components/app/DiscloseView";
import { SolanaOr } from "@/components/app/SolanaOr";
import { SolanaProveSide, StarknetProveSide, StellarProveSide } from "@/components/app/NetworkSides";

export const metadata: Metadata = {
  title: "Prove",
};

function ProveSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="h-12 w-full max-w-[360px] rounded-full bg-surface-2 motion-safe:animate-pulse" />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="gl-card h-[420px] motion-safe:animate-pulse" />
        <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

export default function DisclosePage() {
  return (
    <AppShell
      title="Prove"
      subtitle="Show the original amount of one note, a minimum you hold or a private transfer. Creating a proof does not post it onchain."
      subtitleSolana="Show a private payment you received. Creating a proof does not post it onchain."
      subtitleStarknet="Show the private payments between you and one account. Creating a proof does not post it onchain."
      subtitleStellar="Show a minimum you hold, or a private payment you received. Creating a proof does not post it onchain."
      actions={
        <Link href="/verify" className="btn btn-ghost btn-sm">
          Check a proof
        </Link>
      }
    >
      <SolanaOr solana={<SolanaProveSide />} starknet={<StarknetProveSide />} stellar={<StellarProveSide />}>
        <Suspense fallback={<ProveSkeleton />}>
          <DiscloseView />
        </Suspense>
      </SolanaOr>
    </AppShell>
  );
}
