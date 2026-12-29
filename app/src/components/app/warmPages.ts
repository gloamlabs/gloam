import type { useRouter } from "next/navigation";

/**
 * The app's pages, fetched before anyone asks for them, so a press lands at once.
 *
 * Until 26 Dec 2026 only `/app/vault?tab=move` was fetched ahead. Next keeps a page by its whole
 * address, query included, so Add funds, Cash out and Receive each still asked the server on the
 * press: 0.3 to 1.4 s on a good line, and far longer while a network's history was loading over the
 * same one ("i click cash out, it takes ages"). Two fetches fix that:
 *
 *  1. The Vault's plain address, first. With it, Next can open any `/app/vault?...` link on the
 *     Vault's own frame without asking (it only looks for the address with no query).
 *  2. The places people go, whole. The Vault is rendered per request, so by default a prefetch
 *     brings only its loading frame; asked for whole, the form itself is there on the press.
 *
 * Next takes the newest request first, a few at a time, so these are asked for from the least
 * likely to the most, and the Vault's frame last of all.
 *
 * Next forgets a fetched page after five minutes, so AppShell calls this again while the tab is
 * open. A page still fresh is not fetched twice, and the page on screen counts as well: it is where
 * people come back to.
 */

type Router = ReturnType<typeof useRouter>;
type PrefetchOptions = NonNullable<Parameters<Router["prefetch"]>[1]>;

const VAULT = "/app/vault";
/** Cash out, Add funds, Pay: the Vault's three main places, as the nav and Home link to them (lib/vaultNav). The rest open on the frame. */
const VAULT_PLACES = ["?tab=move&mode=cashout", "?tab=shield", "?tab=move"].map((q) => VAULT + q);
/** Built ahead on the server, so a plain prefetch brings them whole. */
const STATIC_PLACES = ["/app/settings", "/app/disclose", "/app/payroll", "/app"];
const WHOLE = { kind: "full" } as PrefetchOptions;

/** How often AppShell asks again: a page past its five minutes is missing for at most this long. */
export const REWARM_MS = 20_000;

const isVault = (href: string) => href === VAULT || href.startsWith(`${VAULT}?`);

/** Fetch one link's page: the Vault's whole, the rest as Next does. */
export function warmPage(router: Router, href: string): void {
  if (isVault(href)) router.prefetch(href, WHOLE);
  else router.prefetch(href);
}

/** The Vault's frame, so any link into it opens at once. */
export function warmVaultFrame(router: Router): void {
  router.prefetch(VAULT);
}

/** Where people go next, the likeliest last (above), the frame after them all. */
export function warmPlaces(router: Router): void {
  for (const href of STATIC_PLACES) router.prefetch(href);
  for (const href of VAULT_PLACES) router.prefetch(href, WHOLE);
  warmVaultFrame(router);
}
