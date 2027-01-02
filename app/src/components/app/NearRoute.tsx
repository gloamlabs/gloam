"use client";

/** What the add-money sheet and the cash-out screen share for the NEAR Intents route (lib/nearIntents). Small on purpose: Pay loads it without the bridge panel. */
import { useEffect, useState } from "react";
import type { BridgeStage } from "@/lib/bridge";
import type { NearStatus } from "@/lib/nearIntents";

const POLL_MS = 5_000;
const ENDED: readonly BridgeStage[] = ["done", "refunded", "failed"];

/** Whose route it is, in words: no mark, no partnership implied. */
export function ByNearIntents() {
  return (
    <a href="https://near-intents.org" target="_blank" rel="noopener noreferrer" className="whitespace-nowrap underline underline-offset-4 hover:text-foreground">
      Route by NEAR Intents
    </a>
  );
}

/** Where a deposit stands, asked every few seconds until it ends. Null until the first answer. */
export function useNearStatus(depositAddress: string): NearStatus | null {
  const [seen, setSeen] = useState<{ of: string; status: NearStatus } | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const started = Date.now();
    async function check() {
      let ended = false;
      try {
        const res = await fetch(`/api/near-intents/status?depositAddress=${encodeURIComponent(depositAddress)}`, { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: NearStatus } | null;
        if (!stopped && json?.ok && json.data) {
          setSeen({ of: depositAddress, status: json.data });
          ended = ENDED.includes(json.data.stage);
        }
      } catch {
        /* asked again below */
      }
      // Every 5 seconds for an hour, then once a minute: a slow chain can take longer.
      if (!stopped && !ended) timer = window.setTimeout(() => void check(), Date.now() - started < 60 * 60 * 1000 ? POLL_MS : 60_000);
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [depositAddress]);
  return seen?.of === depositAddress ? seen.status : null;
}
