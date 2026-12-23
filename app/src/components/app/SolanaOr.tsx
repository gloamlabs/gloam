"use client";

import type { ReactNode } from "react";
import { useNetwork } from "./NetworkProvider";
import { StellarNotHere } from "./NetworkSides";

/**
 * A page's Solana side while Solana is the network picked (NetworkProvider
 * `solana`), its Starknet side while Starknet is (`starknet`, when the page
 * has one), its Stellar side while Stellar is (a page with none says so),
 * its EVM side otherwise. Only the one shown is mounted, so the EVM
 * views never run against another kind of chain and theirs never load for EVM.
 */
export function SolanaOr({ solana, starknet, stellar, children }: { solana: ReactNode; starknet?: ReactNode; stellar?: ReactNode; children: ReactNode }) {
  const { solana: onSolana, starknet: onStarknet, stellar: onStellar } = useNetwork();
  if (onSolana) return <>{solana}</>;
  if (onStarknet && starknet !== undefined) return <>{starknet}</>;
  if (onStellar) return <>{stellar ?? <StellarNotHere />}</>;
  return <>{children}</>;
}
