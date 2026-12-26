"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { softVaultGo, softVaultTarget, VAULT_PATH } from "@/lib/vaultSoftNav";
import { doneOpeningVault, openingVault } from "@/lib/vaultOpening";
import { prefetchVaultLink } from "@/components/app/vaultTabChunks";
import { warmPage } from "@/components/app/warmPages";

type Props = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string };

/**
 * A link whose page is fetched when someone points at, focuses or touches it,
 * not as soon as the link scrolls into view. A plain Link prefetches every
 * page it can see the moment the page has loaded: on a phone that is a dozen
 * pages and their scripts, downloaded while the page itself is still starting.
 * A link to one of the Vault's tabs also fetches that tab's own code
 * (components/app/vaultTabChunks), which the page alone never brought, so the
 * form is there when the tap lands. The click itself works exactly like a Link.
 */
export function IntentLink({ href, onMouseEnter, onFocus, onTouchStart, onClick, ...rest }: Props) {
  const router = useRouter();
  const warm = () => {
    warmPage(router, href);
    prefetchVaultLink(href);
  };
  return (
    <Link
      {...rest}
      href={href}
      prefetch={false}
      onMouseEnter={(e) => {
        warm();
        onMouseEnter?.(e);
      }}
      onFocus={(e) => {
        warm();
        onFocus?.(e);
      }}
      onTouchStart={(e) => {
        warm();
        onTouchStart?.(e);
      }}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented) return;
        // From one of the Vault's actions to another: change the address in place (lib/vaultSoftNav)
        const to = softVaultTarget(href, window.location, e, rest.target);
        if (!to) {
          // Into the Vault from another page: its frame shows at once if the page isn't here yet (lib/vaultOpening)
          const { origin } = window.location;
          const into = softVaultTarget(href, { origin, pathname: VAULT_PATH }, e, rest.target);
          if (into) openingVault(into);
          else doneOpeningVault();
          return;
        }
        e.preventDefault();
        softVaultGo(to);
        window.scrollTo({ top: 0 });
      }}
    />
  );
}
