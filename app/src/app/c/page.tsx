"use client";

// gloam.trade/c#<code>: the same claim page as /claim, which reads both forms.
// A Starknet claim link (#sn=...) has its own page (components/app/StarknetClaimLanding), and so
// does a Stellar one (#xlm=...), fetched only for those.
import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import ClaimPage from "../claim/page";
import { StarknetClaimLanding } from "@/components/app/StarknetClaimLanding";
import { isStarknetClaimHash } from "@/lib/starknetPrivacy/claimLink";
import { CLAIM_KEY } from "@/lib/stellarPrivate/links";

const StellarClaimLanding = dynamic(() => import("@/components/app/StellarClaimLanding").then((m) => m.StellarClaimLanding), {
  loading: () => <div className="min-h-[100svh] bg-surface" aria-busy="true" />,
});

const onHash = (f: () => void) => {
  window.addEventListener("hashchange", f);
  return () => window.removeEventListener("hashchange", f);
};

export default function ShortClaimPage() {
  const starknet = useSyncExternalStore(onHash, () => isStarknetClaimHash(window.location.hash), () => false);
  const stellar = useSyncExternalStore(onHash, () => window.location.hash.startsWith(`#${CLAIM_KEY}=`), () => false);
  return stellar ? <StellarClaimLanding /> : starknet ? <StarknetClaimLanding /> : <ClaimPage />;
}
