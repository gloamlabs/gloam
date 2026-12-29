"use client";

import Link from "next/link";
import { IntentLink } from "@/components/IntentLink";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { FRESH_WALLET_ENABLED } from "@/lib/freshWalletFlag";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_LIVE } from "@/lib/stellarLive";

/**
 * The docs map: sidebar groups, top tabs, and the helpers that decide what is
 * "here". Shared by the layout, the top bar, the mobile sheet and search.
 */

export type DocNavItem = {
  href: string;
  label: string;
  children?: { href: string; label: string }[];
};

export type DocNavGroup = { section: string; items: DocNavItem[] };

export const DOCS_NAV: DocNavGroup[] = [
  {
    section: "Start",
    items: [
      { href: "/docs", label: "Overview" },
      { href: "/docs/chain", label: "Networks" },
      // only while Starknet is on (lib/starknetPrivacy/config); the page answers 404 otherwise
      ...(STARKNET_ENABLED ? [{ href: "/docs/starknet", label: "Starknet" }] : []),
      // the same for Stellar (lib/stellarLive)
      ...(STELLAR_LIVE ? [{ href: "/docs/stellar", label: "Stellar" }] : []),
      // only while people see the testnets (lib/showTestnets); the page stays at its address
      ...(SHOW_TESTNETS ? [{ href: "/docs/testnet", label: "Practice on testnet" }] : []),
    ],
  },
  {
    section: "Use",
    items: [
      { href: "/docs/private-pay", label: "Private payments" },
      { href: "/docs/payroll", label: "Private payroll" },
      { href: "/docs/private-swaps", label: "Private swaps" },
      { href: "/docs/bridge", label: "Money in and out" },
      { href: "/docs/proofs", label: "Proofs" },
      ...(FRESH_WALLET_ENABLED ? [{ href: "/docs/fresh-wallet", label: "Fund a fresh wallet for Borro" }] : []),
    ],
  },
  {
    section: "Build",
    items: [
      { href: "/docs/quickstart", label: "Quickstart" },
      { href: "/docs/sdk", label: "SDK" },
      { href: "/docs/sdk/reference", label: "API reference" },
      { href: "/docs/agents", label: "AI agents" },
      { href: "/docs/integrate", label: "Agent kits and x402" },
      { href: "/docs/partners", label: "Partner API" },
    ],
  },
  {
    section: "Trust",
    items: [
      { href: "/docs/privacy-model", label: "What stays private" },
      { href: "/docs/threat-model", label: "Security and trust" },
      { href: "/docs/compare", label: "How Gloam compares" },
      { href: "/whitepaper", label: "Whitepaper" },
      { href: "/whitepaper/private-yield", label: "Private yield" },
    ],
  },
];

export type FlatDocNavItem = DocNavItem & { section: string };

export const FLAT_DOCS_NAV: FlatDocNavItem[] = DOCS_NAV.flatMap((g) =>
  g.items.map((i) => ({ ...i, section: g.section }))
);

const ALL_HREFS = FLAT_DOCS_NAV.map((i) => i.href);

/** Section tabs under the top bar: one per sidebar group, opening its first page. */
export type DocsTab = { label: string; href: string; match: string[] };

export const DOCS_TABS: DocsTab[] = DOCS_NAV.map((g) => ({
  label: g.section,
  href: g.items[0].href,
  match: g.items.map((i) => i.href),
}));

export function isDocActive(pathname: string, href: string) {
  if (pathname === href) return true;
  if (!pathname.startsWith(`${href}/`)) return false;
  // Prefix match only counts if no more-specific nav item also matches, so a
  // parent (e.g. /docs/sdk) does not light up on a child route (/docs/sdk/reference).
  return !ALL_HREFS.some(
    (h) =>
      h !== href &&
      h.startsWith(`${href}/`) &&
      (pathname === h || pathname.startsWith(`${h}/`))
  );
}

export function currentDoc(pathname: string) {
  const index = FLAT_DOCS_NAV.findIndex((i) => isDocActive(pathname, i.href));
  return { index, item: index >= 0 ? FLAT_DOCS_NAV[index] : undefined };
}

export function activeTab(pathname: string): DocsTab | undefined {
  const href = currentDoc(pathname).item?.href ?? pathname;
  return DOCS_TABS.find((t) => t.match.includes(href));
}

export function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 64);
}

/** Finds a prose heading by id, or by the slug of its text (search deep links). */
export function findDocHeading(hash: string): HTMLElement | null {
  if (!hash) return null;
  const byId = document.getElementById(hash);
  if (byId) return byId;
  const all = document.querySelectorAll<HTMLElement>(".docs-prose h2, .docs-prose h3");
  for (const el of all) {
    if (slugify(el.textContent ?? "") === hash) return el;
  }
  return null;
}

export function DocsNavList({
  pathname,
  onNavigate,
  dense = false,
  onIntent = false,
}: {
  pathname: string;
  onNavigate?: () => void;
  dense?: boolean;
  /**
   * Fetch each page only when its link is touched, pointed at or focused. The
   * phone sheet sits just off screen while closed, close enough for every link
   * in it to count as in view, so plain links fetched every docs page on load.
   */
  onIntent?: boolean;
}) {
  const To = onIntent ? IntentLink : Link;
  return (
    <>
      {DOCS_NAV.map((group) => (
        <div key={group.section} className="mb-7 last:mb-0">
          <p className="t-label px-3">{group.section}</p>
          <ul className="mt-2 space-y-px">
            {group.items.map((item) => {
              const active = isDocActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <To
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center rounded-full px-3 text-[14px] transition-colors ${
                      dense ? "min-h-11" : "min-h-[34px]"
                    } ${
                      active
                        ? "bg-surface font-medium text-foreground"
                        : "text-mute hover:bg-surface/60 hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </To>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}
