"use client";

import { useEffect, useState } from "react";

/** How long a full bar stays once the flow is done, before it fades, ms. */
const DONE_HOLD_MS = 1_200;

/**
 * A thin bar under a flow's button that only moves when the flow does: a step
 * made, a send accepted, a confirmation (lib/progressCopy flowShare). Never a
 * looping line, and never backwards within one run. It is drawn (transparent)
 * while idle too, so nothing under the button moves when it starts; a full bar
 * fades by itself a moment after the flow is done.
 */
export function FlowProgress({
  active,
  share,
  label = "Progress",
  className = "mt-2.5",
}: {
  active: boolean;
  /** lib/progressCopy flowShare: 0 to 1. */
  share: number;
  label?: string;
  /** Where it sits: under the button in the flow, or laid over the gap below it (absolute) so nothing moves. */
  className?: string;
}) {
  // the highest point reached in this run, so a sub-step's own count can't pull it back;
  // a new run starts from nothing, a finished one fades out where it ended
  const [peak, setPeak] = useState(0);
  const [run, setRun] = useState(active);
  const [rested, setRested] = useState(false);
  let base = peak;
  if (run !== active) {
    setRun(active);
    setRested(false);
    if (active) {
      setPeak(0);
      base = 0;
    }
  }
  const value = active ? Math.max(base, Math.min(1, Math.max(0, share))) : base;
  if (active && value > peak) setPeak(value);
  const full = active && value >= 1;
  useEffect(() => {
    if (!full) return;
    const t = window.setTimeout(() => setRested(true), DONE_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [full]);
  const shown = active && !(full && rested);
  return (
    <div
      role={shown ? "progressbar" : undefined}
      aria-label={shown ? label : undefined}
      aria-valuemin={shown ? 0 : undefined}
      aria-valuemax={shown ? 100 : undefined}
      aria-valuenow={shown ? Math.round(value * 100) : undefined}
      aria-hidden={shown ? undefined : true}
      className={`${className} h-[3px] overflow-hidden rounded-full bg-line transition-opacity duration-300 ${shown ? "opacity-100" : "opacity-0"}`}
    >
      <div
        className="h-full rounded-full bg-foreground transition-[width] duration-500 ease-out motion-reduce:transition-none"
        style={{ width: `${value * 100}%` }}
      />
    </div>
  );
}

/** The check before "Sent" on a button. */
export function SentCheck() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
      <path d="m5 12.5 4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
