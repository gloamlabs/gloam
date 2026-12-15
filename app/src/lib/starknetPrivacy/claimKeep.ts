/**
 * Keeps a Starknet claim link opened in the app ready in this tab until it is
 * claimed, as lib/claimLinkStore and lib/solanaRings/claimKeep do on the other
 * chains.
 *
 * The link rides in the address bar (#sn=...), and opening a private account
 * on the way can leave it behind: signing in, the new wallet sheet's way into
 * Receive, a phone that drops the tab. Receive then showed nothing at all, so a
 * link that was already empty never said so (reported 14 December 2026). Kept
 * here, Receive shows the link again and what it holds now (components/app/StarknetLinks).
 *
 * sessionStorage: this tab only, gone when the tab closes, never sent anywhere
 * and never logged. The body as it came (a locked one stays locked). Read back
 * for STARKNET_CLAIM_KEEP_MS, and dropped once the link is claimed into this
 * browser, another link replaces it, or the person signs out. A link that reads
 * empty stays: its payment may still be landing, and Receive keeps saying so.
 */
import { CLAIM_KEY, linkFromHash, type StarknetLinkRead } from "./claimLink";

/** Never rename it: a tab that kept a link under the old name would lose it. */
export const STARKNET_CLAIM_STORE_KEY = "gloam.starknetClaim";
export const STARKNET_CLAIM_KEEP_MS = 15 * 60_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function session(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** The body of a whole Starknet claim link (locked or not) in a "#sn=" fragment, or null. */
export function starknetClaimBodyFromHash(hash: string): string | null {
  const m = hash.trim().match(/^#sn=([1-9A-HJ-NP-Za-km-z]+)$/);
  return m && readBody(m[1]!) ? m[1]! : null;
}

function readBody(body: string): StarknetLinkRead | null {
  return linkFromHash(`#${CLAIM_KEY}=${body}`);
}

/** Keep a link's body for this tab, as it came. Anything that isn't a whole claim link is not kept. */
export function keepStarknetClaim(body: string, storage: Store | null = session(), now = Date.now()): void {
  if (!storage || !readBody(body)) return;
  try {
    storage.setItem(STARKNET_CLAIM_STORE_KEY, JSON.stringify({ body, at: now }));
  } catch {
    /* private mode / blocked storage: the link stays in the address bar until it moves on */
  }
}

/** The kept body, or null when none, too old or unreadable (which is dropped). */
export function keptStarknetClaim(storage: Store | null = session(), now = Date.now()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STARKNET_CLAIM_STORE_KEY);
    if (!raw) return null;
    let k: { body?: unknown; at?: unknown } | null = null;
    try {
      k = JSON.parse(raw) as { body?: unknown; at?: unknown };
    } catch {
      k = null;
    }
    const fresh = typeof k?.at === "number" && now - k.at >= 0 && now - k.at < STARKNET_CLAIM_KEEP_MS;
    if (!fresh || typeof k?.body !== "string" || !readBody(k.body)) {
      storage.removeItem(STARKNET_CLAIM_STORE_KEY);
      return null;
    }
    return k.body;
  } catch {
    return null;
  }
}

/** Forget the kept link: claimed into this browser, or signed out. */
export function dropStarknetClaim(storage: Store | null = session()): void {
  try {
    storage?.removeItem(STARKNET_CLAIM_STORE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * The claim link this tab shows on Receive: the one in the address bar (kept
 * for the tab as it comes), or else the one kept before, when the bar lost it
 * on the way. Null when there is neither.
 */
export function starknetClaimInTab(hash: string, storage: Store | null = session(), now = Date.now()): StarknetLinkRead | null {
  const fromBar = starknetClaimBodyFromHash(hash);
  if (fromBar) {
    keepStarknetClaim(fromBar, storage, now);
    return readBody(fromBar);
  }
  const kept = keptStarknetClaim(storage, now);
  return kept ? readBody(kept) : null;
}
