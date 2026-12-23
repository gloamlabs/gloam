"use client";

/**
 * Keeps the recovery backup following the balance on every app page, not only
 * the two that show it (lib/recovery). Draws nothing. Loaded apart from the page:
 * anything that changes before it starts goes up when it does.
 */
import { hasPhone } from "@/lib/phoneGate";
import { onAccountBound } from "@/lib/accountSlot";
import { useEffect } from "react";

export function RecoverySync() {
  useEffect(() => {
    void import("@/lib/recovery").then(({ startRecoverySync }) => startRecoverySync());
  }, []);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    function check() {
      if (!stop && hasPhone()) void import("@/lib/phonePublisher").then(m => {
        if (!disposed && !stop) stop = m.followPhone();
      }).catch(() => {});
    }
    const off = onAccountBound(() => { setTimeout(check,0); });
    window.addEventListener("gloam:phone",check);
    window.addEventListener("focus",check);
    check();
    return () => { disposed = true; off(); stop?.(); window.removeEventListener("gloam:phone",check); window.removeEventListener("focus",check); };
  },[]);
  return null;
}
