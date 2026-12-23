import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { serverSecretBytes } from "@/lib/mcpRemote/rateLimit";

const COOKIE = "gloam_admin";
const MAX_AGE_SEC = 60 * 60 * 24 * 7; // 7 days

/**
 * The admin code, from ADMIN_ACCESS_CODE only, in development too. A built-in
 * code is public in the repo: it opened any dev server reachable from outside,
 * and since sessions are signed with the code, anyone could sign their own.
 * Locally, put a code in app/.env.local.
 */
function secret(): string | null {
  return process.env.ADMIN_ACCESS_CODE?.trim() || null;
}

/**
 * Sessions are signed under the code and the server secret together, so a
 * session cookie that gets out can't be used to check guesses of the code
 * offline. Without the server secret, under the code alone.
 */
function sign(payload: string): string {
  const s = secret();
  if (!s) return "";
  const server = serverSecretBytes();
  const key = server ? createHmac("sha256", server).update(`gloam-admin-session|${s}`).digest() : s;
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function adminCodeConfigured(): boolean {
  return Boolean(secret());
}

/**
 * Wrong admin codes across every IP in a UTC hour (app/api/admin/login). At
 * this many, sign-in is locked for the rest of that hour and all of the next,
 * the right code included, so guesses spread over many addresses still come to
 * at most this many an hour. Sessions already open keep working.
 */
export const ADMIN_FAILS_PER_HOUR = 50;

/**
 * Shortest ADMIN_ACCESS_CODE taken without a warning. Sign-in is held to a few
 * tries per IP and ADMIN_FAILS_PER_HOUR wrong codes across everyone, so a long
 * random code can't be guessed; a short one might be. A short code still works
 * (refusing it would lock the admin out of production): the server says so in
 * its log instead.
 */
export const ADMIN_CODE_MIN_LENGTH = 16;

/** Whether the configured code is shorter than ADMIN_CODE_MIN_LENGTH. */
export function adminCodeShort(): boolean {
  const s = secret();
  return Boolean(s && s.length < ADMIN_CODE_MIN_LENGTH);
}

export function verifyAdminCode(code: string): boolean {
  const s = secret();
  if (!s || !code) return false;
  try {
    // Constant-time compare without length leak via padding
    const a = Buffer.from(code.normalize("NFKC"));
    const b = Buffer.from(s.normalize("NFKC"));
    const len = Math.max(a.length, b.length, 1);
    const ap = Buffer.alloc(len);
    const bp = Buffer.alloc(len);
    a.copy(ap);
    b.copy(bp);
    const sameLen = a.length === b.length;
    const sameBytes = timingSafeEqual(ap, bp);
    return sameLen && sameBytes;
  } catch {
    return false;
  }
}

/** Create signed session value: exp.sig */
export function createAdminSession(): string | null {
  if (!secret()) return null;
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE_SEC;
  const payload = String(exp);
  const sig = sign(payload);
  if (!sig) return null;
  return `${payload}.${sig}`;
}

export function verifyAdminSession(token: string | undefined): boolean {
  if (!token || !secret()) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = sign(payload);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function isAdminAuthenticated(): Promise<boolean> {
  const jar = await cookies();
  return verifyAdminSession(jar.get(COOKIE)?.value);
}

export { COOKIE as ADMIN_COOKIE, MAX_AGE_SEC as ADMIN_COOKIE_MAX_AGE };
