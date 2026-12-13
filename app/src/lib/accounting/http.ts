/**
 * What the /api/accounting routes share: the feature switch, replies, body
 * reading, rate limits and errors. Server only.
 */
import "server-only";
import { NextResponse } from "next/server";
import { clientIp, hitRateLimit } from "../mcpRemote/rateLimit";
import { KvUnavailableError } from "../partnersKv";
import { accountingConnectOn } from "./flag";
import { ProviderError } from "./providers";
import { BooksSetupError } from "./vault";

/** The browser's sign-in cookie: "<provider>.<state>", for the callback path alone. */
export const STATE_COOKIE = "gloam_books_state";
export const CALLBACK_PATH = "/api/accounting/callback";

const NO_STORE = { "Cache-Control": "no-store" };

export function fail(status: number, message: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ ok: false, error: { message, ...extra } }, { status, headers: NO_STORE });
}

export function ok(data: unknown) {
  return NextResponse.json({ ok: true, data }, { headers: NO_STORE });
}

/** With the switch off, the routes are not there. */
export function switchedOff(): NextResponse | null {
  return accountingConnectOn() ? null : fail(404, "Not found.");
}

/**
 * Every POST here comes from the app's own pages: a JSON body (so a plain
 * cross-site form can't send one) and an Origin naming this site. A request
 * without an Origin is refused too: browsers send it on every POST, and the
 * routes have no use outside the app.
 */
export function refusedRequest(req: Request): NextResponse | null {
  if (!/^application\/json\s*(;|$)/i.test(req.headers.get("content-type") ?? "")) return fail(415, "Send JSON.");
  const origin = req.headers.get("origin");
  let from: string | null = null;
  try {
    from = origin ? new URL(origin).host.toLowerCase() : null;
  } catch {
    from = null;
  }
  const here = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host).split(",")[0]!.trim().toLowerCase();
  if (!from || from !== here) return fail(403, "Send this from the Gloam app.");
  return null;
}

/** A JSON body up to `max` bytes, or null. */
export async function jsonBody(req: Request, max = 200_000): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > max) return null;
  try {
    const raw = await req.text();
    if (raw.length > max) return null;
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function rateLimited(req: Request, bucket: string, limit: number): Promise<NextResponse | null> {
  const r = await hitRateLimit(clientIp(req), bucket, limit);
  if (r.allowed) return null;
  return NextResponse.json(
    { ok: false, error: { message: "Too many tries. Wait a minute." } },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(r.retryAfterSec) } }
  );
}

/** A known failure as a reply; anything else is rethrown. */
export function failureOf(e: unknown): NextResponse {
  if (e instanceof BooksSetupError) return fail(503, e.message);
  if (e instanceof KvUnavailableError) return fail(503, "Connecting books isn't available right now.");
  if (e instanceof ProviderError) {
    return fail(e.reconnect ? 409 : 502, e.message, { ...(e.reconnect ? { reconnect: true } : {}), ...(e.maybePosted ? { maybePosted: true } : {}) });
  }
  throw e;
}

/** One cookie from the request's Cookie header. */
export function cookieOf(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
