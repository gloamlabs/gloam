"use client";

import { useEffect } from "react";

/**
 * A client-side navigation keeps the previous document's CSP. Entering the
 * wallet or partner portal from a static page needs a fresh nonce-bearing
 * document. Reload once, keeping the complete link including its fragment.
 */
const ENFORCED = [/^\/app(\/|$)/, /^\/partners\/dashboard(\/|$)/];

/** Whether the document was loaded on a path that gets the enforced policy. */
export function documentUnderStrictPolicy(documentUrl: string): boolean {
  try {
    const path = new URL(documentUrl).pathname;
    return ENFORCED.some((r) => r.test(path));
  } catch {
    return true; // can't tell: never loop
  }
}

export function StrictPolicyEntry() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!nav?.name || documentUnderStrictPolicy(nav.name)) return;
    window.location.replace(window.location.href);
  }, []);
  return null;
}
