"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { useModalFocus } from "@/hooks/useModalFocus";
import { chosenWalletId, type BrowserWallet } from "@/lib/browserWallets";

const noopSubscribe = () => () => {};

/**
 * Several wallet extensions in one browser: pick the one to connect
 * (lib/browserWallets). Shown only when there is a real choice; with one
 * wallet the connect button goes straight to it.
 */
export function BrowserWalletSheet({
  wallets,
  lastWalletId = chosenWalletId,
  starknet,
  onInjected,
  onPick,
  onUseApp,
  onClose,
}: {
  wallets: BrowserWallet[];
  lastWalletId?: () => string | null;
  starknet?: ReactNode;
  onInjected?: () => void;
  onPick: (id: string) => void;
  /** WalletConnect, when it is set up: a phone wallet instead. */
  onUseApp?: () => void;
  onClose: () => void;
}) {
  const reduce = useReducedMotion();
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const dialog = useRef<HTMLDivElement>(null);
  const last = useSyncExternalStore(noopSubscribe, lastWalletId, () => null);

  useModalFocus(dialog, onClose, { open: true });

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  if (!mounted) return null;

  return createPortal(
    <div
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-[210] flex items-end justify-center outline-none sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bw-title"
    >
      <motion.button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        aria-label="Close"
        onClick={onClose}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
      />
      <motion.div
        className="relative z-[1] max-h-[92dvh] w-full max-w-[420px] overflow-y-auto rounded-t-[24px] bg-panel px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-6 shadow-pop sm:rounded-[24px] sm:px-7 sm:pb-7"
        initial={reduce ? false : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="bw-title" className="text-[20px] font-medium tracking-[-0.01em] text-foreground">
              Choose a wallet
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-mute">
              {starknet ? "Choose your Starknet extension or use another wallet to open Gloam." : "This browser has more than one. Pick the one to connect."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {starknet}
        {starknet && (wallets.length > 0 || onInjected || onUseApp) && (
          <p className="mt-5 border-t border-line pt-4 text-[13px] text-mute">Other wallets</p>
        )}
        <ul className={starknet ? "mt-2 grid gap-2" : "mt-5 grid gap-2"}>
          {onInjected && <li><button type="button" className="btn btn-ghost btn-block" onClick={onInjected}>Use browser wallet</button></li>}
          {wallets.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                onClick={() => onPick(w.id)}
                className="flex h-[56px] w-full items-center gap-3 rounded-2xl border border-line pl-3 pr-4 text-left text-[15px] text-foreground transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-[9px] bg-surface ring-1 ring-line">
                  {w.icon ? (
                    // eslint-disable-next-line @next/next/no-img-element -- the wallet's own inline data: image, never fetched
                    <img src={w.icon} alt="" width={32} height={32} className="h-8 w-8 object-contain" />
                  ) : (
                    <span aria-hidden className="text-[13px] font-medium text-mute">
                      {w.name.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                {last === w.id && <span className="shrink-0 text-[12px] text-mute">Last used</span>}
                <Chevron />
              </button>
            </li>
          ))}
          {onUseApp && (
            <li>
              <button
                type="button"
                onClick={onUseApp}
                className="flex h-[56px] w-full items-center gap-3 rounded-2xl pl-3 pr-4 text-left text-[14px] text-mute transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
              >
                <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-surface text-mute">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                    <rect x="7" y="3" width="10" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.6" />
                    <path d="M11 17.5h2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">A wallet app on your phone</span>
                <Chevron />
              </button>
            </li>
          )}
        </ul>
      </motion.div>
    </div>,
    document.body
  );
}

function Chevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0 text-faint">
      <path d="m9 6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
