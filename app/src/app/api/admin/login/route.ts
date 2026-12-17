import { NextResponse } from "next/server";
import {
  ADMIN_CODE_MIN_LENGTH,
  ADMIN_FAILS_PER_HOUR,
  ADMIN_COOKIE,
  ADMIN_COOKIE_MAX_AGE,
  adminCodeShort,
  createAdminSession,
  verifyAdminCode,
  adminCodeConfigured,
} from "@/lib/adminAuth";
import { SharedCountUnavailable, clientIp, hitRateLimit, readRateLimit, type RateResult } from "@/lib/mcpRemote/rateLimit";
import { sameSiteJson } from "@/lib/partnersAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Code tries per IP: a few a minute, and a ceiling per hour, so the code can't be
 * guessed. An IPv6 client counts by its /48, not its /64: one /48 holds 65,536
 * /64s, free from a tunnel broker, and each /64 had its own tries (17 December
 * sweep). Counted in Redis only: when Redis does not answer (or a production
 * build has none), sign-in is refused with a 503. A count in one instance's
 * memory would let a guesser spread tries across instances.
 */
const TRIES_PER_MIN = 5;
const TRIES_PER_HOUR = 20;
const V6_BITS = 48;
const FAILS_BUCKET = "admin-login-fails";
const FAILS_SUBJECT = "all";
const HOUR = 3600;
/** How long to wait when the count can't be kept. */
const UNAVAILABLE_RETRY_SEC = 30;

let warnedShort = false;
let lockedHour = -1;

/** Whether wrong codes this hour or last reached the cap, and when sign-in opens again (seconds). */
async function lockedFor(now: number): Promise<number> {
  const [thisHour, lastHour] = await Promise.all([
    readRateLimit(FAILS_SUBJECT, FAILS_BUCKET, now, HOUR, { failClosed: true }),
    readRateLimit(FAILS_SUBJECT, FAILS_BUCKET, now - HOUR * 1000, HOUR, { failClosed: true }),
  ]);
  const hourStart = Math.floor(now / 1000 / HOUR) * HOUR;
  if (thisHour >= ADMIN_FAILS_PER_HOUR) return hourStart + 2 * HOUR - Math.floor(now / 1000);
  if (lastHour >= ADMIN_FAILS_PER_HOUR) return hourStart + HOUR - Math.floor(now / 1000);
  return 0;
}

export async function POST(req: Request) {
  // A JSON body from this site only, before any try is counted: another site can't
  // spend this IP's tries (the admin's own) or post a code here.
  if (!sameSiteJson(req)) {
    return NextResponse.json({ ok: false, error: "Sign in from the Gloam admin page." }, { status: 403 });
  }
  if (!adminCodeConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Admin sign-in is not configured." },
      { status: 503 },
    );
  }
  if (!warnedShort && adminCodeShort()) {
    // never the code, nor its length
    warnedShort = true;
    console.warn("gloam_admin_code_short", JSON.stringify({ env: "ADMIN_ACCESS_CODE", want: `${ADMIN_CODE_MIN_LENGTH} characters or more, random` }));
  }
  const ip = clientIp(req);
  let minute: RateResult;
  let hour: RateResult;
  let locked = 0;
  try {
    minute = await hitRateLimit(ip, "admin-login", TRIES_PER_MIN, Date.now(), 60, { failClosed: true, v6Bits: V6_BITS });
    hour = minute.allowed ? await hitRateLimit(ip, "admin-login-h", TRIES_PER_HOUR, Date.now(), HOUR, { failClosed: true, v6Bits: V6_BITS }) : minute;
    if (minute.allowed && hour.allowed) locked = await lockedFor(Date.now());
  } catch (e) {
    if (!(e instanceof SharedCountUnavailable)) throw e;
    // fail closed: no count, no try. The code is never checked.
    console.warn("gloam_admin_login_unavailable", JSON.stringify({ reason: e.reason.slice(0, 80) }));
    return NextResponse.json(
      { ok: false, error: "Sign-in is paused for a moment. Try again shortly." },
      { status: 503, headers: { "Retry-After": String(UNAVAILABLE_RETRY_SEC), "Cache-Control": "no-store" } },
    );
  }
  if (!minute.allowed || !hour.allowed) {
    const wait = Math.max(minute.retryAfterSec, hour.allowed ? 0 : hour.retryAfterSec);
    return NextResponse.json(
      { ok: false, error: "Too many tries. Wait and try again." },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }
  if (locked > 0) {
    return NextResponse.json(
      { ok: false, error: "Sign-in is locked for a while after too many wrong codes. Try again later." },
      { status: 429, headers: { "Retry-After": String(locked), "Cache-Control": "no-store" } },
    );
  }
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim().slice(0, 512) : "";
  if (!verifyAdminCode(code)) {
    const now = Date.now();
    try {
      const fails = await hitRateLimit(FAILS_SUBJECT, FAILS_BUCKET, ADMIN_FAILS_PER_HOUR, now, HOUR, { failClosed: true });
      const hourNo = Math.floor(now / 1000 / HOUR);
      if (fails.remaining === 0 && lockedHour !== hourNo) {
        lockedHour = hourNo;
        console.warn("gloam_admin_login_locked", JSON.stringify({ fails: ADMIN_FAILS_PER_HOUR, untilSec: hourNo * HOUR + 2 * HOUR }));
      }
    } catch (e) {
      if (!(e instanceof SharedCountUnavailable)) throw e;
      console.warn("gloam_admin_login_unavailable", JSON.stringify({ reason: e.reason.slice(0, 80), count: "fails" }));
    }
    return NextResponse.json({ ok: false, error: "Invalid code" }, { status: 401 });
  }
  const session = createAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "Session failed" }, { status: 500 });
  }
  const res = NextResponse.json({ ok: true });
  // Secure cookies only on HTTPS; allow HTTP local preview without breaking login
  const secure =
    process.env.NODE_ENV === "production" &&
    process.env.ADMIN_COOKIE_INSECURE !== "true";
  res.cookies.set(ADMIN_COOKIE, session, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_COOKIE_MAX_AGE,
  });
  return res;
}
