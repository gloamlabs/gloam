import { useSyncExternalStore } from "react";
import { VAULT_PATH } from "./vaultSoftNav";

/**
 * The Vault's frame, drawn on the press.
 *
 * The app fetches the Vault ahead (components/app/warmPages), and then a press lands in about
 * 20 ms. A press before that fetch is back, right after the page loads or on a slow line, left the
 * last page standing until the server had answered: on 26 Dec 2026 Cash out took 1.4 s on a good
 * line. So a link into the Vault says here where it is going, and AppShell shows that action's
 * name and its skeleton (the same ones app/app/vault/loading shows) until the page itself is in.
 *
 * Only after a moment: a page already fetched is on screen before it, and nothing is drawn twice.
 */

/** Long enough for a fetched page to land first, too short to read as a wait. */
export const FRAME_AFTER_MS = 80;
/** With no answer at all by then, the page they pressed from comes back. */
const GIVE_UP_MS = 30_000;

export type VaultPlace = { tab: string | null; mode: string | null };

let place: VaultPlace | null = null;
let timers: ReturnType<typeof setTimeout>[] = [];
const listeners = new Set<() => void>();

function set(next: VaultPlace | null) {
  if (place === next) return;
  place = next;
  for (const l of listeners) l();
}

/** A press on a link into the Vault from another page; `to` is its path and query. */
export function openingVault(to: string): void {
  doneOpeningVault();
  const query = new URLSearchParams(to.split("?")[1] ?? "");
  const next = { tab: query.get("tab"), mode: query.get("mode") };
  timers = [
    setTimeout(() => {
      set(next);
      window.scrollTo({ top: 0 });
    }, FRAME_AFTER_MS),
    setTimeout(doneOpeningVault, GIVE_UP_MS),
  ];
}

/** The page is in, or they went somewhere else. */
export function doneOpeningVault(): void {
  for (const t of timers) clearTimeout(t);
  timers = [];
  set(null);
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // the browser's Back, and a page it kept whole and shows again: what they pressed is over
  window.addEventListener("popstate", doneOpeningVault);
  window.addEventListener("pageshow", doneOpeningVault);
  return () => {
    listeners.delete(onChange);
    if (listeners.size > 0) return;
    window.removeEventListener("popstate", doneOpeningVault);
    window.removeEventListener("pageshow", doneOpeningVault);
  };
}

export const vaultOpeningNow = (): VaultPlace | null => place;

/** Where in the Vault the last press is going, while that page is still on its way. */
export function useVaultOpening(pathname: string | null): VaultPlace | null {
  const now = useSyncExternalStore(subscribe, vaultOpeningNow, () => null);
  return pathname === VAULT_PATH ? null : now;
}
