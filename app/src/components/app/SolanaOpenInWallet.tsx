"use client";

import { useSyncExternalStore } from "react";
import { isTouchDevice } from "@/lib/walletConnect";
import { solanaWalletLinks, type SolanaWalletLink } from "@/lib/solanaWalletLinks";

const noopSubscribe = () => () => {};
const NONE: SolanaWalletLink[] = [];
let cached: { key: string; links: SolanaWalletLink[] } | null = null;

/** The same array while the page stays put, so useSyncExternalStore doesn't loop. */
function readLinks(): SolanaWalletLink[] {
  const key = `${window.location.origin}${window.location.pathname}`;
  if (cached?.key !== key) cached = { key, links: solanaWalletLinks(window.location, isTouchDevice()) };
  return cached.links;
}

/**
 * On a phone with no Solana wallet in this browser: open this page in a wallet
 * app's own browser, where its wallet is. Nothing on a desktop, where
 * installing an extension is the way (`desktop` says so).
 */
export function SolanaOpenInWallet({ desktop, className = "" }: { desktop: string; className?: string }) {
  const links = useSyncExternalStore(noopSubscribe, readLinks, () => NONE);
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return null;
  if (links.length === 0) return <span className={className}>{desktop}</span>;
  return (
    <span className={`block ${className}`}>
      <span className="block">No Solana wallet in this browser. Open Gloam in your wallet app:</span>
      <span className="mt-2.5 flex flex-wrap gap-2">
        {links.map((l) => (
          <a key={l.id} href={l.href} rel="noreferrer" className="btn btn-ghost btn-sm h-10">
            Open in {l.name}
          </a>
        ))}
      </span>
    </span>
  );
}
