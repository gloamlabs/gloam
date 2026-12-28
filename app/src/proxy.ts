import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { REVEAL_SCRIPT } from "./lib/cookieReveal";
import { DEVICE_BOOT_SCRIPT } from "./lib/device";
import { THEME_BOOT_SCRIPT } from "./lib/theme";
import { RECOVER_SCRIPT } from "./lib/mangledLink";

// The shared root layout also renders static pages. Allow its fixed first-paint
// scripts by exact content, without making it read request headers on every page.
const bootHashes = [THEME_BOOT_SCRIPT, DEVICE_BOOT_SCRIPT, REVEAL_SCRIPT, RECOVER_SCRIPT]
  .map(script => `'sha256-${createHash("sha256").update(script).digest("base64")}'`)
  .join(" ");

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const apex = request.headers.get("host")?.split(":")[0].toLowerCase() === "gloam.trade";
  // Mobile association files must be served directly on the bare domain.
  if (apex && (pathname === "/.well-known" || pathname.startsWith("/.well-known/"))) return NextResponse.next();

  const retired = pathname === "/docs/sealed-trade";
  if (apex || retired) {
    // Set the path separately so even a path beginning with // cannot set the host.
    const target = new URL("https://www.gloam.trade");
    target.pathname = retired ? "/docs/private-swaps" : pathname;
    target.search = search;
    if (retired) target.hash = "sealed-trade";
    // A 301 can turn a POST into a GET. Preserve the method and body on writes.
    const read = request.method === "GET" || request.method === "HEAD";
    return NextResponse.redirect(target, read ? 301 : 308);
  }

  if (process.env.NODE_ENV !== "production") return NextResponse.next();
  // Metadata images beside dynamic pages are files, not HTML responses.
  if (/\/(?:opengraph-image|twitter-image)$/.test(pathname)) return NextResponse.next();
  const claim = /^\/(?:c|claim|r|verify)$/.test(pathname);
  const policy = claim ? process.env.GLOAM_CLAIM_POLICY : process.env.GLOAM_SITE_POLICY;
  if (!policy) throw new Error("Missing build-time CSP");

  const nonce = randomBytes(18).toString("base64");
  const headers = new Headers(request.headers);
  // Next uses the request CSP to stamp its bootstrap and streamed page data.
  headers.set("Content-Security-Policy", `script-src 'nonce-${nonce}'`);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy.replace("script-src 'self' 'unsafe-inline'", `script-src 'self' 'nonce-${nonce}' ${bootHashes}`));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: [
    { source: "/:path*", has: [{ type: "host", value: "gloam\\.trade" }] },
    "/docs/sealed-trade",
    // Match page routes only. Unknown URLs use the prerendered 404, whose
    // bootstrap has no per-request nonce. selftest-claim-csp checks coverage.
    "/app", "/app/disclose", "/app/fresh-wallet", "/app/markets", "/app/montra",
    "/app/move", "/app/payroll", "/app/payroll/approve", "/app/send", "/app/settings",
    "/app/shield", "/app/solana", "/app/stellar", "/app/trade", "/app/vault",
    "/partners/dashboard",
    "/c", "/claim", "/r", "/verify",
    "/admin", "/testers", "/unsubscribe", "/updates", "/updates/:id", "/vote", "/vote/:id", "/xray/:address",
  ],
};
