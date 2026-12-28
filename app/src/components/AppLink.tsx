/**
 * Open /app with a full page load so the browser receives its nonce and CSP
 * from src/proxy.ts. A client-side navigation keeps the previous document's
 * policy. A full load also avoids prefetching wallet and proof code on the site.
 */
import type { AnchorHTMLAttributes } from "react";

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

export function AppLink({ href, ...rest }: Props) {
  return <a href={href} {...rest} />;
}
