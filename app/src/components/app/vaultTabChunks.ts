/**
 * The code of each of the Vault's EVM actions, fetched ahead of the tap.
 *
 * Each action is its own chunk (VaultHub), so opening the Vault downloads only
 * what is on screen. Until 22 Dec 2026 a chunk was asked for only once its tab
 * had rendered: after the page's own scripts, after hydration, after the tap.
 * Every tab sat on two blank cards meanwhile (founder review: "why the delay?").
 * Now the tab in the address bar starts loading while the page's scripts do
 * (VaultHub), a link to a tab warms it on hover, focus or touch (IntentLink),
 * and the main tabs are fetched once any app page is idle (AppShell). These
 * import the very modules VaultHub's views do, so webpack serves the same chunk.
 *
 * No proving or chain code rides along: the prover, the circuits and the
 * swap's escrow code stay behind their own dynamic imports inside the views.
 */

const LOADERS = {
  shield: () => import("./ShieldView"),
  move: () => import("./MoveView"),
  swap: () => import("./VaultSwapView"),
  send: () => import("./SendView"),
  topups: () => import("./AgentTopUpsView"),
  trade: () => import("./TradeView"),
} as const;

export type VaultTabChunk = keyof typeof LOADERS;

const started = new Map<VaultTabChunk, Promise<unknown>>();

/** Fetch (once) the code of one tab. A failed fetch is forgotten, so the tab's own load tries again. */
export function prefetchVaultTab(tab: VaultTabChunk): Promise<unknown> {
  let p = started.get(tab);
  if (!p) {
    p = LOADERS[tab]().catch(() => {
      started.delete(tab);
    });
    started.set(tab, p);
  }
  return p;
}

/** The tab a Vault link or search opens (`?tab=`), or null for the overview and anything else. */
export function vaultTabOf(hrefOrSearch: string): VaultTabChunk | null {
  const q = hrefOrSearch.includes("?") ? hrefOrSearch.slice(hrefOrSearch.indexOf("?") + 1) : hrefOrSearch;
  const path = hrefOrSearch.split("?")[0] ?? "";
  if (path && path !== "/app/vault" && !path.startsWith("?")) return null;
  const tab = new URLSearchParams(q.split("#")[0]).get("tab");
  return tab && tab in LOADERS ? (tab as VaultTabChunk) : null;
}

/** Warm the tab a link opens, if it opens one. */
export function prefetchVaultLink(href: string): void {
  const tab = vaultTabOf(href);
  if (tab) void prefetchVaultTab(tab);
}

/** The tabs most people open next from anywhere in the app: Add funds, Pay (with Receive and Cash out) and Swap. */
export const LIKELY_TABS: readonly VaultTabChunk[] = ["shield", "move", "swap"];
