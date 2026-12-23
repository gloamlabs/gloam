"use client";

import { useEffect, useId, useRef, useState } from "react";
import { IntentLink } from "@/components/IntentLink";
import { useNetwork } from "./NetworkProvider";
import { openOnboarding } from "./OnboardingCard";
import { TempoFaucetButton } from "./TempoFaucetButton";
import { faucetFor } from "@/lib/faucet";

const ROW =
  "flex min-h-10 w-full cursor-pointer items-center rounded-xl px-3 text-left text-[14px] text-foreground transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50";

/**
 * Home's help, tucked beside the title: one small button that opens the
 * getting started steps, test funds where the network has a faucet (testnets
 * only) and the help page. Escape or a click outside closes it.
 */
export function PortfolioHelp() {
  const { network } = useNetwork();
  const faucet = faucetFor(network.key);
  const external = faucet?.url.startsWith("http") ?? false;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={listId}
        aria-label="Help" title="Help"
        className="grid h-10 w-10 cursor-pointer place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M9.75 9.6a2.3 2.3 0 0 1 4.45.8c0 1.5-2.2 1.9-2.2 3.3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="12" cy="16.6" r="0.9" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div
          id={listId}
          className="absolute right-0 top-full z-40 mt-2 w-[min(15rem,calc(100vw-2rem))] rounded-[16px] border border-line bg-panel p-1.5 shadow-pop"
        >
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              openOnboarding();
            }}
            className={ROW}
          >
            Getting started
          </button>
          {network.key === "tempo" ? (
            <TempoFaucetButton className={ROW} />
          ) : faucet ? (
            <a
              href={faucet.url}
              target={external ? "_blank" : undefined}
              rel={external ? "noreferrer" : undefined}
              className={ROW}
              title={faucet.blurb}
              onClick={() => setOpen(false)}
            >
              Get test funds
            </a>
          ) : null}
          <IntentLink href="/app/settings#help" className={ROW} onClick={() => setOpen(false)}>
            Help and questions
          </IntentLink>
        </div>
      )}
    </div>
  );
}
