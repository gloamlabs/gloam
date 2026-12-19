/**
 * Links that open this page inside a Solana wallet app's own browser, for a
 * phone browser with no Solana wallet in it. Each wallet documents its
 * "browse" universal link (url and ref, both URL-encoded):
 * - Phantom: https://docs.phantom.com/phantom-deeplinks/other-methods/browse
 * - Solflare: https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
 * Others are added once their own docs give one.
 *
 * The page address goes to the wallet's server inside the link, so it carries
 * the origin and path only: never the hash (a claim link's secret) or the
 * query (a request's details).
 */

export type SolanaWalletLink = { id: string; name: string; href: string };

const BROWSE: { id: string; name: string; link: (url: string, ref: string) => string }[] = [
  { id: "phantom", name: "Phantom", link: (url, ref) => `https://phantom.com/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}` },
  { id: "solflare", name: "Solflare", link: (url, ref) => `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}` },
];

type Place = { protocol: string; hostname: string; origin: string; pathname: string };

/**
 * The links for `place`, or none when they couldn't work: a wallet app can't
 * open a page that isn't served over https from a public host, and a desktop
 * has no wallet app to hand off to (`phone` false).
 */
export function solanaWalletLinks(place: Place, phone: boolean): SolanaWalletLink[] {
  if (!phone || place.protocol !== "https:") return [];
  const host = place.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.includes(":")) return [];
  const url = `${place.origin}${place.pathname}`;
  return BROWSE.map((w) => ({ id: w.id, name: w.name, href: w.link(url, place.origin) }));
}
