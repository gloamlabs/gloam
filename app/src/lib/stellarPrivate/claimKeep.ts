/**
 * Keeps a Stellar claim link opened in the app ready in this tab until it is
 * claimed, as lib/starknetPrivacy/claimKeep does on Starknet: signing in or
 * opening a private account on the way can lose the address bar.
 *
 * sessionStorage: this tab only, gone when it closes, never sent and never
 * logged. The body as it came (a locked one stays locked), for KEEP_MS, until
 * it is claimed into this browser, another link replaces it, or the person
 * signs out.
 */
import { linkFromHash, readClaimBody, type StellarLink } from "./claimLink";

/** Never rename it: a tab that kept a link under the old name would lose it. */
export const CLAIM_STORE_KEY = "gloam.stellarClaim";
export const KEEP_MS = 15 * 60_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function session(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function keepClaim(body: string, storage: Store | null = session(), now = Date.now()): void {
  if (!storage || !readClaimBody(body)) return;
  try {
    storage.setItem(CLAIM_STORE_KEY, JSON.stringify({ body, at: now }));
  } catch {
    /* storage off: the link stays in the address bar until it moves on */
  }
}

export function dropClaim(storage: Store | null = session()): void {
  try {
    storage?.removeItem(CLAIM_STORE_KEY);
  } catch {
    /* ignore */
  }
}

/** The link this tab shows on Receive: the one in the address bar, kept as it comes, or the one kept before. */
export function claimInTab(hash: string, storage: Store | null = session(), now = Date.now()): StellarLink | null {
  const bar = linkFromHash(hash);
  if (bar) {
    keepClaim(bar.body, storage, now);
    return bar;
  }
  try {
    const raw = storage?.getItem(CLAIM_STORE_KEY);
    if (!raw) return null;
    const { body, at } = JSON.parse(raw) as { body?: unknown; at?: unknown };
    if (typeof body === "string" && typeof at === "number" && now >= at && now - at < KEEP_MS) return readClaimBody(body);
  } catch {
    /* unreadable: dropped below */
  }
  dropClaim(storage);
  return null;
}
