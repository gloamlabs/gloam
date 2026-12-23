/**
 * Moving between the Vault's actions (Pay, Receive, Add funds, Cash out, Swap…)
 * without asking the server. The Vault page is rendered per request (its link
 * previews read the query), so a plain navigation to another action fetched the
 * page again and remounted every view under it: on 15 Dec 2026 a tap on Receive
 * took 0.7 to 3.8 s before anything changed. The views read the action from the
 * query (useSearchParams), and Next follows the browser's own history calls when
 * they carry no state object, so changing the address is enough.
 */

export const VAULT_PATH = "/app/vault";

/** Whether a click on a link to `href` can move within the Vault in place. */
export function softVaultTarget(
  href: string,
  here: { origin: string; pathname: string },
  click: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  target?: string,
): string | null {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if (target && target !== "_self") return null;
  if (here.pathname !== VAULT_PATH) return null;
  let url: URL;
  try {
    url = new URL(href, here.origin);
  } catch {
    return null;
  }
  // a claim or request link's fragment is read on its own (VaultHub, MoveView): let those load as they always have
  if (url.origin !== here.origin || url.pathname !== VAULT_PATH || url.hash) return null;
  return url.pathname + url.search;
}

/** Point the address bar at another of the Vault's actions; Next's useSearchParams follows it. */
export function softVaultGo(to: string, how: "push" | "replace" = "push"): void {
  // No state object: Next skips a history call that carries its own state, and
  // then useSearchParams would not see the new action.
  if (how === "push") window.history.pushState(null, "", to);
  else window.history.replaceState(null, "", to);
}
