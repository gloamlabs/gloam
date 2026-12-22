"use client";

import { useEffect, useState } from "react";
import { readClaimStatus, type ClaimFields, type ClaimStatus } from "@/lib/claimStatus";
import type { GloamNetwork } from "@/lib/networks";

/**
 * The status of the payment in `pack` on `net` (lib/claimStatus), "checking"
 * until it is known, and a way to read it again. Off (`pack` null) it reads
 * nothing. Held in this page only: the pack carries the payment's secret.
 */
export function useClaimStatus(pack: ClaimFields | null, net: GloamNetwork): { status: ClaimStatus | "checking"; again: () => void } {
  const [read, setRead] = useState<{ pack: ClaimFields; chainId: number; at: number; status: ClaimStatus } | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!pack) return;
    let live = true;
    void readClaimStatus(pack, net).then((status) => {
      if (live) setRead({ pack, chainId: net.chainId, at, status });
    });
    return () => {
      live = false;
    };
  }, [pack, net, at]);
  const status = read && read.pack === pack && read.chainId === net.chainId && read.at === at ? read.status : "checking";
  return { status, again: () => setAt((n) => n + 1) };
}
